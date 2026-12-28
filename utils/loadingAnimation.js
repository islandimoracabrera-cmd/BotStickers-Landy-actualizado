'use strict';

const { sendReaction, getReactionState } = require('./common');

function isFailureReply(text) {
  return /(?:^|\n)\s*(?:error\b|no se pudo\b|no pude\b|no puedo\b|uso:|formato no compatible\b|comando no disponible\b|este comando solo\b|demasiado grande\b|el video es (?:muy largo|demasiado grande)\b|el video tardó\b|responde (?:a|al)\b|adjunta\b|menciona al\b|ese (?:tipo|sitio|número)\b|formato de\b|hay muchos\b|falta\b|solo (?:un|los|el)\b|necesito\b|no encontré\b|no existe\b|elige un\b|el bot debe\b|la encuesta debe\b|el tiempo debe\b|whatsapp no\b)/i.test(String(text || ''));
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
      // "Cargando…" debe aparecer antes que la respuesta, no después.
      await statusPromise;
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
