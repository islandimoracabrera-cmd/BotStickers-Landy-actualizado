'use strict';

const { tiktokLiveService } = require('../utils/tiktokLive');

const LIVE_MENU = `╭─❦ *COMANDOS DE TIKTOK LIVE* ❦
│ ✦ !liveconectar @usuario — entra al live y avisa los regalos
│ ✦ !comentarios <monedas> — comentarios de quienes regalaron esa cantidad (0 = todos, off = ninguno)
│ ✦ !graciaslive on|off — comenta en el live agradeciendo a los nuevos seguidores
│ ✦ !topregalos — los 10 que más han regalado
│ ✦ !livedesconectar — sale del live y envía el resumen
│ ✦ !livefv @usuario — avisa aquí cuando empiece un live
│ ✦ !livefv lista — avisos activos en este chat
│ ✦ !livefv quitar @usuario — quita un aviso
│ ✦ !menulive — muestra este mensaje
│
│ Solo el dueño del bot puede usarlos.
╰──────────────❦`;

const handler = async (message, sock, reply, isGroup, body) => {
  const [cmd, arg, second] = String(body || '').trim().split(/\s+/);
  const chatJid = message.key.remoteJid;
  if (cmd.toLowerCase() === '!menulive') return reply(LIVE_MENU);
  tiktokLiveService.setSocket(sock);
  let text;
  if (cmd.toLowerCase() === '!liveconectar') text = await tiktokLiveService.start(chatJid, arg);
  else if (cmd.toLowerCase() === '!comentarios') text = tiktokLiveService.setComments(chatJid, arg);
  else if (cmd.toLowerCase() === '!graciaslive') text = await tiktokLiveService.setThanks(chatJid, arg);
  else if (cmd.toLowerCase() === '!topregalos') text = tiktokLiveService.top(chatJid);
  else if (cmd.toLowerCase() === '!livefv') text = tiktokLiveService.watch(chatJid, arg, second);
  else text = await tiktokLiveService.stop(chatJid);
  if (text) await reply(text);
};

module.exports = {
  command: '!liveconectar',
  aliases: ['!comentarios', '!graciaslive', '!livedesconectar', '!topregalos', '!livefv', '!menulive'],
  ownerOnly: true,
  handler,
};
