'use strict';

const fs = require('fs');
const path = require('path');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const logger = require('./utils/logger');
const { setPanelConnectionState } = require('./utils/panelStatus');
require('./utils/quietSignal').installQuietSignal();
const { getMessageContent, sendReaction } = require('./utils/common');
const { isReactionOnlyCommand, acknowledgeReactionOnlyCommand } = require('./utils/reactionOnlyCommands');
const { shouldReactWithCommandError, isManagedRemoteCommandAllowed } = require('./utils/commandPolicy');
const { createLoadingController } = require('./utils/loadingAnimation');
const { shouldRequestPairingCode, normalizePairingCode } = require('./utils/pairing');
const { checkRateLimit, rateLimitMessage, HEAVY_COMMANDS, STICKER_COMMANDS } = require('./utils/rateLimit');
const { isOwner, isOwnerMessage, addOwner, OWNERS } = require('./config/owner');
const { isChatAllowed, getSetting } = require('./config/settings');
const { findLink } = require('./utils/linkMedia');
const { installSoundStickerSupport, rememberSoundSticker } = require('./utils/soundSticker');
const { installSendLimiter } = require('./utils/sendLimiter');
const { installGroupCache, cachedGroupMetadata } = require('./utils/groupCache');
const { startTempCleaner } = require('./utils/tempCleaner');
const { normalizeJid } = require('./utils/jid');
const { parseAggregatedReceipt } = require('./utils/groupReceipts');
const { canProcessManagedMessage } = require('./utils/managedAccountPolicy');
const { scheduledOwnerVideoService } = require('./utils/scheduledOwnerVideo');
const {
  DEFAULT_SESSION_DAYS, MIN_SESSION_DAYS, MAX_SESSION_DAYS, validateSessionDays,
  isSessionExpired, readSessionLicense, setSessionDays, activateSessionLicense, clearSessionLicense,
} = require('./config/sessionLicense');
const { createDailyLicenseNotice } = require('./utils/dailyLicenseNotice');
const { normalizeTagallCommand } = require('./utils/tagallCommand');
const { normalizeCommandSpacing } = require('./utils/commandPrefix');
const { installFluentFfmpegQueue, runWithPriority } = require('./utils/ffmpegQueue');
const engagementPlugin = require('./plugins/engagement');
const { multiAccountManager } = require('./utils/multiAccountManager');
const { actionHistory } = require('./utils/actionHistory');
const { tiktokLiveService } = require('./utils/tiktokLive');
const { tiktokGroups } = require('./utils/tiktokGroups');
installFluentFfmpegQueue();
const dailyLicenseNotice = createDailyLicenseNotice({
  onError: (error) => logger.warn(`No se pudo enviar al dueño el aviso de vigencia: ${error?.message || error}`),
});

const commands = new Map();
const commandSources = new Map();
for (const name of ['stickers', 'toimg', 'tomp4', 'namesticker', 'recortar', 'owner', 'extra', 'tiktokDelivery', 'engagement', 'multiAccount', 'channels', 'tiktokLive']) {
  const plugin = require(`./plugins/${name}`);
  for (const c of [plugin.command, ...(plugin.aliases || [])]) {
    if (!/^[#!][^\s]+$/.test(c)) throw new Error(`Comando inválido en ${name}: ${c}`);
    if (commands.has(c)) throw new Error(`Alias duplicado ${c}: ${commandSources.get(c)} y ${name}`);
    commands.set(c, plugin);
    commandSources.set(c, name);
  }
}
const extraPlugin = require('./plugins/extra');

const MANAGED_ACCOUNT_ID = String(process.env.BOT_MANAGED_ACCOUNT_ID || '').toLowerCase();
if (MANAGED_ACCOUNT_ID && !/^[a-f0-9]{8}$/.test(MANAGED_ACCOUNT_ID)) throw new Error('Identificador de cuenta secundaria inválido.');
const IS_MANAGED_ACCOUNT = Boolean(MANAGED_ACCOUNT_ID);
const MANAGED_ACCOUNT_DIR = IS_MANAGED_ACCOUNT ? path.join(__dirname, 'data', 'multi-accounts', MANAGED_ACCOUNT_ID) : null;
const AUTH_DIR = IS_MANAGED_ACCOUNT ? path.join(MANAGED_ACCOUNT_DIR, 'auth') : path.join(__dirname, 'baileys_auth_info');
const QR_FILE = IS_MANAGED_ACCOUNT ? path.join(MANAGED_ACCOUNT_DIR, 'qr.txt') : path.join(__dirname, 'qr.txt');
const SESSION_EXPIRED_FILE = path.join(__dirname, 'config', 'session-expired');
let pairingNumber = (process.env.BOT_PAIRING_NUMBER || process.env.PAIRING_NUMBER || '').replace(/\D/g, '');
let pairingAsked = !!pairingNumber;
let sessionReset = false;
let sessionExpired = false;
let sessionExpiryInProgress = false;
let sessionExpiryTimer = null;

function isLinked(creds) {
  return !!(creds.registered || creds.account);
}

function confirmWithEnter(rl) {
  return new Promise((resolve) => {
    const done = (ok) => {
      rl.off('line', onLine);
      rl.off('SIGINT', onCancel);
      resolve(ok);
    };
    const onLine = () => done(true);
    const onCancel = () => {
      rl.setPrompt('');
      rl.write(null, { ctrl: true, name: 'u' });
      done(false);
    };
    rl.on('line', onLine);
    rl.on('SIGINT', onCancel);
    rl.setPrompt('Presiona Enter para confirmar o Ctrl + C para escribirlo otra vez. ');
    rl.prompt();
  });
}

function askPairingNumber() {
  if (!process.stdin.isTTY) return Promise.resolve('');
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const question = (q) => new Promise((resolve) => rl.question(q, (a) => resolve(String(a || '').trim())));
  const askMode = async () => {
    console.log('\n¿Cómo quieres vincular el bot?');
    console.log('1. Con código');
    console.log('2. Con QR');
    const mode = await question('Escribe 1 o 2: ');
    if (mode === '1' || mode === '2') return mode;
    console.log('Opción no válida.');
    return askMode();
  };
  const askNumber = async () => {
    console.log('\nEscribe el número de WhatsApp del bot todo junto, sin espacios y con el código de país.');
    console.log('Ejemplo: 50212345678 o +50212345678.');
    const num = (await question('Número: ')).replace(/\D/g, '');
    if (num.length >= 8 && num.length <= 15) return confirmNumber(num);
    console.log('Número no válido. Escríbelo todo junto con el código de país, por ejemplo 50212345678 o +50212345678.');
    return askNumber();
  };
  const confirmNumber = async (num) => {
    console.log(`\n¿Estás seguro de que +${num} es el número que vas a vincular?`);
    console.log('Si te equivocaste, el código no va a funcionar y vas a tener que cerrar el bot y empezar otra vez.');
    return (await confirmWithEnter(rl)) ? num : askNumber();
  };
  return askMode()
    .then((mode) => (mode === '1' ? askNumber() : ''))
    .finally(() => rl.close());
}

function askOwnerNumber() {
  if (!process.stdin.isTTY || OWNERS.length) return Promise.resolve();
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('\nEscribe tu número personal todo junto, sin espacios y con el código de país.');
  console.log('Ejemplo: 50212345678 o +50212345678.');
  const ask = () => new Promise((resolve) => {
    rl.question('Número del dueño: ', (answer) => {
      const num = String(answer || '').replace(/\D/g, '');
      if (!num) return resolve(ask());
      if (num.length < 8 || num.length > 15) {
        console.log('Número no válido. Escríbelo todo junto con el código de país, por ejemplo 50212345678 o +50212345678.');
        return resolve(ask());
      }
      resolve(confirm(num));
    });
  });
  const confirm = async (num) => {
    console.log(`\n¿Estás seguro de que +${num} es tu número de WhatsApp?`);
    console.log('Si no es tu número, el bot no te va a reconocer como dueño y vas a tener que esperar entre comandos como los demás.');
    console.log('Además, la persona que tenga ese número podrá usar el bot sin límites.');
    if (!(await confirmWithEnter(rl))) return ask();
    try {
      addOwner(num);
      console.log(`Dueño guardado: ${num}`);
    } catch (e) {
      console.log(`No se pudo guardar el dueño: ${e.message}`);
    }
  };
  return ask().finally(() => rl.close());
}

let sock = null;
let connectionInProgress = false;
let reconnectTimer = null;
let reconnectAttempts = 0;
let pairingRequested = false;
let managedLogoutRequested = false;
let managedPurgeRequested = false;
let refreshManagedPairingCode = null;

function sendManagedEvent(event) {
  if (!IS_MANAGED_ACCOUNT || typeof process.send !== 'function') return;
  try { process.send({ ...event, accountId: MANAGED_ACCOUNT_ID }); }
  catch (error) { logger.warn(`No se pudo enviar un evento al supervisor de cuentas: ${error?.message || error}`); }
}

function stopManagedWorker(code) {
  process.exitCode = code;
  if (!IS_MANAGED_ACCOUNT) return;
  try { process.disconnect(); }
  catch { process.exit(code); }
}

async function logoutManagedAccount() {
  if (!IS_MANAGED_ACCOUNT) return;
  if (!sock?.user || typeof sock.logout !== 'function') {
    managedLogoutRequested = true;
    return;
  }
  try {
    await sock.logout('Desconexión solicitada por el dueño del bot');
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    try { fs.unlinkSync(QR_FILE); } catch {}
    sendManagedEvent({ type: 'unlinked' });
    setTimeout(() => process.exit(0), 200).unref?.();
  } catch (error) {
    managedLogoutRequested = false;
    logger.warn(`WhatsApp no confirmó el cierre de la cuenta secundaria: ${error?.message || error}`);
    sendManagedEvent({ type: 'logout-failed' });
  }
}

if (IS_MANAGED_ACCOUNT && typeof process.send === 'function') {
  process.on('message', (message) => {
    if (message?.type === 'refresh-pairing-code' && message.accountId === MANAGED_ACCOUNT_ID) {
      const requestId = String(message.requestId || '');
      if (!refreshManagedPairingCode) {
        sendManagedEvent({ type: 'pairing-refresh-result', requestId, ok: false });
        return;
      }
      void refreshManagedPairingCode().then((ok) => {
        sendManagedEvent({ type: 'pairing-refresh-result', requestId, ok: ok === true });
      }).catch((error) => {
        logger.warn(`No se pudo renovar el código de vinculación: ${error?.message || error}`);
        sendManagedEvent({ type: 'pairing-refresh-result', requestId, ok: false });
      });
      return;
    }
    if (message?.type === 'run-command') {
      void handleManagedCommand(message).catch((error) => logger.warn(`No se pudo ejecutar el comando remoto: ${error?.message || error}`));
      return;
    }
    if (message?.type === 'logout' && message.accountId === MANAGED_ACCOUNT_ID) {
      managedLogoutRequested = true;
      managedPurgeRequested = message.purge === true;
      void logoutManagedAccount();
    }
  });
  process.on('disconnect', () => process.exit(Number.isInteger(process.exitCode) ? process.exitCode : 1));
}

function askSessionDuration() {
  const saved = readSessionLicense();
  if (saved) return Promise.resolve(saved.days);
  if (!process.stdin.isTTY) {
    let days;
    try { days = validateSessionDays(process.env.BOT_SESSION_DAYS || DEFAULT_SESSION_DAYS); }
    catch { days = DEFAULT_SESSION_DAYS; }
    setSessionDays(days);
    console.log(`No hay terminal interactiva; se configuró una duración de ${days} días. Puedes definir BOT_SESSION_DAYS para cambiarla.`);
    return Promise.resolve(days);
  }
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = () => new Promise((resolve) => {
    rl.question(`¿Por cuántos días podrá usar el bot esta cuenta? (${MIN_SESSION_DAYS}–${MAX_SESSION_DAYS}): `, (answer) => {
      try {
        const days = validateSessionDays(answer);
        setSessionDays(days);
        resolve(days);
      } catch (error) {
        console.log(`${error.message} Inténtalo otra vez.`);
        resolve(ask());
      }
    });
  });
  return ask().finally(() => rl.close());
}

const sentIds = new Set();
// WhatsApp pide de nuevo un mensaje cuando no pudo descifrarlo ("Esperando mensaje").
const sentMessages = new Map();
function rememberContent(sent) {
  if (!sent?.key?.id || !sent.message) return;
  sentMessages.set(sent.key.id, sent.message);
  if (sentMessages.size > 200) sentMessages.delete(sentMessages.keys().next().value);
}
function rememberSent(id) {
  if (!id) return;
  sentIds.add(id);
  if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value);
}

function trackSentMessages(s) {
  const sendMessage = s.sendMessage.bind(s);
  s.sendMessage = async (jid, content, options) => {
    const sent = await sendMessage(jid, content, options);
    rememberSent(sent?.key?.id);
    rememberContent(sent);
    return sent;
  };
  const relayMessage = s.relayMessage.bind(s);
  s.relayMessage = async (jid, msg, options) => {
    rememberSent(options?.messageId);
    rememberContent({ key: { id: options?.messageId }, message: msg });
    const id = await relayMessage(jid, msg, options);
    rememberSent(id);
    return id;
  };
}

function isSessionIdentity(message) {
  if (message?.key?.fromMe) return true;
  const own = [sock?.user?.id, sock?.user?.lid, sock?.user?.jid].filter(Boolean)
    .map(normalizeJid);
  const candidates = [message?.key?.participant, message?.key?.participantAlt, message?.key?.remoteJid]
    .filter(Boolean)
    .map(normalizeJid);
  return candidates.some((candidate) => own.includes(candidate));
}

const STICKER_CREATE_COMMANDS = new Set(['!s', '!s+a', '!s-name']);
const DOWNLOAD_COMMANDS = new Set(['!dcg', '!ytmp3']);
// Comandos de grupo que un administrador del grupo puede usar igual que el dueño.
const ADMIN_BYPASS_COMMANDS = new Set(['!eliminar', '!sacar', '!agregar', '!cmgrup']);

async function isSenderGroupAdmin(message) {
  try {
    return extraPlugin.isGroupAdmin(await sock.groupMetadata(message.key.remoteJid), message);
  } catch (error) {
    logger.warn(`No se pudo comprobar si es administrador: ${error?.message || error}`);
    return false;
  }
}

async function handleMessage(message, options = {}) {
  if (!message?.message) return;
  if (sessionExpired || (IS_MANAGED_ACCOUNT && (managedLogoutRequested || managedPurgeRequested))) return;
  const fromMe = !!message.key.fromMe;
  if (fromMe && sentIds.has(message.key.id)) return;
  const chatId = message.key.remoteJid;
  if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@newsletter')) return;
  const autoIsGroup = chatId.endsWith('@g.us');
  const incomingSenderId = (message.key.participant || chatId).replace(/:\d+@/, '@');
  if (!canProcessManagedMessage({
    isManagedAccount: IS_MANAGED_ACCOUNT,
    isGroup: autoIsGroup,
    key: message.key,
    senderId: incomingSenderId,
    authDir: AUTH_DIR,
  })) return;
  if (isChatAllowed(autoIsGroup, chatId)) await extraPlugin.onMessage?.(message, sock);

  const rawBody = getMessageContent(message);
  if (!rawBody) return;
  const body = normalizeCommandSpacing(rawBody);
  const tagallBody = normalizeTagallCommand(body);
  const commandBody = tagallBody || body;
  const cmd = tagallBody ? '!tagall' : body.split(/\s+/, 1)[0].toLowerCase();
  const senderId = incomingSenderId;
  // En una cuenta gestionada (secundaria), el dueño real también se reconoce
  // directamente (no solo vía el relevo !cuenta <n> <comando>): isOwnerMessage
  // usa la misma lista global de OWNERS. Los comandos de administración
  // multi-cuenta (!cuenta, !cuentas, !bh) ya se bloquean a sí mismos en sus
  // propios handlers cuando no son la cuenta principal (manager.isController),
  // así que aquí no hace falta una excepción adicional.
  const owner = options.trustedOwner === true
    || isSessionIdentity(message)
    || isOwnerMessage(message.key, senderId, AUTH_DIR);
  const plugin = commands.get(cmd);
  const isCommand = /^[!#][^\s]+/.test(body.trim());
  const botActive = isChatAllowed(autoIsGroup, chatId);
  // Los administradores del grupo usan !eliminar, !sacar y !agregar sin límites, igual que el dueño.
  const adminDelete = !owner && ADMIN_BYPASS_COMMANDS.has(cmd) && autoIsGroup && botActive
    && await isSenderGroupAdmin(message);
  const unlimited = owner || adminDelete;
  // Comandos de TikTok LIVE: además del dueño, miembros o administradores según
  // el grupo. No les quita los límites antispam.
  const liveAccess = !unlimited && plugin?.liveAccess === true && botActive
    && await tiktokGroups.canUse({ command: cmd, chatJid: chatId, isGroup: autoIsGroup, isAdmin: () => isSenderGroupAdmin(message) });
  if (shouldReactWithCommandError(cmd, plugin, unlimited || liveAccess, { isCommand, botActive })) {
    await sendReaction(sock, message, '❌');
    return;
  }
  if (!plugin) {
    return;
  }

  const isGroup = chatId.endsWith('@g.us');
  const reactionOnly = isReactionOnlyCommand(cmd);
  const asOwner = (fn) => (unlimited ? runWithPriority(fn) : fn());
  if (reactionOnly) await asOwner(() => acknowledgeReactionOnlyCommand(sock, message, cmd));
  let loading = null;
  const reply = async (txt) => {
    if (loading) return loading.reply(txt);
    try {
      return await sock.sendMessage(chatId, { text: `*[bot]* ${txt}` }, { quoted: message });
    } catch (err) {
      logger.error(`Error en reply: ${err.message}`);
    }
  };
  if (!owner && !isChatAllowed(isGroup, chatId)) {
    return reply(isGroup
      ? getSetting('groups') === false
        ? 'El uso del bot en grupos está pausado globalmente. El dueño puede reactivarlo con !grupos on o !activar.'
        : 'Este grupo no está autorizado. Pide al dueño que use !permitir aquí; puede consultar los grupos con !listagrupos.'
      : 'Los comandos por privado están desactivados por el dueño del bot.');
  }
  if (!owner && getSetting('stickersEnabled') === false && STICKER_CREATE_COMMANDS.has(cmd)) {
    return reply('Los stickers están desactivados por el dueño del bot.');
  }
  if (!owner && getSetting('downloadsEnabled') === false
    && (DOWNLOAD_COMMANDS.has(cmd) || (STICKER_COMMANDS.has(cmd) && findLink(body)))) {
    return reply('Las descargas están desactivadas por el dueño del bot.');
  }
  const limit = getSetting('rateLimit') === false ? { limited: false } : checkRateLimit(senderId, {
    chatId,
    isGroup,
    heavy: HEAVY_COMMANDS.has(cmd) || (STICKER_COMMANDS.has(cmd) && !!findLink(body)),
    sticker: STICKER_COMMANDS.has(cmd),
    exempt: unlimited,
  });
  if (limit.limited) {
    if (limit.notify) await reply(rateLimitMessage(limit));
    return;
  }

  try {
    const run = () => plugin.handler(message, sock, reply, isGroup, commandBody);
    if (!reactionOnly && cmd !== '!bh') loading = asOwner(() => createLoadingController(message, sock));
    try {
      await asOwner(run);
      if (cmd !== '!bh') {
        try { actionHistory.record({ command: cmd, sender: senderId, chat: chatId, account: MANAGED_ACCOUNT_ID || 'principal', status: 'completed' }); }
        catch (error) { logger.warn(`No se pudo guardar el historial del comando ${cmd}: ${error?.message || error}`); }
      }
      if (loading) await asOwner(() => loading.finish(true));
    } catch (e) {
      if (cmd !== '!bh') {
        try { actionHistory.record({ command: cmd, sender: senderId, chat: chatId, account: MANAGED_ACCOUNT_ID || 'principal', status: 'failed' }); }
        catch (error) { logger.warn(`No se pudo guardar el historial del comando ${cmd}: ${error?.message || error}`); }
      }
      if (loading) await asOwner(() => loading.finish(false));
      throw e;
    }
  } catch (e) {
    logger.error(`Error ejecutando ${cmd}: ${e?.stack || e}`);
  }
}

async function handleMessagesUpsert({ messages, type }) {
  for (const message of messages || []) rememberSoundSticker(message);
  if (type === 'append' || type === 'prepend') return;
  for (const message of messages || []) {
    try {
      await handleMessage(message);
    } catch (e) {
      logger.error(`Error procesando mensaje: ${e.message}`);
    }
  }
}

const REMOTE_BLOCKED_COMMANDS = new Set([
  '!cuentas', '!cuenta', '!bh', '!cn', '!cns', '!registrarcanal', '!activarcanal',
  '!desactivarcanal', '!menu', '!menú', '!ayuda', '!help', '!options',
  '!menugrupo', '!menuaudio', '!menurpg', '!menuowner', '!menufree',
]);

async function handleManagedCommand(message) {
  if (!IS_MANAGED_ACCOUNT || message?.accountId !== MANAGED_ACCOUNT_ID) return;
  const requesterJid = String(message.requesterJid || '');
  const privateJid = /^(?:\d{8,15}@s\.whatsapp\.net|[\w.-]{6,80}@lid)$/.test(requesterJid);
  if (!privateJid || !isOwnerMessage({ remoteJid: requesterJid }, requesterJid, AUTH_DIR)) return;
  const commandBody = String(message.command || '').trim();
  if (commandBody.length > 1000 || !/^![^\s]+(?:\s+[^\r\n]+)?$/.test(commandBody)) return;
  const command = commandBody.split(/\s+/, 1)[0].toLowerCase();
  const plugin = commands.get(command);
  const sendError = async (text) => {
    if (sock?.sendMessage) await sock.sendMessage(requesterJid, { text: `*[bot]* ${text}` });
  };
  if (!plugin) return sendError(`No reconozco el comando ${command}.`);
  if (REMOTE_BLOCKED_COMMANDS.has(command)) {
    return sendError('Este comando se debe usar directamente en la cuenta principal y no se puede ejecutar en una secundaria.');
  }
  if (!isManagedRemoteCommandAllowed(commandBody, plugin)) {
    if (plugin.ownerOnly === true) {
      return sendError('Desde el control remoto solo se permiten consultas del dueño sin argumentos: !grupos, !listagrupos, !privado, !limite, !stickers o !descargas.');
    }
    return sendError('Desde el control remoto solo se permiten comandos públicos y consultas autorizadas del dueño.');
  }
  const synthetic = {
    key: { remoteJid: requesterJid, id: `remote-${String(message.requestId || '').slice(0, 20)}`, fromMe: false },
    message: { conversation: commandBody },
  };
  await handleMessage(synthetic, { trustedOwner: true });
}

function scheduleSessionExpiry(currentSock) {
  if (sessionExpiryTimer) clearTimeout(sessionExpiryTimer);
  const license = readSessionLicense();
  if (!license?.expiresAt) return;
  const remaining = Number(license.expiresAt) - Date.now();
  if (remaining <= 0) {
    void expireSession(currentSock);
    return;
  }
  sessionExpiryTimer = setTimeout(
    () => scheduleSessionExpiry(currentSock),
    Math.min(remaining, 0x7fffffff),
  );
  sessionExpiryTimer.unref?.();
}

async function expireSession(currentSock) {
  if (sessionExpiryInProgress) return;
  sessionExpiryInProgress = true;
  sessionExpired = true;
  if (!IS_MANAGED_ACCOUNT) setPanelConnectionState('offline');
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (sessionExpiryTimer) { clearTimeout(sessionExpiryTimer); sessionExpiryTimer = null; }
  logger.warn('Venció el tiempo de uso configurado; se cerrará la sesión de WhatsApp y no se reconectará automáticamente.');

  let loggedOut = false;
  if (typeof currentSock?.logout === 'function') {
    let timeout;
    try {
      await Promise.race([
        Promise.resolve().then(() => currentSock.logout('Tiempo de uso configurado finalizado')).then(() => { loggedOut = true; }),
        new Promise((resolve) => { timeout = setTimeout(resolve, 10000); }),
      ]);
    } catch (error) {
      logger.warn(`No se pudo cerrar la sesión de WhatsApp de forma remota: ${error?.message || error}`);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
  if (!loggedOut) {
    try { await currentSock?.end?.(new Error('Tiempo de uso configurado finalizado')); } catch {}
    logger.warn('Se cerró la conexión local; si el dispositivo sigue apareciendo en WhatsApp, elimínalo desde Dispositivos vinculados.');
  }
  try { fs.rmSync(AUTH_DIR, { recursive: true, force: true }); } catch (error) {
    logger.error(`No se pudieron borrar las credenciales vencidas: ${error.message}`);
  }
  if (!IS_MANAGED_ACCOUNT) {
    try { fs.writeFileSync(SESSION_EXPIRED_FILE, new Date().toISOString(), { mode: 0o600 }); } catch (error) {
      logger.error(`No se pudo marcar la sesión vencida: ${error.message}`);
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  process.exit(42);
}

function scheduleReconnect() {
  if (sessionExpired) return;
  let license;
  try { license = readSessionLicense(); }
  catch (error) {
    logger.error(`No se reintentará la conexión porque la licencia de sesión requiere reparación manual: ${error.message}`);
    return;
  }
  if (isSessionExpired(license)) {
    void expireSession(sock);
    return;
  }
  if (reconnectTimer) return;
  const delay = Math.min(5000 * (2 ** reconnectAttempts), 5 * 60 * 1000);
  reconnectAttempts++;
  logger.info(`Nuevo intento de conexión en ${Math.round(delay / 1000)} segundos.`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (sessionExpired) return;
    let currentLicense;
    try { currentLicense = readSessionLicense(); }
    catch (error) {
      logger.error(`Se pausó la reconexión: la licencia de sesión requiere reparación manual: ${error.message}`);
      return;
    }
    if (isSessionExpired(currentLicense)) {
      void expireSession(sock);
      return;
    }
    connectToWhatsApp();
  }, delay);
}

async function connectToWhatsApp() {
  if (sessionExpired || connectionInProgress) return;
  connectionInProgress = true;
  if (!IS_MANAGED_ACCOUNT) setPanelConnectionState('connecting');

  try {
    const baileys = await import('@whiskeysockets/baileys');
    const {
      default: makeWASocket,
      useMultiFileAuthState,
      DisconnectReason,
      fetchLatestBaileysVersion,
      makeCacheableSignalKeyStore,
      Browsers,
      proto,
    } = baileys;
    installSoundStickerSupport(proto, logger);

    const baileysLogger = pino({ level: 'silent' });
    const loadAuthState = async () => {
      const auth = await useMultiFileAuthState(AUTH_DIR);
      if (process.platform !== 'win32') {
        try { fs.chmodSync(AUTH_DIR, 0o700); }
        catch (error) { logger.warn(`No se pudieron restringir los permisos de la sesión local: ${error.message}`); }
      }
      return auth;
    };
    let { state, saveCreds } = await loadAuthState();
    if (isSessionExpired(readSessionLicense())) {
      if (IS_MANAGED_ACCOUNT) {
        logger.warn('La licencia compartida del bot principal venció; esta cuenta secundaria se detendrá sin modificarla.');
        process.exit(42);
        return;
      }
      logger.warn('La sesión venció mientras el bot estaba detenido; se borrarán las credenciales locales y se solicitará una nueva vinculación.');
      try { fs.rmSync(AUTH_DIR, { recursive: true, force: true }); } catch {}
      clearSessionLicense();
      try { fs.unlinkSync(QR_FILE); } catch {}
      try { fs.unlinkSync(SESSION_EXPIRED_FILE); } catch {}
      ({ state, saveCreds } = await loadAuthState());
    }
    if (!isLinked(state.creds) && !sessionReset) {
      sessionReset = true;
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
      ({ state, saveCreds } = await loadAuthState());
    }
    if (!isLinked(state.creds) && !pairingAsked) {
      pairingAsked = true;
      pairingNumber = await askPairingNumber();
    }
    await askOwnerNumber();
    if (!IS_MANAGED_ACCOUNT) await askSessionDuration();
    else if (!readSessionLicense()?.expiresAt) {
      logger.error('La cuenta principal todavía no tiene una licencia de sesión activa; se cancela el worker sin cambiar la configuración.');
      process.exit(43);
      return;
    }
    let latest = null;
    if (typeof baileys.fetchLatestWaWebVersion === 'function') {
      try {
        latest = await baileys.fetchLatestWaWebVersion({ signal: AbortSignal.timeout(15000) });
      } catch {
        latest = null;
      }
    }
    if (!latest?.version || latest.isLatest === false) {
      latest = await fetchLatestBaileysVersion();
    }
    if (!latest?.version) throw new Error('Baileys no pudo determinar la versión de WhatsApp Web.');
    const { version } = latest;

    const currentSock = makeWASocket({
      version,
      browser: Browsers.ubuntu('Chrome'),
      logger: baileysLogger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 0,
      keepAliveIntervalMs: 10000,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      getMessage: async (key) => sentMessages.get(key?.id),
      cachedGroupMetadata,
    });
    installSendLimiter(currentSock, {
      getGroupSize: async (jid) => {
        const metadata = await cachedGroupMetadata(jid);
        return Array.isArray(metadata?.participants) ? metadata.participants.length : null;
      },
    });
    trackSentMessages(currentSock);
    installGroupCache(currentSock);
    sock = currentSock;

    let credentialWritesEnabled = true;
    let credentialSaveQueue = Promise.resolve();
    currentSock.ev.on('creds.update', () => {
      if (!credentialWritesEnabled) return;
      credentialSaveQueue = credentialSaveQueue.then(() => saveCreds()).catch((error) => {
        logger.error(`No se pudieron guardar las credenciales de WhatsApp: ${error?.message || error}`);
      });
    });

    let latestPairingQr = '';
    let pairingRequestInFlight = false;
    const requestPairingCode = async (force = false) => {
      if (isLinked(state.creds) || !pairingNumber || (pairingRequested && !force) || pairingRequestInFlight) return false;
      pairingRequested = true;
      pairingRequestInFlight = true;
      try {
        const rawCode = await currentSock.requestPairingCode(pairingNumber);
        const code = normalizePairingCode(rawCode);
        if (IS_MANAGED_ACCOUNT) sendManagedEvent({ type: 'pairing-code', code, qr: latestPairingQr });
        else {
          console.log(`\nCódigo de vinculación (escríbelo sin guion): ${code}`);
          console.log('En el teléfono del bot: WhatsApp > Ajustes > Dispositivos vinculados > Vincular un dispositivo > Vincular con el número de teléfono.');
          console.log(`El número solicitado fue +${pairingNumber}. Si no corresponde al teléfono del bot, cierra el bot, elimina baileys_auth_info y vuelve a vincular.`);
          console.log('El código es temporal: introdúcelo inmediatamente y no lo compartas con nadie.');
        }
        logger.info('Código de vinculación generado; no se guarda el código en los logs.');
        return true;
      } catch (e) {
        pairingRequested = false;
        logger.error(`No se pudo pedir el código de vinculación: ${e?.message || e}`);
        return false;
      } finally {
        pairingRequestInFlight = false;
      }
    };
    if (IS_MANAGED_ACCOUNT) refreshManagedPairingCode = () => requestPairingCode(true);

    currentSock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (qr) latestPairingQr = qr;
      if (!IS_MANAGED_ACCOUNT && (connection === 'connecting' || qr)) setPanelConnectionState('connecting');
      if (qr && !pairingNumber) {
        qrcode.generate(qr, { small: true });
        try {
          fs.writeFileSync(QR_FILE, qr, { mode: 0o600 });
          if (process.platform !== 'win32') fs.chmodSync(QR_FILE, 0o600);
        } catch {}
        logger.info('QR nuevo listo para escanear (qr.txt).');
      }

      // El evento connecting ocurre antes de que el WebSocket esté abierto. Pedir
      // el código ahí puede fallar con Connection Closed; el QR llega tras el
      // saludo del servidor y es el primer punto seguro para pedirlo.
      if (shouldRequestPairingCode({
        linked: isLinked(state.creds),
        phoneNumber: pairingNumber,
        requested: pairingRequested,
        qr,
      })) {
        void requestPairingCode();
      }

      if (connection === 'close') {
        if (currentSock !== sock) return;
        if (IS_MANAGED_ACCOUNT) {
          sendManagedEvent({ type: 'offline' });
          refreshManagedPairingCode = null;
        }
        else {
          scheduledOwnerVideoService.setSocket(null);
        }
        engagementPlugin.setSocket(null);
        if (sessionExpired || sessionExpiryInProgress) return;
        const error = lastDisconnect?.error;
        const rawCode = error?.output?.statusCode ?? error?.data?.reason ?? error?.statusCode;
        const numericCode = Number(rawCode);
        const code = Number.isFinite(numericCode) && numericCode > 0 ? numericCode : rawCode;
        if (!IS_MANAGED_ACCOUNT) setPanelConnectionState('offline', Number.isFinite(Number(code)) && Number(code) > 0 ? Number(code) : null);
        const loggedOut = code === DisconnectReason.loggedOut;
        logger.warn(`Conexión cerrada. Código: ${code}. Detalle: ${error?.message || 'sin detalle'}.`);
        try { fs.unlinkSync(QR_FILE); } catch {}
        if (code === 403) {
          logger.error('Código 403: WhatsApp suspendió este número. Se pausa la reconexión automática; revisa la cuenta antes de iniciar otra vez.');
          if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
          stopManagedWorker(43);
          return;
        }
        if (code === 405) logger.error('Código 405: WhatsApp rechazó esta sesión o conexión. Detén el bot, elimina baileys_auth_info y vuelve a vincular si el error continúa.');
        if (code === 405) {
          logger.error('Se pausa la reconexión automática para no repetir una sesión que WhatsApp rechazó. Corrige la sesión y vuelve a iniciar manualmente.');
          if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
          stopManagedWorker(43);
          return;
        }
        if (code === DisconnectReason.connectionReplaced) {
          logger.error('Código 440 (connectionReplaced): WhatsApp reemplazó esta conexión porque otra instancia está usando la misma sesión.');
          logger.error('Se pausa la reconexión automática para evitar que dos instancias sigan expulsándose. Detén todas las copias del bot y ejecuta npm start una sola vez. No borres baileys_auth_info por este error.');
          if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
          stopManagedWorker(43);
          return;
        }
        if (loggedOut) {
          if (!IS_MANAGED_ACCOUNT) setPanelConnectionState('unlinked', Number.isFinite(Number(code)) && Number(code) > 0 ? Number(code) : null);
          if (IS_MANAGED_ACCOUNT && managedLogoutRequested) return;
          if (IS_MANAGED_ACCOUNT) {
            try { fs.rmSync(AUTH_DIR, { recursive: true, force: true }); }
            catch (error) { logger.error(`No se pudieron borrar las credenciales secundarias cerradas: ${error.message}`); }
          }
          logger.error(`Sesión cerrada por WhatsApp. Borra ${IS_MANAGED_ACCOUNT ? `data/multi-accounts/${MANAGED_ACCOUNT_ID}/auth` : 'baileys_auth_info'} y vuelve a vincular.`);
          if (IS_MANAGED_ACCOUNT) stopManagedWorker(43);
          return;
        }

        if (code === DisconnectReason.restartRequired) reconnectAttempts = 0;

        if (!isLinked(state.creds)) pairingRequested = false;
        scheduleReconnect();
      }

      if (connection === 'open') {
        if (IS_MANAGED_ACCOUNT && managedLogoutRequested) {
          void logoutManagedAccount();
          return;
        }
        reconnectAttempts = 0;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        try { fs.unlinkSync(QR_FILE); } catch {}
        const license = IS_MANAGED_ACCOUNT ? readSessionLicense() : activateSessionLicense();
        if (!license?.expiresAt) {
          if (IS_MANAGED_ACCOUNT) {
            logger.error('No hay una licencia principal activa; no se modificará desde el worker.');
            process.exit(43);
            return;
          }
          logger.error('No existe una duración válida para esta sesión; se cerrará la conexión por seguridad.');
          void expireSession(currentSock);
          return;
        }
        scheduleSessionExpiry(currentSock);
        if (!IS_MANAGED_ACCOUNT) setPanelConnectionState('online');
        logger.info(`La sesión vence el ${new Date(license.expiresAt).toISOString()}.`);
        logger.info('Bot Conectado');
        // El aviso de vigencia sale una sola vez al día, a las 12:00 AM.
        if (!IS_MANAGED_ACCOUNT && OWNERS.length) {
          dailyLicenseNotice.start(license, (notice) => Promise.all(OWNERS.map((ownerNumber) =>
            currentSock.sendMessage(`${ownerNumber}@s.whatsapp.net`, { text: notice }))));
        } else if (!IS_MANAGED_ACCOUNT) {
          logger.warn('No hay un dueño configurado para enviar el aviso de vigencia por WhatsApp.');
        }
        if (IS_MANAGED_ACCOUNT) sendManagedEvent({ type: 'online' });
        else {
          multiAccountManager.setControlSocket(currentSock);
          multiAccountManager.start();
          scheduledOwnerVideoService.setSocket(currentSock);
        }
        engagementPlugin.setSocket(currentSock);
        tiktokLiveService.setSocket(currentSock);
        tiktokLiveService.startWatching();
        require('./utils/tiklandServer').tiklandServer.resume();
        // El directorio temp es compartido; solo la cuenta principal lo limpia.
        if (!IS_MANAGED_ACCOUNT) startTempCleaner();
        extraPlugin.startDailyGreeting?.(currentSock);
      }
    });

    currentSock.ev.on('messages.upsert', handleMessagesUpsert);
    currentSock.ev.on('message-receipt.update', (updates) => {
      extraPlugin.onMessageReceiptUpdate?.(updates);
    });
    currentSock.ws?.on?.('CB:receipt', (node) => {
      const updates = parseAggregatedReceipt(node);
      if (updates.length) extraPlugin.onMessageReceiptUpdate?.(updates);
    });
    currentSock.ev.on('group-participants.update', (update) => {
      Promise.resolve(extraPlugin.onGroupParticipantsUpdate?.(update, currentSock))
        .catch((e) => logger.warn(`Automatización de grupo: ${e.message}`));
    });
  } catch (error) {
    logger.error(`No se pudo iniciar la conexión: ${error?.stack || error}`);
    if (String(error?.code || '').startsWith('SESSION_LICENSE_')) {
      logger.error('La licencia está dañada o no se puede leer. Se detiene el arranque sin reiniciar el plazo; revisa o restaura config/session-license.json.');
      process.exitCode = 43;
      return;
    }
    scheduleReconnect();
  } finally {
    connectionInProgress = false;
  }
}

process.on('unhandledRejection', (r) => logger.error(`Unhandled Rejection: ${r?.stack || r}`));
process.on('uncaughtException', (e) => logger.error(`Uncaught Exception: ${e?.stack || e}`));

connectToWhatsApp();
