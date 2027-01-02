'use strict';

const { tiktokLiveService } = require('../utils/tiktokLive');
const { tiktokGroups } = require('../utils/tiktokGroups');
const { tiklandBridge } = require('../utils/tiklandBridge');

const LIVE_MENU = `╭─❦ *COMANDOS DE TIKTOK LIVE* ❦
│ ✦ !liveconectar @usuario — entra al live y avisa los regalos
│ ✦ !comentarios <monedas> — comentarios de quienes regalaron esa cantidad (0 = todos, off = ninguno)
│ ✦ !graciaslive on|off — comenta en el live agradeciendo a los nuevos seguidores
│ ✦ !estado live — cómo va el live
│ ✦ !alerta regalo <monedas>|off — aviso al momento de regalos grandes
│ ✦ !meta likes — avisa y comenta al llegar a 10k, 50k y 100k (off para apagar)
│ ✦ !topregalos — los 10 que más han regalado
│ ✦ !livedesconectar — sale del live y envía el resumen
│ ✦ !livefv @usuario — avisa aquí cuando empiece un live
│ ✦ !livefv lista — avisos activos en este chat
│ ✦ !livefv quitar @usuario — quita un aviso
│ ✦ !menulive — muestra este mensaje
│
│ ✦ !tikland on|off — (solo dueño) alertas de tu app Tikland aquí
│ ✦ !tiktokgrupo on|off — (solo dueño) autoriza este grupo
│
│ Grupo autorizado: todos los miembros.
│ Grupo sin autorizar: solo administradores, sin !graciaslive ni !meta likes.
│ Por privado: solo el dueño.
╰──────────────❦`;

const TWO_WORDS = { '!estado': 'live', '!alerta': 'regalo', '!meta': 'likes' };
const ONE_WORD = { '!estado': '!estadolive', '!alerta': '!alertaregalo', '!meta': '!metalikes' };

const handler = async (message, sock, reply, isGroup, body) => {
  let [cmd, arg, second] = String(body || '').trim().split(/\s+/);
  // "!estado live", "!alerta regalo 500" y "!meta likes" se escriben en dos palabras.
  const word = TWO_WORDS[cmd.toLowerCase()];
  if (word) {
    if (String(arg || '').toLowerCase() !== word) return reply(`Uso: ${cmd.toLowerCase()} ${word}. Mira !menulive.`);
    [arg, second] = [second, undefined];
    cmd = ONE_WORD[cmd.toLowerCase()];
  }
  const chatJid = message.key.remoteJid;
  if (cmd.toLowerCase() === '!menulive') return reply(LIVE_MENU);
  tiktokLiveService.setSocket(sock);
  if (cmd.toLowerCase() === '!tiktokgrupo') {
    if (!isGroup) return reply('Usa !tiktokgrupo dentro del grupo que quieres autorizar.');
    const value = String(arg || '').toLowerCase();
    if (value === 'on') {
      tiktokGroups.set(chatJid, true);
      return reply('✅ Grupo autorizado: todos los miembros pueden usar los comandos de !menulive, incluido !graciaslive con tu cuenta de TikTok.');
    }
    if (value === 'off') {
      tiktokGroups.set(chatJid, false);
      await tiktokLiveService.setThanks(chatJid, 'off');
      await tiktokLiveService.setLikeGoal(chatJid, 'off');
      return reply('Grupo sin autorizar: ahora solo los administradores usan los comandos de live, sin !graciaslive ni !meta likes.');
    }
    return reply(`Este grupo está ${tiktokGroups.isAllowed(chatJid) ? 'autorizado' : 'sin autorizar'}. Usa !tiktokgrupo on o !tiktokgrupo off`);
  }
  if (cmd.toLowerCase() === '!tikland') {
    tiklandBridge.setSocket(sock);
    const value = String(arg || '').toLowerCase();
    if (value === 'on') return reply(await tiklandBridge.start(chatJid));
    return reply(value === 'off' ? tiklandBridge.stop() : tiklandBridge.status());
  }
  let text;
  if (cmd.toLowerCase() === '!liveconectar') text = await tiktokLiveService.start(chatJid, arg);
  else if (cmd.toLowerCase() === '!comentarios') text = tiktokLiveService.setComments(chatJid, arg);
  else if (cmd.toLowerCase() === '!graciaslive') text = await tiktokLiveService.setThanks(chatJid, arg);
  else if (cmd.toLowerCase() === '!estadolive') text = tiktokLiveService.status(chatJid);
  else if (cmd.toLowerCase() === '!alertaregalo') text = tiktokLiveService.setGiftAlert(chatJid, arg);
  else if (cmd.toLowerCase() === '!metalikes') text = await tiktokLiveService.setLikeGoal(chatJid, arg);
  else if (cmd.toLowerCase() === '!topregalos') text = tiktokLiveService.top(chatJid);
  else if (cmd.toLowerCase() === '!livefv') text = tiktokLiveService.watch(chatJid, arg, second);
  else text = await tiktokLiveService.stop(chatJid);
  if (text) await reply(text);
};

module.exports = {
  command: '!liveconectar',
  aliases: ['!comentarios', '!graciaslive', '!tiktokgrupo', '!tikland', '!estado', '!estadolive', '!alerta', '!alertaregalo', '!meta', '!metalikes', '!livedesconectar', '!topregalos', '!livefv', '!menulive'],
  ownerOnly: true,
  liveAccess: true,
  handler,
};
