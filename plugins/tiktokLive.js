'use strict';

const { tiktokLiveService } = require('../utils/tiktokLive');

const handler = async (message, sock, reply, isGroup, body) => {
  const [cmd, arg, second] = String(body || '').trim().split(/\s+/);
  const chatJid = message.key.remoteJid;
  tiktokLiveService.setSocket(sock);
  let text;
  if (cmd.toLowerCase() === '!liveconectar') text = await tiktokLiveService.start(chatJid, arg);
  else if (cmd.toLowerCase() === '!comentarios') text = tiktokLiveService.setComments(chatJid, arg);
  else if (cmd.toLowerCase() === '!topregalos') text = tiktokLiveService.top(chatJid);
  else if (cmd.toLowerCase() === '!livefv') text = tiktokLiveService.watch(chatJid, arg, second);
  else text = await tiktokLiveService.stop(chatJid);
  if (text) await reply(text);
};

module.exports = {
  command: '!liveconectar',
  aliases: ['!comentarios', '!livedesconectar', '!topregalos', '!livefv'],
  ownerOnly: true,
  handler,
};
