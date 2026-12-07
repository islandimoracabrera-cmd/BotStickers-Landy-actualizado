'use strict';

const { sendReaction, getReactionState } = require('./common');

function isFailureReply(text) {
  return /(?:^|\n)\s*(?:error\b|no se pudo\b|no pude\b|no puedo\b|uso:|formato no compatible\b|comando no disponible\b|este comando solo\b|demasiado grande\b|el video es muy largo\b)/i.test(String(text || ''));
}

function createLoadingController(message, sock) {
  let active = true;
  let replyFailed = false;
  const started = Promise.resolve().then(() => sendReaction(sock, message, '⏳'));

  return {
    async reply(text) {
      replyFailed ||= isFailureReply(text);
      await started;
      try {
        return await sock.sendMessage(message.key.remoteJid, { text: `*[bot]* ${text}` }, { quoted: message });
      } catch {
        replyFailed = true;
        return undefined;
      }
    },

    async finish(success = true) {
      if (!active) return;
      active = false;
      await started;
      const current = getReactionState(message);
      if (current === '✅' || current === '❌') return;
      await sendReaction(sock, message, success && !replyFailed ? '✅' : '❌');
    },
  };
}

module.exports = { createLoadingController };
