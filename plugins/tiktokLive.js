'use strict';

const { tiktokLiveService } = require('../utils/tiktokLive');

const handler = async (message, sock, reply, isGroup, body) => {
  const [cmd, arg] = String(body || '').trim().split(/\s+/);
  const chatJid = message.key.remoteJid;
  tiktokLiveService.setSocket(sock);
  let text;
  if (cmd.toLowerCase() === '!liveconectar') text = await tiktokLiveService.start(chatJid, arg);
  else if (cmd.toLowerCase() === '!comentarios') text = tiktokLiveService.setComments(chatJid, arg);
  else text = await tiktokLiveService.stop(chatJid);
  if (text) await reply(text);
};

module.exports = {
  command: '!liveconectar',
  aliases: ['!comentarios', '!livedesconectar'],
  ownerOnly: true,
  handler,
};
