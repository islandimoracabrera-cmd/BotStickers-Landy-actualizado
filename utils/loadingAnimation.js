'use strict';

const { sendReaction, getReactionState } = require('./common');

function isFailureReply(text) {
  return /(?:^|\n)\s*(?:error\b|no se pudo\b|no pude\b|no puedo\b|uso:|formato no compatible\b|comando no disponible\b|este comando solo\b|demasiado grande\b|el video es muy largo\b)/i.test(String(text || ''));
}

function createLoadingController(message, sock) {
  let replyFailed = false;
  let finished = false;
  let statusKey = null;

  const statusPromise = Promise.resolve()
    .then(() => sock.sendMessage(message.key.remoteJid, { text: '*[bot]* Cargando…' }, { quoted: message }))
    .then((sent) => { statusKey = sent?.key || null; })
    .catch(() => {});
  const reactionPromise = sendReaction(sock, message, '⏳');

  const updateStatus = async (text) => {
    await statusPromise;
    if (!statusKey) return;
    try {
      await sock.sendMessage(message.key.remoteJid, { text, edit: statusKey });
    } catch {}
  };

  return {
    async reply(text) {
      replyFailed ||= isFailureReply(text);
      try {
        return await sock.sendMessage(message.key.remoteJid, { text: `*[bot]* ${text}` }, { quoted: message });
      } catch {
        replyFailed = true;
        return undefined;
      }
    },

    async finish(success = true) {
      if (finished) return;
      finished = true;
      const finalSuccess = success && !replyFailed;
      await Promise.all([reactionPromise, statusPromise]);
      await updateStatus(finalSuccess ? '*[bot]* Listo.' : '*[bot]* Error.');
      const finalReaction = finalSuccess ? '✅' : '❌';
      if (getReactionState(message) !== finalReaction) {
        await sendReaction(sock, message, finalReaction);
      }
    },
  };
}

module.exports = { createLoadingController };
