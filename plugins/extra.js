'use strict';
const os = require('os');
const crypto = require('crypto');
const { getMessageContent, unwrapMessage, sendReaction } = require('../utils/common');
const { getSetting, setSetting, isChatAllowed } = require('../config/settings');
const { createStore } = require('../utils/jsonStore');
const logger = require('../utils/logger');
const { hasPriority } = require('../utils/ffmpegQueue');
const { findLink } = require('../utils/linkMedia');
const { downloadForCommand, downloadDcg, sendDownloaded, sendDcgStream, removeDownloaded } = require('../utils/downloadCommands');
const { parseDcgCommand } = require('../utils/dcgCommand');
const { createGroupReceiptTracker } = require('../utils/groupReceipts');
const { convertReplyToMp3 } = require('../utils/convertCommands');
const { createSingleFlight } = require('../utils/singleFlight');
const { createSemaphore } = require('../utils/semaphore');
const { createGroupQuizService } = require('../utils/groupQuiz');
const { createGroupRiddleService } = require('../utils/groupRiddle');
const { createGroupBingoService } = require('../utils/groupBingo');
const { formatCommandCatalog } = require('../utils/commandCatalog');
const { normalizeJid } = require('../utils/jid');
const { downloadContentFromMessage } = require('../utils/baileys');
const { suppressGroupAction, clearSuppressedGroupAction, consumeSuppressedGroupAction } = require('../utils/groupActionSuppression');

const AFFECTION_REACTION_PATTERN = /(?:^|[^\p{L}\p{N}])(?:bb|amor)(?=$|[^\p{L}\p{N}])/iu;

function validateBotData(value) {
  const isRecord = (item) => item !== null && typeof item === 'object' && !Array.isArray(item);
  if (!isRecord(value.chat) || !isRecord(value.rpg)) {
    throw new TypeError('chat y rpg deben ser objetos.');
  }
  for (const [jid, state] of Object.entries(value.chat)) {
    if (!jid || !isRecord(state)) throw new TypeError(`El estado del chat ${jid || '(vacío)'} debe ser un objeto.`);
  }
  for (const [jid, profile] of Object.entries(value.rpg)) {
    if (!jid || !isRecord(profile)) throw new TypeError(`El perfil ${jid || '(vacío)'} debe ser un objeto.`);
    if (profile.inventory !== undefined && !Array.isArray(profile.inventory)) {
      throw new TypeError(`El inventario del perfil ${jid} debe ser una lista.`);
    }
  }
}

const store = createStore('bot-data.json', {
  chat: {},
  rpg: {},
}, { validate: validateBotData });
const data = store.data;
const lastLinkWarning = new Map();
const COMMAND_MENU_COOLDOWN_MS = 60 * 60 * 1000;
const LINK_WARNING_COOLDOWN_MS = 60 * 1000;
const LINK_PATTERN = /https?:\/\/\S|(?:^|[^\p{L}\p{N}@.])(?:www\.[\p{L}\p{N}-]+\.\p{L}{2,}|(?:chat\.whatsapp\.com|whatsapp\.com\/channel|wa\.me|t\.me)\/\S)/iu;
const GROUP_ONLY_COMMANDS = new Set([
  '!grupo', '!admins', '!ajustesgrupo', '!tagall', '!reglas', '!bienvenida', '!despedida', '!antilink',
  '!parejas', '!ship', '!kiss', '!slap', '!topkiss', '!topslap', '!verdad', '!reto',
]);
let greetingTimer = null;
const videoDownloadSemaphore = createSemaphore(10);
let activeAudioDownload = 0;
const carTimers = new Map();
const groupReceiptTracker = createGroupReceiptTracker();
const reportGameFinishError = (name) => (error, groupJid) => {
  logger.error(`[${name}] No se pudo anunciar el resultado final en ${groupJid}: ${error?.message || error}`);
};

function pruneExpiredTimestampMap(map, now, ttl) {
  for (const [key, timestamp] of map.entries()) {
    if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp >= ttl) map.delete(key);
  }
}

function pruneExpiredTimestampRecord(record, now, ttl) {
  for (const [key, value] of Object.entries(record)) {
    const timestamp = Number(value);
    if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp >= ttl) delete record[key];
  }
}
const groupQuiz = createGroupQuizService({
  onFinishError: reportGameFinishError('!quiz'),
  onFinish: async (groupJid, result, sock) => {
    let text = `TRIVIA FINALIZADA\nRespuesta: ${result.answer}) ${result.answerText}\nAciertos: ${result.correctVotes}/${result.totalVotes} votos.`;
    if (result.winnerJid) {
      profileFor(result.winnerJid).coins += result.rewardCoins;
      save();
      text += `\nSorteo entre quienes acertaron: ${mention(result.winnerJid)} gana ${result.rewardCoins} monedas.`;
    } else {
      text += '\nNo hubo respuestas correctas, así que no se entregó premio.';
    }
    await sock?.sendMessage?.(groupJid, { text, ...(result.winnerJid ? { mentions: [result.winnerJid] } : {}) });
  },
});
const groupRiddle = createGroupRiddleService({
  onFinishError: reportGameFinishError('!acertijo'),
  onFinish: async (groupJid, result, sock) => {
    let text;
    if (result.winnerJid) {
      profileFor(result.winnerJid).coins += result.rewardCoins;
      save();
      text = `¡ACERTIJO RESUELTO!\nRespuesta: ${result.answer}.\nSorteo entre ${result.participants} participante${result.participants === 1 ? '' : 's'}: ${mention(result.winnerJid)} gana ${result.rewardCoins} monedas.`;
    } else {
      text = `Se acabó el tiempo. La respuesta era: ${result.answer}. No se entregó premio.`;
    }
    await sock?.sendMessage?.(groupJid, { text, ...(result.winnerJid ? { mentions: [result.winnerJid] } : {}) });
  },
});
const groupBingo = createGroupBingoService({
  onFinishError: reportGameFinishError('!bingo'),
  onFinish: async (groupJid, result, sock) => {
    const numbers = result.drawn.join(', ');
    let text = `BINGO FINALIZADO\nNúmeros sorteados: ${numbers}\nCartones registrados: ${result.tickets}.`;
    if (result.winnerJid) {
      profileFor(result.winnerJid).coins += result.rewardCoins;
      save();
      text += `\nMejor resultado: ${result.bestHits}/5 aciertos (${result.matchedNumbers.join(', ')}).\n${mention(result.winnerJid)} gana ${result.rewardCoins} monedas.`;
    } else {
      text += `\nEl mejor resultado fue ${result.bestHits}/5; se necesitan al menos tres aciertos para ganar.`;
    }
    await sock?.sendMessage?.(groupJid, { text, ...(result.winnerJid ? { mentions: [result.winnerJid] } : {}) });
  },
});
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const jidNumber = (jid) => String(jid || '').split('@')[0].split(':')[0];
const mention = (jid) => `@${jidNumber(jid)}`;
const textOfQuoted = (message) => {
  const m = unwrapMessage(message?.message);
  for (const value of Object.values(m || {})) {
    const q = value?.contextInfo?.quotedMessage;
    if (q) return q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || q.videoMessage?.caption || '';
  }
  return '';
};
const chatState = (jid) => (data.chat[jid] ||= {});
const save = () => store.save();

function ownerDisplayName(sock) {
  const name = sock?.user?.name || sock?.user?.notify || sock?.user?.verifiedName;
  if (name) return String(name).replace(/[\r\n*]/g, ' ').trim().slice(0, 50);
  return jidNumber(sock?.user?.id) || 'la cuenta del bot';
}

function spaceOutMenuCommands(text) {
  const lines = text.split('\n');
  const spaced = [];
  lines.forEach((line, index) => {
    spaced.push(line);
    if (!/^│ ✦ !/.test(line)) return;
    const nextLine = lines[index + 1] || '';
    if (nextLine !== '│   < · · · · · · · · >' && !nextLine.startsWith('╰')) {
      spaced.push('│   < · · · · · · · · >');
    }
  });
  return spaced.join('\n');
}

const menu = (ownerName) => spaceOutMenuCommands(`╭━━━━━━━━━━━━━━━━━━━━╮
│      *BOT DE ${ownerName}*      │
│       *MENÚ COMPLETO*    │
╰━━━━━━━━━━━━━━━━━━━━╯

❖ *Prefijo:* !
❖ *Acceso:* según el permiso indicado para cada comando

╭─❦ *INFORMACIÓN* ❦
│ ✦ !comandos — comandos públicos
│ ✦ !ping — estado del bot
│ ✦ !speedtest — memoria usada
│ ✦ !creador — información del creador
│ ✦ !info — información técnica
╰──────────────❦

╭─❦ *MENÚS ESPECIALES* ❦
│ ✦ !menugrupo
│ ✦ !menuaudio
│ ✦ !menurpg
│ ✦ !menuowner
│ ✦ !menufree
╰──────────────❦

╭─❦ *COMANDOS DE GRUPO* ❦
│ ✦ !grupo — datos del grupo
│ ✦ !admins — ver administradores
│ ✦ !tagall — mencionar integrantes (admins)
│ ✦ !ajustesgrupo — resumen de ajustes del grupo
│ ✦ !reglas — ver las reglas
│ ✦ !bienvenida on/off
│ ✦ !despedida on/off
│ ✦ !antilink on/off
│ ✦ !eliminar — responde al mensaje; el bot lo borra para todos
│ ✦ !fotogp — adjunta o responde a imagen para cambiar la foto
│ ✦ !agregar <número> — intenta añadir el número al grupo (requiere admin)
│ ✦ !encuesta <pregunta> | <opción 1> | <opción 2> — crea una encuesta
│ ✦ !recordatorio <tiempo> <aviso> — programa un aviso (ej.: 10m tomar agua)
│ ✦ !recordatorios / !cancelarrecordatorio <id> — consulta o cancela tus avisos
╰──────────────❦

╭─❦ *JUEGOS Y RPG* ❦
│ ✦ !verdad
│ ✦ !reto
│ ✦ !personalidad
│ ✦ !parejas
│ ✦ !ship
│ ✦ !kiss
│ ✦ !slap
│ ✦ !topkiss
│ ✦ !topslap
│ ✦ !quiz — trivia cooperativa; se sortea premio entre quienes acierten
│ ✦ !acertijo — acertijo cooperativo con pistas y premio sorteado
│ ✦ !bingo — cartón de cinco números y sorteo grupal
│ ✦ !car 1-5 — carrera de carros con premio aleatorio
│ ✦ !perfil
│ ✦ !aventura
│ ✦ !trabajar
│ ✦ !inventario
╰──────────────❦

╭─❦ *STICKERS* ❦
│ ✦ !s — crea un sticker desde imagen/video; responde al medio o adjúntalo
│ ✦ !s+a — crea sticker animado con audio desde un video con sonido
│ ✦ !s-name — cambia el nombre y autor del paquete de un sticker respondido
╰──────────────❦

╭─❦ *CONVERSIONES* ❦
│ ✦ !toimg — convierte un sticker respondido a imagen
│ ✦ !mp4 — convierte un sticker animado respondido a video MP4
│ ✦ !recortar [barras|blur] — convierte un video respondido a formato cuadrado 1:1
│ ✦ !tomp3 — extrae el audio de un medio respondido
╰──────────────❦

╭─❦ *DESCARGAS* ❦
│ ✦ !dcg <link> [duración] — video completo, resolución máxima 720p
│ ✦ !ytmp3 <link> — descarga solo el audio
│ ✦ !videoinfo <link> (también !vídeoinfo) — métricas públicas del video (también !video info)
│ ✦ !perfilinfo <link> o @usuario — métricas públicas del perfil o creador
╰──────────────❦

╭─❦ *ADMINISTRACIÓN DEL DUEÑO* ❦
│ ✦ !limitesmensaje on/off
│   Control seguro del límite antispam
│ ✦ !activar
│ ✦ !desactivar
│ ✦ !grupos on/off
│ ✦ !privado on/off
│ ✦ !limite on/off
│ ✦ !stickers
│ ✦ !descargas
│ ✦ !saludo on/off
│ ✦ !newactivar
│ ✦ !newdesactivar
│ ✦ !listagrupos
│ ✦ !permitir
│ ✦ !quitar
│ ✦ !sacar @usuario
│ ✦ !paquete
│ ✦ !dinamica norte|sur|us
│ ✦ !actualizar
│ ✦ !liveconectar @usuario · !comentarios <monedas> · !livedesconectar
│ ✦ !graciaslive on|off · !topregalos · !livefv @usuario
│ ✦ !menulive
│ ✦ !cerrarchat
│ ✦ !abrirchat
│ ✦ !nombregp
│ ✦ !promover @usuario
│ ✦ !degradar @usuario
│ ✦ !linkgrupo
│ ✦ !subir tiktok <video/link> <descripción> <hora>
│ ✦ !bh — pregunta si salir de grupos y qué cuentas secundarias cerrar; el bot principal no se cierra
│   Responde !bh grupos si/no y !bh cuentas no/todas/1,3; termina con !bh ejecutar o !bh no
│ ✦ !cuentas — lista las cuentas secundarias numeradas (hasta 500)
│ ✦ !cuenta conectar <número> / estado <número> / reconectar <número>
│ ✦ !cuenta codigo <número> — genera y envía el código y QR nuevos al privado del dueño
│ ✦ !cuenta desconectar <número> — requiere confirmación en privado
╰──────────────❦

╭━━━━━━━━━━━━━━━━━━━━╮
│ Usa *!comandos* para ver los comandos públicos. │
╰━━━━━━━━━━━━━━━━━━━━╯

${formatCommandCatalog('es')}`);
const menuEnglish = (ownerName) => spaceOutMenuCommands(`╭━━━━━━━━━━━━━━━━━━━━╮
│       *BOT OF ${ownerName}*       │
│          *FULL MENU*         │
╰━━━━━━━━━━━━━━━━━━━━╯

❖ *Prefix:* !
❖ *Access:* according to each command's listed permissions

╭─❦ *INFORMATION* ❦
│ ✦ !comandos — public commands
│ ✦ !ping — bot status
│ ✦ !speedtest — memory usage
│ ✦ !creador — creator information
│ ✦ !info — technical information
╰──────────────❦

╭─❦ *SPECIAL MENUS* ❦
│ ✦ !menugrupo — group menu
│ ✦ !menuaudio — audio menu
│ ✦ !menurpg — games and RPG
│ ✦ !menuowner — owner menu
│ ✦ !menufree — free commands
╰──────────────❦

╭─❦ *GROUP COMMANDS* ❦
│ ✦ !grupo — group data
│ ✦ !admins — show group admins
│ ✦ !tagall — mention all members (admins)
│ ✦ !ajustesgrupo — group settings summary
│ ✦ !reglas — show group rules
│ ✦ !bienvenida on/off — toggle welcome messages
│ ✦ !despedida on/off — toggle goodbye messages
│ ✦ !antilink on/off — toggle link protection
╰──────────────❦

╭─❦ *GAMES & RPG* ❦
│ ✦ !verdad — truth question
│ ✦ !reto — dare
│ ✦ !personalidad — random personality
│ ✦ !parejas — random couple
│ ✦ !ship — couple compatibility
│ ✦ !kiss — kiss
│ ✦ !slap — friendly slap
│ ✦ !topkiss — top kisses
│ ✦ !topslap — top friendly slaps
│ ✦ !quiz — cooperative trivia with a random prize among correct answers
│ ✦ !acertijo — cooperative riddle, hints and random prize
│ ✦ !bingo — five-number ticket and group drawing
│ ✦ !car 1-5 — car race with a random prize
│ ✦ !perfil — view profile
│ ✦ !aventura — RPG adventure
│ ✦ !trabajar — earn coins
│ ✦ !inventario — view inventory
╰──────────────❦

╭─❦ *STICKERS* ❦
│ ✦ !s — create a sticker from an image/video; reply to or attach media
│ ✦ !s+a — create an animated sticker with sound from a video
│ ✦ !s-name — change the pack name and author of a replied sticker
╰──────────────❦

╭─❦ *CONVERSIONS* ❦
│ ✦ !toimg — convert a replied sticker to an image
│ ✦ !mp4 — convert a replied animated sticker to MP4 video
│ ✦ !recortar [barras|blur] — convert a replied video to square 1:1
│ ✦ !tomp3 — extract audio from replied media
╰──────────────❦

╭─❦ *DOWNLOADS* ❦
│ ✦ !dcg <link> [duration] — full video, maximum resolution 720p
│ ✦ !ytmp3 <link> — download audio only
│ ✦ !videoinfo <link> — public video metrics (also !video info)
│ ✦ !perfilinfo <link> o @usuario — public creator profile metrics
╰──────────────❦

╭─❦ *OWNER CONTROLS* ❦
│ ✦ !limitesmensaje on/off — anti-spam limit
│ ✦ !activar — enable bot
│ ✦ !desactivar — disable bot
│ ✦ !grupos on/off — toggle groups
│ ✦ !privado on/off — toggle private chats
│ ✦ !limite on/off — toggle command limits
│ ✦ !stickers — sticker status
│ ✦ !descargas — download status
│ ✦ !saludo on/off — daily greeting
│ ✦ !newactivar — enable welcome profile
│ ✦ !newdesactivar — disable welcome profile
│ ✦ !listagrupos — list groups
│ ✦ !permitir — allow group
│ ✦ !quitar — remove allowed group
│ ✦ !sacar @user — remove member
│ ✦ !eliminar — reply to a message to delete it for everyone (bot admin)
│ ✦ !fotogp — attach/reply to an image to change group photo (bot admin)
│ ✦ !agregar <number> — add a member and welcome them (bot admin)
│ ✦ !subir tiktok <video/link> <caption> <time> — send it privately at the scheduled time
│ ✦ !paquete — set sticker pack
│ ✦ !dinamica norte|sur|us — dynamic mode
│ ✦ !actualizar — update the bot and show what is new
│ ✦ !liveconectar @user · !comentarios <coins> · !livedesconectar — TikTok LIVE alerts
│ ✦ !graciaslive on|off · !topregalos · !livefv @user — top gifters and live-start notices
│ ✦ !menulive — TikTok LIVE commands
│ ✦ !cerrarchat — close chat
│ ✦ !abrirchat — open chat
│ ✦ !nombregp — rename group
│ ✦ !promover @user — promote to admin
│ ✦ !degradar @user — remove admin rights
│ ✦ !linkgrupo — get group link
│ ✦ !cuentas — list secondary accounts and their status
│ ✦ !cuenta conectar <number> / estado <number> / reconectar <number>
│ ✦ !cuenta codigo <number> — request a new pairing code and QR by private message
│ ✦ !cuenta desconectar <number> — requires private confirmation
│ ✦ !bh — choose groups and secondary accounts; the main bot stays connected
╰──────────────❦

╭━━━━━━━━━━━━━━━━━━━━╮
│ Use *!comandos* to view public commands. │
╰━━━━━━━━━━━━━━━━━━━━╯

${formatCommandCatalog('en')}`);

const menus = {
  '!menugrupo': '╭─❦ MENÚ DE GRUPO ❦\n│ !reglas\n│ !tagall\n│ !admins\n│ !grupo\n│ !ajustesgrupo\n│ !eliminar — responder al mensaje\n│ !fotogp — adjuntar/responder a imagen\n│ !agregar +códigoPaísNúmero\n│ !cerrarchat / !abrirchat\n│ !nombregp\n│ !promover / !degradar\n╰───────────',
  '!menuaudio': '╭─❦ MENÚ AUDIO ❦\n│ !tomp3 — extrae el audio de un medio respondido\n╰───────────',
  '!menurpg': '╭─❦ MENÚ RPG ❦\n│ !perfil\n│ !aventura\n│ !trabajar\n│ !inventario\n╰───────────',
  '!menuowner': '╭─❦ MENÚ OWNER ❦\n│ !limitesmensaje on/off — límite antispam\n│ !límites si/no — confirmar o cancelar\n│ !activar / !desactivar\n│ !grupos on/off\n│ !privado on/off\n│ !limite on/off\n│ !stickers on/off · !descargas on/off\n│ !saludo on/off\n│ !newactivar / !newdesactivar\n│ !listagrupos\n│ !permitir / !quitar\n│ !sacar @usuario\n│ !eliminar / !fotogp / !agregar\n│ !subir tiktok <video/link> <descripción> <hora> — entrega privada programada, publicación manual\n│ !cuentas — listar cuentas secundarias\n│ !cuenta conectar <número> / estado <número> / reconectar <número> / desconectar <número>\n│ !bh grupos si/no; !bh cuentas no/todas/1,3; !bh ejecutar o !bh no\n│ !dinamica norte/sur/us\n│ !actualizar — actualizar el bot y ver las novedades\n│ !liveconectar @usuario; !comentarios <monedas>; !livedesconectar\n│ !graciaslive on|off; !topregalos; !livefv @usuario\n│ !estado live; !alerta regalo; !meta likes\n│ !menulive; !tiktokgrupo on|off\n│ !paquete\n╰───────────',
  '!menufree': '╭─❦ MENÚ FREE ❦\n│ !ping — comprueba que el bot está activo\n│ !info — muestra información técnica\n│ !s — crea stickers desde imágenes/videos\n│ !toimg — convierte sticker a imagen\n│ !mp4 — convierte sticker animado a video\n│ !verdad / !reto — juegos de grupo\n╰───────────',
};
function publicCommandsMenu() {
  return spaceOutMenuCommands(`╭━━━━━━━━━━━━━━━━━━━━╮
│      ❦ MENÚ PÚBLICO ❦      │
╰━━━━━━━━━━━━━━━━━━━━╯

╭─❦ *STICKERS* ❦
│ ✦ !s — crea sticker desde imagen/video; responde al medio o adjúntalo
│ ✦ !s+a — sticker animado con sonido; responde a video con audio (audio máx. 120 s, video máx. 20 s)
│ ✦ !s-name — cambia el nombre y autor del paquete del sticker respondido
╰──────────────❦

╭─❦ *DESCARGA* ❦
│ ✦ !dcg <link> [duración] — descarga video hasta 720p; ejemplo: !dcg <link> 10 s. Omite la duración para descargarlo completo, con un máximo de 720p
│ ✦ !ytmp3 <link> — descarga solo el audio
│ ✦ !videoinfo <link> (también !vídeoinfo) — consulta métricas públicas del video (también !video info <link>)
│ ✦ !perfilinfo <link> o @usuario — consulta métricas públicas del perfil o del creador del video
╰──────────────❦

╭─❦ *GRUPO* ❦
│ ✦ !grupo — muestra nombre, miembros, admins y recibos/vistas
│ ✦ !admins — lista administradores del grupo
│ ✦ !ajustesgrupo — resume quién puede escribir, editar información y añadir miembros, y si se aprueban solicitudes
│ ✦ !tagall [aviso] — menciona a todos; requiere que quien lo use sea admin
│ ✦ !reglas — muestra las reglas configuradas; responde si no hay reglas
│ ✦ !sacar @usuario1 [@usuario2 ...] — retira hasta 10 integrantes mencionados; lo pueden usar el dueño y los administradores del grupo
│ ✦ !agregar <número1>, <número2>, ... — añade hasta 10 números al grupo; lo pueden usar el dueño y los administradores del grupo
│ ✦ !cmgrup — ve la lista completa de comandos de administrador (solo dueño o admin del grupo)
│ ✦ !encuesta <pregunta> | <opción 1> | <opción 2> — crea una encuesta en el grupo
│ ✦ !recordatorio <tiempo> <aviso> — programa un aviso (ej.: 10m tomar agua)
│ ✦ !recordatorios — consulta tus avisos pendientes en este chat
│ ✦ !cancelarrecordatorio <id> — cancela uno de tus avisos
╰──────────────❦

╭─❦ *JUEGOS Y RPG* ❦
│ ✦ !verdad — pregunta de verdad aleatoria en el grupo
│ ✦ !reto — reto aleatorio para el grupo
│ ✦ !personalidad — resultado de personalidad aleatorio
│ ✦ !parejas / !ship — pareja aleatoria y compatibilidad
│ ✦ !kiss / !slap — acción amistosa aleatoria a un miembro
│ ✦ !topkiss / !topslap — muestra una lista de participantes
│ ✦ !quiz — trivia cooperativa; sortea monedas entre quienes aciertan
│ ✦ !acertijo — resuelve entre todos con hasta dos pistas; sortea monedas entre participantes
│ ✦ !bingo — registra cinco números y gana un premio aleatorio según los aciertos
│ ✦ !car 1-5 — vota por un carro; el premio cambia al azar en cada carrera
│ ✦ !perfil [@usuario] — muestra perfil; sin mención, muestra el tuyo
│ ✦ !aventura — gana XP y monedas de RPG
│ ✦ !trabajar — gana monedas; cada 5 trabajos da un objeto
│ ✦ !inventario — consulta tus objetos del RPG
╰──────────────❦

╭─❦ *CONVERTIDORES* ❦
│ ✦ !toimg — convierte un sticker a imagen
│ ✦ !mp4 — convierte un sticker animado a video MP4
│ ✦ !recortar [modo] — convierte un video respondido a formato 1:1
│ ✦ !tomp3 — extrae el audio de un medio respondido
╰──────────────❦

╭━━━━━━━━━━━━━━━━━━━━╮
│ ✨ Usa !comandos una vez cada hora. │
│ ✨ Disfruta el bot.                 │
╰━━━━━━━━━━━━━━━━━━━━╯`);
}

const truths = [
  '¿Cuál es el último mensaje que te hizo reír?', '¿Qué hábito te gustaría cambiar?', '¿Cuál es tu canción más escuchada?',
  '¿Qué secreto inocente nunca has contado en el grupo?', '¿Qué talento oculto tienes?',
];
const dares = [
  'Envía un sticker que describa tu estado actual.', 'Escribe una frase usando solo emojis.', 'Cambia tu foto de perfil durante 5 minutos.',
  'Manda un audio diciendo una frase divertida.', 'Saluda a la última persona que escribió.',
];
const personalities = ['Líder', 'Creativo/a', 'Aventurero/a', 'Analítico/a', 'Pacificador/a', 'Comediante'];
const CAR_EMOJIS = ['🚘', '🚗', '🏎️', '🚔', '🛒'];
const text = (body, cmd) => body.trim().slice(cmd.length).trim();

function mentionedJid(message) {
  const own = unwrapMessage(message?.message);
  for (const value of Object.values(own || {})) {
    const ids = value?.contextInfo?.mentionedJid;
    if (Array.isArray(ids) && ids[0]) return ids[0];
  }
  return null;
}

function profileTarget(message, body, cmd) {
  const mentioned = mentionedJid(message);
  if (mentioned) return mentioned.replace(/:\d+(?=@)/, '');
  const raw = text(body, cmd).split(/\s+/)[0] || '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 8 && digits.length <= 15) return `${digits}@s.whatsapp.net`;
  return message.key.participant || message.key.remoteJid;
}

function profileFor(jid) {
  const key = String(jid || '').replace(/:\d+(?=@)/, '');
  const profile = (data.rpg[key] ||= { xp: 0, coins: 0, inventory: [], workCount: 0 });
  if (!Array.isArray(profile.inventory)) profile.inventory = [];
  profile.xp = Number(profile.xp) || 0;
  profile.coins = Number(profile.coins) || 0;
  profile.workCount = Number(profile.workCount) || 0;
  return profile;
}

function cleanJid(jid) {
  return String(jid || '').replace(/:\d+(?=@)/, '');
}

function participantJids(contact) {
  const values = typeof contact === 'string'
    ? [contact]
    : ['id', 'jid', 'lid', 'phoneNumber', 'pn'].map((key) => contact?.[key]);
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim())
    .map((value) => {
      const cleaned = cleanJid(value.trim());
      return cleaned.includes('@') ? cleaned : /^\d{8,15}$/.test(cleaned) ? `${cleaned}@s.whatsapp.net` : '';
    }).filter(Boolean))];
}

function primaryParticipantJid(contact) {
  return participantJids(contact)[0] || '';
}

// Máximo de números/menciones que !agregar y !sacar aceptan en una sola llamada.
const MAX_AGREGAR_SACAR_BATCH = 10;

// De un resultado de groupParticipantsUpdate, los jids originales (con su forma
// exacta, para poder mencionarlos) cuyo alta/retiro tuvo estado 200. Cada
// objetivo necesita exactamente una entrada que lo referencie (sin duplicados
// ambiguos) y con estado 200; si la respuesta trae más entradas de las
// esperadas, se descarta por completo (respuesta no confiable).
function successfulParticipantIds(results, targets) {
  if (!Array.isArray(results) || results.length > targets.length) return [];
  const normalizedTargets = targets.map(normalizeJid);
  const counts = new Map();
  const statuses = new Map();
  for (let index = 0; index < results.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(results, index)) continue;
    const item = results[index];
    const normalized = normalizeJid(item?.jid);
    if (!normalized) continue;
    counts.set(normalized, (counts.get(normalized) || 0) + 1);
    statuses.set(normalized, String(item?.status));
  }
  return targets.filter((target, index) => {
    const normalized = normalizedTargets[index];
    return counts.get(normalized) === 1 && statuses.get(normalized) === '200';
  });
}

function participantMatches(participant, target) {
  const candidateIds = participantJids(participant);
  const targetIds = participantJids(target);
  if (candidateIds.some((id) => targetIds.includes(id))) return true;
  const candidateNumber = String(participant?.phoneNumber || participant?.pn || '').replace(/\D/g, '');
  const targetNumber = String(target?.phoneNumber || target?.pn || '').replace(/\D/g, '')
    || targetIds.find((id) => id.endsWith('@s.whatsapp.net'))?.split('@')[0];
  return !!candidateNumber && !!targetNumber && candidateNumber === targetNumber;
}

async function resolveIdentity(sock, groupJid, requested, fallbackName = '') {
  const group = groupJid?.endsWith('@g.us') ? await groupMetadata(sock, groupJid) : null;
  const member = group?.participants?.find((item) => participantMatches(item, requested));
  const requestedJid = primaryParticipantJid(requested);
  const jid = cleanJid(member?.id || member?.jid || member?.lid || requestedJid);
  const phoneJid = [member?.phoneNumber, member?.pn, requested?.phoneNumber, requested?.pn,
    ...participantJids(requested)].find((value) => typeof value === 'string' && value.includes('@s.whatsapp.net'));
  let number = String(member?.phoneNumber || member?.pn || requested?.phoneNumber || requested?.pn
    || (phoneJid ? phoneJid.split('@')[0] : jid.endsWith('@s.whatsapp.net') ? jid.split('@')[0] : '')).replace(/\D/g, '');
  let name = member?.name || member?.notify || member?.verifiedName || member?.vname
    || requested?.name || requested?.notify || requested?.verifiedName || fallbackName || '';
  if (number) {
    try {
      const known = await sock.onWhatsApp(number);
      const record = known?.find?.((item) => item?.jid && item.jid.split('@')[0] === number);
      if (record?.notify) name ||= record.notify;
      if (record?.jid?.endsWith('@s.whatsapp.net')) number = record.jid.split('@')[0];
    } catch {}
  }
  let about = '';
  if (typeof sock.fetchStatus === 'function') {
    try {
      const status = await sock.fetchStatus(jid);
      const value = typeof status === 'string' ? status
        : typeof status?.status === 'string' ? status.status
          : typeof status?.[0]?.status === 'string' ? status[0].status : '';
      about = value.trim();
    } catch {}
  }
  return { jid, number, name: name || profileFor(jid).name || 'Sin nombre disponible', about };
}

function profileCaption(identity, heading = '*[BOT]* Perfil', footer = '') {
  const target = identity.jid;
  const profile = profileFor(target);
  const phone = identity.number ? `+${identity.number}` : 'No disponible desde este grupo';
  const userMention = mention(target);
  const displayName = identity.name === 'Sin nombre disponible' ? userMention : identity.name;
  const state = typeof identity.connectionState === 'string'
    ? identity.connectionState
    : typeof identity.about === 'string' ? identity.about : '';
  const about = state ? `\nEstado: ${state}` : '';
  const lines = [
    heading,
    `Nombre: ${displayName}`,
    `Número: ${phone}`,
    `Usuario: ${userMention}${about}`,
    `XP: ${profile.xp}`,
    `Monedas: ${profile.coins}`,
    `Inventario: ${profile.inventory.length} items recolectados`,
  ];
  if (footer) lines.push('', footer);
  return lines.join('\n');
}

async function sendProfileCard(sock, chatId, identity, {
  quoted, heading, footer, connectionState, includeContent = false,
} = {}) {
  const cardIdentity = connectionState ? { ...identity, connectionState } : identity;
  const caption = profileCaption(cardIdentity, heading, footer);
  const options = quoted ? { quoted } : undefined;
  let content = null;
  let photoFooter = '\nFoto: no es pública o WhatsApp no permitió consultarla.';
  try {
    const picture = await sock.profilePictureUrl(identity.jid, 'image');
    const response = await fetch(picture, { signal: AbortSignal.timeout(30 * 1000) });
    if (response.ok) {
      photoFooter = '\nFoto: imagen de perfil adjunta';
      content = {
        image: Buffer.from(await response.arrayBuffer()),
        mimetype: 'image/jpeg',
        caption: `${caption}${photoFooter}`,
        mentions: [identity.jid],
      };
    }
  } catch {}
  if (!content) {
    content = {
      text: `${caption}${photoFooter}`,
      mentions: [identity.jid],
    };
  }
  let sent;
  try {
    sent = await sock.sendMessage(chatId, content, options);
  } catch (error) {
    if (!content.image) throw error;
    photoFooter = '\nFoto: no es pública o WhatsApp no permitió consultarla.';
    content = { text: `${caption}${photoFooter}`, mentions: [identity.jid] };
    sent = await sock.sendMessage(chatId, content, options);
  }
  return includeContent ? { sent, content, photoFooter } : sent;
}

function messageContextInfo(message) {
  const own = unwrapMessage(message?.message);
  for (const value of Object.values(own || {})) {
    if (value?.contextInfo) return value.contextInfo;
  }
  return null;
}

function isBotGroupAdmin(metadata, sock) {
  const botIds = [sock?.user?.id, sock?.user?.lid, sock?.user?.jid]
    .filter(Boolean).map(normalizeJid);
  return (metadata?.participants || []).some((participant) => participant?.admin
    && [participant.id, participant.jid, participant.phoneNumber, participant.lid]
      .filter(Boolean).map(normalizeJid).some((id) => botIds.includes(id)));
}

function getQuotedMessageKey(message, sock, groupJid) {
  const context = messageContextInfo(message);
  if (!context?.stanzaId) return null;
  const participant = context.participant || context.participantPn || context.participantLid;
  const botIds = [sock?.user?.id, sock?.user?.lid, sock?.user?.jid]
    .filter(Boolean).map((id) => String(id).replace(/:\d+(?=@)/, ''));
  const cleanParticipant = String(participant || '').replace(/:\d+(?=@)/, '');
  return {
    remoteJid: groupJid,
    id: context.stanzaId,
    ...(participant ? { participant } : {}),
    fromMe: !!cleanParticipant && botIds.includes(cleanParticipant),
  };
}

function imageMessageForGroupPhoto(message) {
  const own = unwrapMessage(message?.message);
  if (own?.imageMessage) return own.imageMessage;
  const quoted = unwrapMessage(messageContextInfo(message)?.quotedMessage);
  return quoted?.imageMessage || null;
}

async function readLimitedStream(stream, maxBytes) {
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const data = Buffer.from(chunk);
      total += data.length;
      if (total > maxBytes) throw new Error('La imagen supera el máximo permitido de 5 MB.');
      chunks.push(data);
    }
  } catch (error) {
    stream?.destroy?.();
    throw error;
  }
  if (!total) throw new Error('La imagen está vacía o no se pudo descargar.');
  return Buffer.concat(chunks, total);
}

async function updateGroupPicture(sock, groupJid, message, downloader = downloadContentFromMessage) {
  const image = imageMessageForGroupPhoto(message);
  if (!image) throw new Error('Adjunta una imagen con !fotogp o responde a una imagen con !fotogp.');
  const stream = await downloader(image, 'image');
  const buffer = await readLimitedStream(stream, 5 * 1024 * 1024);
  await sock.updateProfilePicture(groupJid, buffer);
}

const recentWelcomeMessages = new Map();
async function updateWelcomeConnectionState(sock, groupJid, participant, identity, card, heading, footer) {
  const recipientIds = [
    ...participantJids(participant),
    identity.jid,
    ...(identity.number ? [`${identity.number}@s.whatsapp.net`] : []),
  ];
  const state = groupReceiptTracker.hasReceipt(card.sent.key, recipientIds) ? 'conectado' : 'desconectado';
  const updatedIdentity = { ...identity, about: '', connectionState: state };
  const updatedContent = { ...card.content, edit: card.sent.key };
  const profile = profileCaption(updatedIdentity, heading, footer);
  if (Object.hasOwn(updatedContent, 'caption')) updatedContent.caption = `${profile}${card.photoFooter}`;
  else updatedContent.text = `${profile}${card.photoFooter}`;
  try {
    await sock.sendMessage(groupJid, updatedContent);
  } catch (error) {
    logger.warn(`No se pudo actualizar el estado de bienvenida en ${groupJid}: ${error?.message || error}`);
  }
}

async function sendWelcome(sock, groupJid, requestedJid) {
  const participantId = primaryParticipantJid(requestedJid);
  if (!participantId) throw new Error('WhatsApp no proporcionó un identificador válido del nuevo integrante.');
  const key = `${groupJid}:${participantId}`;
  const now = Date.now();
  if (now - (recentWelcomeMessages.get(key) || 0) < 60 * 1000) return false;
  recentWelcomeMessages.set(key, now);
  if (recentWelcomeMessages.size > 500) {
    for (const [oldKey, timestamp] of recentWelcomeMessages) {
      if (now - timestamp > 5 * 60 * 1000) recentWelcomeMessages.delete(oldKey);
    }
  }
  try {
    const identity = await resolveIdentity(sock, groupJid, requestedJid);
    // Sin nombre conocido se usa la mención: WhatsApp muestra ahí el de su cuenta.
    const known = identity.name === 'Sin nombre disponible' ? '' : String(identity.name || '').replace(/[\r\n*]/g, ' ').trim();
    const heading = `*[BOT]* ¡Bienvenido ${known || mention(identity.jid)}!`;
    const footer = 'Escribe !perfil para ver tu perfil y !comandos para consultar comandos.';
    const card = await sendProfileCard(sock, groupJid, identity, {
      heading,
      footer,
      connectionState: 'consultando',
      includeContent: true,
    });
    if (card.sent?.key) {
      rememberSentMessage(card.sent.key);
      const timer = setTimeout(() => {
        void updateWelcomeConnectionState(sock, groupJid, requestedJid, identity, card, heading, footer);
      }, 5000);
      timer.unref?.();
    }
    return true;
  } catch (error) {
    try {
      const id = participantId;
      await sock.sendMessage(groupJid, {
        text: `*[BOT]* ¡Bienvenido ${mention(id)} al grupo! Escribe !perfil y !comandos para empezar.`,
        mentions: [id],
      });
      logger.warn(`Se envió bienvenida simple en ${groupJid}: ${error?.message || error}`);
      return true;
    } catch (fallbackError) {
      recentWelcomeMessages.delete(key);
      throw fallbackError;
    }
  }
}

function recordMessage(message) {
  const jid = message?.key?.remoteJid;
  const sender = message?.key?.participant;
  if (!jid?.endsWith('@g.us') || !sender || message.key.fromMe) return;
  const profile = profileFor(sender);
  profile.xp += 1;
  // WhatsApp no da el nombre de los miembros: se recuerda el que muestran al escribir.
  if (message.pushName) profile.name = String(message.pushName).replace(/[\r\n*]/g, ' ').trim().slice(0, 60);
  save();
}

async function profileCommand(message, sock, reply, body, cmd) {
  const requested = profileTarget(message, body, cmd);
  const sender = cleanJid(message.key.participant || message.key.remoteJid);
  const fallbackName = cleanJid(requested) === sender ? message.pushName || '' : '';
  const identity = await resolveIdentity(sock, message.key.remoteJid, requested, fallbackName);
  return sendProfileCard(sock, message.key.remoteJid, identity, { quoted: message });
}

function carBoard(game) {
  const picked = new Map(Object.entries(game.picks || {}));
  return CAR_EMOJIS.map((emoji, index) => {
    const number = index + 1;
    const users = [...picked.entries()]
      .filter(([, car]) => Number(car) === number)
      .map(([jid]) => mention(jid));
    return `carro ${number}: ${emoji}${users.length ? ` — elegido por ${users.join(', ')}` : ''}`;
  }).join('\n');
}

function scheduleCarTimeout(jid, sock) {
  clearTimeout(carTimers.get(jid));
  carTimers.set(jid, setTimeout(async () => {
    carTimers.delete(jid);
    const state = data.chat[jid];
    const game = state?.carGame;
    if (!game?.active || Object.keys(game.picks || {}).length >= 5) return;
    state.carGame = { active: false, picks: {}, cancelledAt: Date.now() };
    save();
    try {
      await sock.sendMessage(jid, {
        text: `La carrera de carros se canceló por falta de nuevos participantes.\n\nHabía ${Object.keys(game.picks || {}).length}/5 puestos ocupados.\nEscribe !car para iniciar una nueva carrera.`,
      });
    } catch {}
  }, 60 * 1000));
}

async function carGame(message, sock, reply, body, isGroup) {
  if (!isGroup) return reply('!car solo funciona dentro de un grupo.');
  const jid = message.key.remoteJid;
  const user = cleanJid(message.key.participant || jid);
  const state = chatState(jid);
  const now = Date.now();
  const nextAt = Number(state.carNextAt) || 0;
  if (nextAt > now && !state.carGame?.active) {
    const minutes = Math.ceil((nextAt - now) / 60000);
    return reply(`Este minijuego ya terminó. Podrá jugarse de nuevo en aproximadamente ${minutes} minuto${minutes === 1 ? '' : 's'}.`);
  }
  if (!state.carGame || !state.carGame.active) {
    state.carGame = { active: true, picks: {}, startedAt: now };
    save();
    scheduleCarTimeout(jid, sock);
  }
  const game = state.carGame;
  const choice = text(body, '!car').trim();
  if (!choice) {
    const participants = Object.keys(game.picks || {});
    return sock.sendMessage(jid, {
      text: `🏁 *CARRERA DE CARROS* 🏁\n\n${carBoard(game)}\n\nPuestos libres: ${5 - participants.length}\nCada usuario puede elegir un carro una sola vez.\nUsa: !car <1, 2, 3, 4 o 5>\nSe necesitan 5 participantes distintos.`,
      ...(participants.length ? { mentions: participants } : {}),
    }, { quoted: message });
  }
  if (!/^[1-5]$/.test(choice)) return reply('Elige un carro válido del 1 al 5. Ejemplo: !car 3');
  if (Object.prototype.hasOwnProperty.call(game.picks, user)) {
    return reply(`Ya elegiste el carro ${game.picks[user]}. Cada usuario solo puede elegir una vez en esta ronda.`);
  }
  if (Object.values(game.picks).includes(Number(choice))) {
    return reply(`El carro ${choice} ya fue elegido por otro usuario. Elige otro carro disponible.`);
  }
  game.picks[user] = Number(choice);
  save();
  const participants = Object.keys(game.picks);
  if (participants.length < 5) {
    scheduleCarTimeout(jid, sock);
    return sock.sendMessage(jid, {
      text: `✅ ${mention(user)} eligió el carro ${choice}: ${CAR_EMOJIS[Number(choice) - 1]}\n\n${carBoard(game)}\n\nPuestos libres: ${5 - participants.length}\nFaltan ${5 - participants.length} participante${participants.length === 1 ? '' : 's'} para sortear.`,
      mentions: participants,
    }, { quoted: message });
  }

  clearTimeout(carTimers.get(jid));
  carTimers.delete(jid);
  const winnerCar = Math.floor(Math.random() * CAR_EMOJIS.length) + 1;
  const winnerUsers = participants.filter((id) => Number(game.picks[id]) === winnerCar);
  const rewardCoins = 10 + Math.floor(Math.random() * 21);
  try {
    state.carNextAt = Date.now() + 30 * 60 * 1000;
    state.carGame = { active: false, picks: {}, finishedAt: Date.now() };
    for (const winner of winnerUsers) profileFor(winner).coins += rewardCoins;
    save();
    const winnerText = winnerUsers.length
      ? `${winnerUsers.map(mention).join(', ')} recibió${winnerUsers.length > 1 ? 'eron' : ''} ${rewardCoins} monedas.`
      : 'Nadie eligió ese carro, así que no hubo ganador para entregar monedas.';
    return await sock.sendMessage(jid, {
      text: `🏆 *¡GANADOR!*\n\nGanó el carro ${winnerCar}: ${CAR_EMOJIS[winnerCar - 1]}\n${winnerText}\n\nEl minijuego volverá a estar disponible en 30 minutos.`,
      ...(winnerUsers.length ? { mentions: winnerUsers } : {}),
    }, { quoted: message });
  } catch (error) {
    state.carNextAt = Date.now() + 30 * 60 * 1000;
    state.carGame = { active: false, picks: {}, finishedAt: Date.now() };
    save();
    return reply('La carrera terminó, pero no pude actualizar el mensaje final. Intenta de nuevo más tarde.');
  }
}

async function groupMetadata(sock, jid) {
  try { return await sock.groupMetadata(jid); } catch { return null; }
}

function shouldDeleteLinkedMessage(metadata, message, sock) {
  if (message?.key?.fromMe || isGroupAdmin(metadata, message)) return false;
  const ownIds = [sock?.user?.id, sock?.user?.lid, sock?.user?.jid].filter(Boolean).map(normalizeJid);
  return (metadata?.participants || []).some((participant) => participant?.admin
    && [participant.id, participant.jid, participant.phoneNumber, participant.lid]
      .filter(Boolean).map(normalizeJid).some((id) => ownIds.includes(id)));
}

function rememberMessageReceipts(updates) {
  groupReceiptTracker.rememberUpdates(updates);
}

function rememberSentMessage(key) {
  groupReceiptTracker.rememberSent(key);
}

// recipients: cuántos integrantes podían recibir el mensaje (miembros menos el
// bot, que es quien lo envía). delivered/read vienen de groupReceiptTracker.counts().
function groupReceiptBreakdown(recipients, { delivered, read }, { final = false } = {}) {
  const total = delivered + read;
  const notReached = Math.max(recipients - total, 0);
  const notReachedLabel = final
    ? `👻 Desconectados: *${notReached}* (no significa que sigan desconectados ahora mismo)`
    : `👻 No le llegó (aún): *${notReached}*`;
  const lines = [`│ 📬 Recibido: *${delivered}*`, `│ 👁️ Visto: *${read}*`, `│ 📊 Total: *${total}*`, `│ ${notReachedLabel}`];
  return lines.join('\n');
}

function groupSummary(subject, members, admins, receiptLine) {
  return `╭─❦ *INFORMACIÓN DEL GRUPO* ❦\n│ ✦ *${subject || 'Grupo'}*\n│ 👥 miembros: *${members}*\n${receiptLine}\n│ 🛡️ admin: *${admins}*\n╰──────────────❦`;
}

function groupAdminCommandsMenu() {
  return `╭─❦ *COMANDOS DE ADMINISTRADOR* ❦\n│ ✦ !sacar @usuario1 [@usuario2 ...] — expulsa hasta 10 integrantes mencionados\n│ ✦ !agregar <número1>, <número2>, ... — añade hasta 10 números al grupo (uno o varios, separados por coma)\n│ ✦ !eliminar — responde a un mensaje de cualquiera para borrarlo\n│ ✦ !fotogp — responde a una imagen para ponerla de foto del grupo\n│ ✦ !tagall [aviso] — menciona a todos los integrantes\n│ ✦ !reglas <texto> / !reglas borrar — escribe o borra las reglas del grupo\n│ ✦ !cmgrup — muestra este mensaje\n│\n│ Puede usarlos el dueño del bot o cualquier administrador del grupo.\n│ !sacar, !agregar, !eliminar y !fotogp requieren además que quien los use sea administrador de ESTE grupo (el dueño incluido) y que el bot también lo sea.\n╰──────────────❦`;
}

function groupSettingsSummary(metadata) {
  const mode = (value, enabled, disabled) => typeof value === 'boolean' ? (value ? enabled : disabled) : 'No disponible';
  return `╭─❦ *AJUSTES DEL GRUPO* ❦\n│ Grupo: *${metadata.subject || 'Sin nombre'}*\n│ Quién puede escribir: *${mode(metadata.announce, 'Solo administradores', 'Todos los miembros')}*\n│ Quién puede editar información: *${mode(metadata.restrict, 'Solo administradores', 'Todos los miembros')}*\n│ Quién puede añadir miembros: *${mode(metadata.memberAddMode, 'Todos los miembros', 'Solo administradores')}*\n│ Aprobación de solicitudes para unirse: *${mode(metadata.joinApprovalMode, 'Activada', 'Desactivada')}*\n╰──────────────❦`;
}

async function groupCommand(message, sock, reply, body, cmd) {
  const jid = message.key.remoteJid;
  const g = await groupMetadata(sock, jid);
  if (!g) return reply('Este comando solo funciona dentro de un grupo.');
  if (cmd === '!grupo') {
    const members = g.participants || [];
    const admins = members.filter((member) => member.admin).length;
    const recipientCount = (list) => list.filter((member) => !isBotParticipant(member, sock)).length;
    const sent = await reply(groupSummary(g.subject, members.length, admins, '│ 📬 Recibido/Visto: *consultando...*'));
    if (sent?.key) {
      rememberSentMessage(sent.key);
      // Los recibos de entrega/lectura de WhatsApp pueden tardar bastante en llegar
      // (depende de que cada integrante tenga el teléfono encendido y la app abierta),
      // así que se revisa varias veces en vez de una sola a los 5 s, que casi siempre
      // mostraba un número engañosamente bajo.
      const updateSummary = async (elapsedMs, { final = false } = {}) => {
        const latest = await groupMetadata(sock, jid);
        const latestMembers = latest?.participants || members;
        const latestAdmins = latestMembers.filter((member) => member.admin).length;
        const receiptLine = groupReceiptBreakdown(
          recipientCount(latestMembers),
          groupReceiptTracker.counts(sent.key, [sock.user?.id, sock.user?.lid]),
          { final },
        );
        try {
          await sock.sendMessage(jid, {
            text: `*[bot]* ${groupSummary(latest?.subject || g.subject, latestMembers.length, latestAdmins, receiptLine)}`,
            edit: sent.key,
          });
        } catch (error) {
          logger.warn(`No se pudo actualizar !grupo: ${error?.message || error}`);
        }
      };
      setTimeout(() => updateSummary(20000), 20000).unref?.();
      setTimeout(() => updateSummary(60000, { final: true }), 60000).unref?.();
    }
    return sent;
  }
  if (cmd === '!admins') {
    const adminMembers = (g.participants || []).filter((p) => p.admin);
    const admins = adminMembers.map((p) => `• ${mention(p.id)}`).join('\n');
    return sock.sendMessage(jid, {
      text: `Administradores:\n${admins || 'No se encontraron administradores.'}`,
      mentions: adminMembers.map((p) => p.id),
    }, { quoted: message });
  }
  if (cmd === '!ajustesgrupo') return reply(groupSettingsSummary(g));
  if (cmd === '!cmgrup') return reply(groupAdminCommandsMenu());
  if (cmd === '!tagall') {
    if (!isGroupAdmin(g, message)) return reply('Solo los administradores del grupo pueden usar !tagall.');
    const members = g.participants || [];
    if (!members.length) return reply('No pude leer los miembros del grupo.');
    return sock.sendMessage(jid, { text: `${text(body, cmd) || 'Llamado general'}\n\n${members.map((p) => mention(p.id)).join(' ')}`, mentions: members.map((p) => p.id) }, { quoted: message });
  }
  if (cmd === '!reglas') {
    const rules = text(body, cmd);
    if (!rules) return reply(chatState(jid).rules || 'No hay reglas configuradas en este grupo. Un administrador puede escribirlas con !reglas <texto>.');
    if (!isGroupAdmin(g, message)) return reply('Solo los administradores del grupo pueden cambiar las reglas.');
    if (rules.length > 2000) return reply('Las reglas admiten hasta 2000 caracteres.');
    const clear = rules.toLowerCase() === 'borrar';
    if (clear) delete chatState(jid).rules;
    else chatState(jid).rules = rules;
    save();
    return reply(clear ? 'Reglas borradas.' : 'Reglas guardadas.');
  }
  if (cmd === '!bienvenida' || cmd === '!despedida' || cmd === '!antilink') {
    const setting = cmd.slice(1);
    const value = text(body, cmd).toLowerCase();
    if (!['on', 'off'].includes(value)) return reply(`Uso: ${cmd} on o ${cmd} off`);
    if (!isGroupAdmin(g, message)) return reply('Solo los administradores del grupo pueden cambiar este ajuste.');
    if (cmd === '!antilink' && value === 'on' && !isBotGroupAdmin(g, sock)) {
      return reply('Para activar !antilink, primero convierte al bot en administrador del grupo.');
    }
    chatState(jid)[setting] = value === 'on'; save();
    if (setting === 'bienvenida') {
      const groups = getSetting('newWelcomeGroups') || {};
      groups[jid] = value === 'on';
      setSetting('newWelcomeGroups', groups);
      return reply(value === 'on'
        ? 'Bienvenida activada: cada nuevo integrante recibirá su perfil completo, incluida su foto si está disponible.'
        : 'Bienvenida con perfil completo desactivada en este grupo.');
    }
    return reply(`${setting} ${value === 'on' ? 'activada' : 'desactivada'} en este grupo.`);
  }
}

async function ownerGroupCommand(message, sock, reply, body, cmd, isGroup) {
  if (!isGroup) return reply(`${cmd} solo funciona dentro de un grupo.`);
  const jid = message.key.remoteJid;
  const metadata = await groupMetadata(sock, jid);
  if (!metadata) {
    logger.warn(`${cmd}: no se pudieron leer los datos del grupo ${jid}.`);
    return reply('No pude consultar el grupo. No se preparó ninguna acción.');
  }
  if (!isGroupAdmin(metadata, message)) return reply('Solo un administrador del grupo puede preparar esta acción.');
  if (!isBotGroupAdmin(metadata, sock)) return reply('El bot debe ser administrador del grupo para ejecutar esta acción.');

  if (cmd === '!eliminar') {
    const context = messageContextInfo(message);
    const key = getQuotedMessageKey(message, sock, jid);
    if (!context?.quotedMessage || !key?.participant) return reply('Responde al mensaje que quieres borrar y escribe !eliminar.');
    // Se borra al momento: responder al mensaje ya indica cuál es.
    try {
      await sock.sendMessage(jid, { delete: key });
    } catch (error) {
      logger.warn(`!eliminar no pudo borrar en ${jid}: ${error?.message || error}`);
      return reply('WhatsApp no permitió borrar ese mensaje. Inténtalo de nuevo.');
    }
    return undefined;
  }

  if (cmd === '!fotogp') {
    if (typeof sock.updateProfilePicture !== 'function') return reply('Esta conexión no permite cambiar la foto del grupo.');
    if (!imageMessageForGroupPhoto(message)) return reply('Adjunta una imagen con !fotogp o responde a una imagen con !fotogp.');
    return runOwnerGroupAction(message, sock, reply, cmd, 'foto del grupo', async (currentSock) => {
      await updateGroupPicture(currentSock, jid, message);
      return 'Foto del grupo actualizada.';
    }, metadata);
  }

  if (cmd === '!agregar') {
    const raw = text(body, cmd);
    const segments = raw.split(',').map((segment) => segment.trim()).filter(Boolean);
    if (!segments.length) {
      return reply(`Uso: !agregar <número con código de país>[, <número2>, ... hasta ${MAX_AGREGAR_SACAR_BATCH}].`);
    }
    if (segments.length > MAX_AGREGAR_SACAR_BATCH) {
      return reply(`Puedes agregar hasta ${MAX_AGREGAR_SACAR_BATCH} números a la vez.`);
    }
    const invalid = [];
    const digitsList = [];
    for (const segment of segments) {
      const segmentDigits = segment.replace(/\D/g, '');
      if (!/^\+?[\d\s().-]+$/.test(segment) || segmentDigits.length < 8 || segmentDigits.length > 15) {
        invalid.push(segment);
      } else {
        digitsList.push(segmentDigits);
      }
    }
    if (!digitsList.length) {
      return reply(`Uso: !agregar <número con código de país>[, <número2>, ... hasta ${MAX_AGREGAR_SACAR_BATCH}].`);
    }
    const uniqueDigits = [...new Set(digitsList)];
    const alreadyInGroup = [];
    const toAdd = [];
    for (const digitsItem of uniqueDigits) {
      const targetJid = `${digitsItem}@s.whatsapp.net`;
      if ((metadata.participants || []).some((participant) => participantMatches(participant, targetJid))) {
        alreadyInGroup.push(digitsItem);
      } else {
        toAdd.push(digitsItem);
      }
    }
    if (!toAdd.length) {
      return reply(alreadyInGroup.length
        ? 'Ese número ya aparece en el grupo.'
        : `Uso: !agregar <número con código de país>[, <número2>, ... hasta ${MAX_AGREGAR_SACAR_BATCH}].`);
    }
    const targets = toAdd.map((digitsItem) => `${digitsItem}@s.whatsapp.net`);
    return runOwnerGroupAction(message, sock, reply, cmd, targets, async (currentSock, pending, latest) => {
      const pendingTargets = pending.targets.filter((pendingTarget) => {
        return !(latest.participants || []).some((participant) => participantMatches(participant, pendingTarget));
      });
      if (!pendingTargets.length) throw new Error('Esos números ya forman parte del grupo.');
      pendingTargets.forEach((pendingTarget) => suppressGroupAction(jid, pendingTarget, 'add'));
      let results;
      try {
        results = await currentSock.groupParticipantsUpdate(jid, pendingTargets, 'add');
      } catch (error) {
        pendingTargets.forEach((pendingTarget) => clearSuppressedGroupAction(jid, pendingTarget, 'add'));
        throw error;
      }
      const succeeded = successfulParticipantIds(results, pendingTargets);
      const failed = pendingTargets.filter((pendingTarget) => !succeeded.includes(pendingTarget));
      failed.forEach((pendingTarget) => clearSuppressedGroupAction(jid, pendingTarget, 'add'));

      // La privacidad del contacto suele bloquear el alta directa; WhatsApp
      // ofrece entonces una invitación privada en su lugar, uno por uno.
      const invited = [];
      const reallyFailed = [];
      for (const pendingTarget of failed) {
        const ok = await sendPrivateGroupInvite(currentSock, jid, pendingTarget, latest).catch((error) => {
          logger.warn(`!agregar no pudo enviar invitación privada a ${pendingTarget}: ${error?.message || error}`);
          return false;
        });
        if (ok) invited.push(pendingTarget); else reallyFailed.push(pendingTarget);
      }

      if (!succeeded.length && !invited.length) {
        throw new Error('WhatsApp rechazó la solicitud de añadir para todos los números indicados.');
      }

      const mentionOf = (id) => `@${String(id).split('@')[0]}`;
      if (succeeded.length === 1 && !invited.length && !reallyFailed.length) {
        return { text: `Se añadió a ${mentionOf(succeeded[0])} al grupo.`, mentions: succeeded };
      }
      const parts = [];
      if (succeeded.length) parts.push(`Añadidos al grupo: ${succeeded.map(mentionOf).join(' ')}`);
      if (invited.length) parts.push(`Su privacidad bloqueó el alta directa; se les envió un enlace de invitación por privado: ${invited.map(mentionOf).join(' ')}`);
      if (reallyFailed.length) parts.push(`WhatsApp rechazó la solicitud: ${reallyFailed.map(mentionOf).join(' ')}`);
      return { text: parts.join('\n'), mentions: [...succeeded, ...invited, ...reallyFailed] };
    }, metadata);
  }
}

function isGroupAdmin(metadata, message) {
  const key = message?.key || {};
  const senderIds = [key.participant, key.participantAlt, key.participantPn, key.participantLid]
    .filter(Boolean).map(normalizeJid);
  if (!senderIds.length) return false;
  return (metadata?.participants || []).some((participant) => {
    if (!participant?.admin) return false;
    const participantIds = [participant.id, participant.jid, participant.phoneNumber, participant.lid]
      .filter(Boolean).map(normalizeJid);
    return participantIds.some((id) => senderIds.includes(id));
  });
}

function groupActionActor(message) {
  const key = message?.key || {};
  return cleanJid(key.participant || key.participantAlt || key.participantPn || key.participantLid || '');
}

// Ejecuta al momento; ownerGroupCommand ya comprobó los permisos.
// Alta directa bloqueada por privacidad: se envía al privado un enlace de
// invitación de texto (en vez de la tarjeta nativa, que algunos clientes no
// muestran bien). El grupo se entera por el mensaje de confirmación aparte.
async function sendPrivateGroupInvite(sock, groupJid, targetJid, metadata) {
  if (typeof sock.groupInviteCode !== 'function' || typeof sock.sendMessage !== 'function') return false;
  const code = await sock.groupInviteCode(groupJid);
  if (!code) return false;
  const subject = metadata?.subject || 'un grupo de WhatsApp';
  await sock.sendMessage(targetJid, {
    text: `Te invitaron a unirte al grupo "${subject}". Entra con este enlace (vence en 3 días):\nhttps://chat.whatsapp.com/${code}`,
  });
  return true;
}

async function runOwnerGroupAction(message, sock, reply, cmd, target, execute, metadata) {
  const targets = Array.isArray(target) ? target : (target ? [target] : []);
  let result;
  try {
    result = await execute(sock, { target: targets[0], targets }, metadata);
  } catch (error) {
    logger.warn(`${cmd} falló en ${message.key.remoteJid}: ${error?.message || error}`);
    return reply('No se pudo completar la operación. Revisa los permisos del grupo.');
  }
  if (!result || typeof result === 'string') return reply(result);
  return sock.sendMessage(message.key.remoteJid, { ...result, text: `*[bot]* ${result.text}` }, { quoted: message });
}


function isBotParticipant(participant, sock) {
  const botIds = [sock?.user?.id, sock?.user?.lid, sock?.user?.jid].filter(Boolean).map(normalizeJid);
  return [participant?.id, participant?.jid, participant?.lid, participant?.phoneNumber]
    .filter(Boolean).map(normalizeJid).some((id) => botIds.includes(id));
}

async function game(message, sock, reply, body, cmd) {
  const jid = message.key.remoteJid;
  if ((cmd === '!verdad' || cmd === '!reto') && !jid?.endsWith('@g.us')) {
    return reply(`${cmd} solo funciona dentro de un grupo.`);
  }
  const g = await groupMetadata(sock, jid);
  const members = g?.participants || [{ id: message.key.participant || jid }];
  if (cmd === '!verdad') return reply(`*Verdad:* ${pick(truths)}`);
  if (cmd === '!reto') return reply(`*Reto:* ${pick(dares)}`);
  if (cmd === '!personalidad') return reply(`Tu personalidad es: *${pick(personalities)}*`);
  if (cmd === '!parejas' || cmd === '!ship') {
    const people = members.filter((member) => !isBotParticipant(member, sock));
    if (people.length < 2) return reply('Necesito al menos dos personas en el grupo.');
    const a = pick(people);
    const b = pick(people.filter((member) => member.id !== a.id));
    const relation = pick(['amigos', 'novios']);
    return sock.sendMessage(jid, {
      text: `Pareja del día: ${mention(a.id)} + ${mention(b.id)}\nSon ${relation} con ${Math.floor(Math.random() * 101)}% de compatibilidad.`,
      mentions: [a.id, b.id],
    }, { quoted: message });
  }
  if (cmd === '!kiss' || cmd === '!slap') {
    const actor = message.key.participant || jid;
    const choices = members.filter((member) => member.id !== actor && !isBotParticipant(member, sock));
    const target = pick(choices.length ? choices : members);
    return sock.sendMessage(jid, {
      text: `${mention(actor)} ${cmd === '!kiss' ? 'le da un beso a' : 'le da una palmada amistosa a'} ${mention(target.id)}.`,
      mentions: [actor, target.id],
    }, { quoted: message });
  }
  if (cmd === '!topkiss' || cmd === '!topslap') {
    const top = members.slice(0, 10);
    const list = top.map((p, i) => `${i + 1}. ${mention(p.id)}`).join('\n');
    return sock.sendMessage(jid, {
      text: `${cmd === '!topkiss' ? 'Top besos' : 'Top palmadas'}:\n${list}`,
      mentions: top.map((p) => p.id),
    }, { quoted: message });
  }
  const user = message.key.participant || jid;
  const profile = profileFor(user);
  if (cmd === '!aventura') {
    profile.xp += 10;
    profile.coins += 5;
    save();
    return sock.sendMessage(jid, { text: `Aventura completada. +10 XP y +5 monedas para ${mention(user)}.`, mentions: [user] }, { quoted: message });
  }
  if (cmd === '!trabajar') {
    profile.coins += 10;
    profile.workCount += 1;
    let reward = '';
    if (profile.workCount % 5 === 0) {
      const item = pick(['🍎', '💎', '🪙', '🧪', '🎁', '🌟']);
      profile.inventory.push(item);
      reward = ` También recibiste ${item}.`;
    }
    save();
    return sock.sendMessage(jid, { text: `Trabajo completado. +10 monedas para ${mention(user)}.${reward}`, mentions: [user] }, { quoted: message });
  }
  if (cmd === '!inventario') {
    return sock.sendMessage(jid, {
      text: `Inventario de ${mention(user)}: ${profile.inventory.length} items recolectados\n${profile.inventory.join(' ') || 'vacío'}`,
      mentions: [user],
    }, { quoted: message });
  }
}
async function handler(message, sock, reply, isGroup, body) {
  const cmd = body.trim().split(/\s+/, 1)[0].toLowerCase();
  if (cmd === '!comandos') {
    const jid = message.key.remoteJid;
    const user = message.key.participant || jid;
    const state = chatState(jid);
    if (!state.commandsMenuUses || typeof state.commandsMenuUses !== 'object') state.commandsMenuUses = {};
    const now = Date.now();
    pruneExpiredTimestampRecord(state.commandsMenuUses, now, COMMAND_MENU_COOLDOWN_MS);
    const last = Number(state.commandsMenuUses[user]) || 0;
    const remaining = COMMAND_MENU_COOLDOWN_MS - (now - last);
    if (remaining > 0 && !hasPriority()) {
      const minutes = Math.ceil(remaining / 60000);
      return reply(`Ya usaste ${cmd}. Podrás volver a usarlo en aproximadamente ${minutes} minuto${minutes === 1 ? '' : 's'}.`);
    }
    state.commandsMenuUses[user] = now;
    save();
    return reply(publicCommandsMenu());
  }
  if (cmd === '!menu' || cmd === '!menú' || cmd === '!ayuda' || cmd === '!help') return reply(menu(ownerDisplayName(sock)));
  if (cmd === '!options') return reply(menuEnglish(ownerDisplayName(sock)));
  if (menus[cmd]) return reply(menus[cmd]);
  if (['!eliminar', '!fotogp', '!agregar'].includes(cmd)) return ownerGroupCommand(message, sock, reply, body, cmd, isGroup);
  if (cmd === '!ping') return reply('Pong. Bot activo.');
  if (cmd === '!speedtest') return reply(`Bot activo. Memoria usada: ${(process.memoryUsage().rss / 1048576).toFixed(1)} MB.`);
  if (cmd === '!creador') return reply('╭──❦ *BOT* ❦\n│ ✦ Creado para stickers, descargas, juegos y automatizaciones.\n│ ✦ Prefijo oficial: !\n╰───────────❦');
  if (cmd === '!info') return reply(`Bot\nNode ${process.version}\nSistema: ${os.platform()} ${os.arch()}\nPrefijo general: ! (stickers: !s y !s+a)`);
  if (cmd === '!quiz') {
    if (!isGroup) return reply('!quiz solo funciona dentro de un grupo.');
    const groupJid = message.key.remoteJid;
    const userJid = cleanJid(message.key.participant || groupJid);
    const answer = text(body, '!quiz');
    const result = answer
      ? groupQuiz.answer(groupJid, userJid, answer)
      : groupQuiz.start(groupJid, sock);
    return reply(result.message);
  }
  if (cmd === '!acertijo') {
    if (!isGroup) return reply('!acertijo solo funciona dentro de un grupo.');
    const groupJid = message.key.remoteJid;
    const userJid = cleanJid(message.key.participant || '');
    const answer = text(body, '!acertijo');
    const result = !answer || answer.toLowerCase() === 'iniciar'
      ? groupRiddle.start(groupJid, sock)
      : answer.toLowerCase() === 'pista'
        ? groupRiddle.hint(groupJid, userJid)
        : await groupRiddle.answer(groupJid, userJid, answer);
    return reply(result.message);
  }
  if (cmd === '!bingo') {
    if (!isGroup) return reply('!bingo solo funciona dentro de un grupo.');
    const groupJid = message.key.remoteJid;
    const userJid = cleanJid(message.key.participant || '');
    const ticketText = text(body, '!bingo');
    if (!ticketText) return reply(groupBingo.start(groupJid, sock).message);
    const numbers = ticketText.split(/[\s,|]+/).filter(Boolean).map(Number);
    return reply(groupBingo.join(groupJid, userJid, numbers).message);
  }
  if (cmd === '!car') return carGame(message, sock, reply, body, isGroup);
  if (!isGroup && GROUP_ONLY_COMMANDS.has(cmd)) return reply(`${cmd} solo funciona dentro de un grupo.`);
  if (['!grupo', '!admins', '!ajustesgrupo', '!tagall', '!reglas', '!bienvenida', '!despedida', '!antilink', '!cmgrup'].includes(cmd)) return groupCommand(message, sock, reply, body, cmd);
  if (cmd === '!perfil') return profileCommand(message, sock, reply, body, cmd);
  if (['!verdad', '!reto', '!personalidad', '!parejas', '!ship', '!kiss', '!slap', '!topkiss', '!topslap', '!aventura', '!trabajar', '!inventario'].includes(cmd)) return game(message, sock, reply, body, cmd);
  if (cmd === '!dcg') {
    let request;
    try { request = parseDcgCommand(body); }
    catch (error) { return reply(error.message); }
    const releaseDownloadSlot = hasPriority() ? () => {} : await videoDownloadSemaphore.acquire();
    let result;
    try {
      result = await downloadDcg(request.url, request.durationSeconds);
      await sendDcgStream(sock, message.key.remoteJid, result, message);
      await sendReaction(sock, message, '✅');
    } catch (err) {
      await sendReaction(sock, message, '❌');
      return reply(err.message || 'No se pudo descargar el enlace.');
    } finally {
      await removeDownloaded(result);
      releaseDownloadSlot();
    }
    return;
  }
  if (cmd === '!ytmp3') {
    const url = findLink(body);
    if (!url) return reply('Uso: !ytmp3 <link>');
    if (activeAudioDownload && !hasPriority()) return reply('Ya hay una descarga de audio en curso. Espera a que termine.');
    activeAudioDownload++;
    let result;
    try {
      result = await downloadForCommand(url, '!ytmp3');
      await sendDownloaded(sock, message.key.remoteJid, result, message);
      await sendReaction(sock, message, '✅');
    } catch (err) {
      await sendReaction(sock, message, '❌');
      return reply(err.message || 'No se pudo descargar el audio.');
    } finally {
      await removeDownloaded(result);
      activeAudioDownload--;
    }
    return;
  }
  if (cmd === '!tomp3') return convertReplyToMp3(message, sock, reply);
}
async function onGroupParticipantsUpdate(update, sock) {
  const jid = update?.id;
  if (!jid) return;
  const state = data.chat[jid] || {};
  const newWelcome = getSetting('newWelcomeGroups')?.[jid] === true;
  const profileWelcome = state.bienvenida === true || newWelcome;
  const welcomeEnabled = profileWelcome && getSetting('groups') !== false;
  const goodbyeEnabled = state.despedida === true && isChatAllowed(true, jid);
  const action = update.action;
  if (action === 'add') {
    for (const participant of update.participants || []) {
      const participantId = primaryParticipantJid(participant);
      const suppressed = participantJids(participant)
        .some((id) => consumeSuppressedGroupAction(jid, id, 'add'));
      if (suppressed || !welcomeEnabled || !participantId) continue;
      try { await sendWelcome(sock, jid, participant); }
      catch (error) { logger.warn(`No se pudo enviar bienvenida en ${jid}: ${error?.message || error}`); }
    }
    return;
  }
  if (action === 'remove' || action === 'leave') {
    const ids = (update.participants || []).filter((participant) => !participantJids(participant)
      .some((id) => consumeSuppressedGroupAction(jid, id, 'remove')))
      .map(primaryParticipantJid).filter(Boolean);
    if (!goodbyeEnabled || !ids.length) return;
    await sock.sendMessage(jid, { text: `${ids.map(mention).join(', ')} ha salido del grupo.`, mentions: ids });
  }
}
async function onMessage(message, sock) {
  const jid = message?.key?.remoteJid;
  if (!jid?.endsWith('@g.us')) return;
  recordMessage(message);
  const body = getMessageContent(message);
  const isCommand = /^[!#][^\s]+/.test(body);
  if (!message.key.fromMe && !isCommand && AFFECTION_REACTION_PATTERN.test(body)) {
    await sendReaction(sock, message, '😏');
  }
  const state = data.chat[jid];
  if (!state?.antilink || !message.message) return;
  if (message.key.fromMe || !LINK_PATTERN.test(body)) return;
  const metadata = await groupMetadata(sock, jid);
  if (isGroupAdmin(metadata, message)) return;
  // Se borra cada enlace; el enfriamiento solo evita repetir el aviso.
  if (shouldDeleteLinkedMessage(metadata, message, sock)) {
    try {
      await sock.sendMessage(jid, { delete: message.key });
      return;
    } catch (error) {
      logger.warn(`!antilink no pudo eliminar el mensaje en ${jid}: ${error?.message || error}`);
    }
  }
  const now = Date.now();
  pruneExpiredTimestampMap(lastLinkWarning, now, LINK_WARNING_COOLDOWN_MS);
  if (now - (lastLinkWarning.get(jid) || 0) < LINK_WARNING_COOLDOWN_MS) return;
  lastLinkWarning.set(jid, now);
  try { await sock.sendMessage(jid, { text: 'Aviso: los enlaces están restringidos en este grupo. Para eliminar mensajes, el bot debe ser administrador.' }, { quoted: message }); } catch {}
}

async function runDailyGreetingOnce(sock, now = new Date(), dependencies = {}) {
  if (now.getHours() < 8 || now.getHours() >= 12) return;
  let groups = {};
  try { groups = await sock.groupFetchAllParticipating(); }
  catch (error) { logger.warn(`Saludo diario: no se pudieron consultar los grupos: ${error.message}`); return; }
  const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  const getState = dependencies.getState || chatState;
  const readGreetingGroups = dependencies.getGreetingGroups || (() => getSetting('dailyGreetingGroups') || {});
  const isAllowed = dependencies.isAllowed || isChatAllowed;
  const persist = dependencies.save || save;
  for (const jid of Object.keys(groups || {})) {
    const state = getState(jid);
    const greetings = readGreetingGroups();
    if (greetings[jid] !== true || state.dailyGreetingSent === day || !isAllowed(true, jid)) continue;
    try {
      await sock.sendMessage(jid, { text: '*[bot]* Buenos días, hola a todos.' });
      state.dailyGreetingSent = day;
      persist();
    } catch (error) {
      logger.warn(`Saludo diario: no se pudo enviar un mensaje: ${error.message}`);
    }
  }
}

const runDailyGreeting = createSingleFlight(runDailyGreetingOnce);

function startDailyGreeting(sock) {
  stopDailyGreeting();
  const run = () => { void runDailyGreeting(sock).catch((error) => logger.warn(`Saludo diario: ${error.message}`)); };
  run();
  greetingTimer = setInterval(run, 30 * 1000);
  greetingTimer.unref?.();
}

function stopDailyGreeting() {
  if (greetingTimer) clearInterval(greetingTimer);
  greetingTimer = null;
}

module.exports = {
  command: '!menu',
  aliases: [
    '!ayuda', '!help', '!menú', '!options', '!comandos', '!ping', '!speedtest', '!creador', '!info', '!menugrupo', '!menuaudio', '!menurpg', '!menuowner', '!menufree',
    '!grupo', '!admins', '!ajustesgrupo', '!tagall', '!reglas', '!bienvenida', '!despedida', '!antilink', '!eliminar', '!fotogp', '!agregar', '!verdad', '!reto', '!personalidad', '!parejas', '!ship', '!kiss', '!slap', '!topkiss', '!topslap', '!perfil', '!aventura', '!trabajar', '!inventario',
    '!car', '!quiz', '!acertijo', '!bingo',  '!dcg', '!ytmp3', '!tomp3',
  ],
  handler,
  onGroupParticipantsUpdate,
  isGroupAdmin,
  onMessageReceiptUpdate: rememberMessageReceipts,
  onMessage,
  startDailyGreeting,
  stopDailyGreeting,
  runDailyGreeting,
  runDailyGreetingOnce,
  isGroupAdmin,
  publicCommandsMenu,
  updateGroupPicture,
  validateBotData,
  shouldDeleteLinkedMessage,
  groupSettingsSummary,
  pruneExpiredTimestampMap,
  pruneExpiredTimestampRecord,
};
