'use strict';

const { sendReaction, getReactionState } = require('./common');

function isFailureReply(text) {
  return /(?:^|\n)\s*(?:error\b|no se pudo\b|no pude\b|no puedo\b|uso:|formato no compatible\b|comando no disponible\b|este comando solo\b|demasiado grande\b|el video es muy largo\b)/i.test(String(text || ''));
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createLoadingController(message, sock, {
  burstIntervalMs = 200,
  pauseMs = 3000,
  progressIntervalMs = 1000,
} = {}) {
  let active = true;
  let replyFailed = false;
  let cycleTimer = null;
  let progressTimer = null;
  let burstPromise;
  let progressPromise = Promise.resolve();
  let dots = 1;
  let statusKey = null;

  const statusPromise = Promise.resolve()
    .then(() => sock.sendMessage(message.key.remoteJid, { text: '*[bot]* Cargando.' }, { quoted: message }))
    .then((sent) => { statusKey = sent?.key || null; })
    .catch(() => {});

  const updateStatus = async (text) => {
    await statusPromise;
    if (!statusKey) return;
    try {
      await sock.sendMessage(message.key.remoteJid, { text, edit: statusKey });
    } catch {}
  };

  const scheduleProgress = () => {
    if (!active) return;
    progressTimer = setTimeout(() => {
      if (!active) return;
      const currentDots = '.'.repeat(dots);
      dots = (dots % 3) + 1;
      progressPromise = updateStatus(`*[bot]* Cargando${currentDots}`);
      void progressPromise.finally(scheduleProgress);
    }, progressIntervalMs);
    progressTimer.unref?.();
  };
  scheduleProgress();

  const runBurst = async () => {
    const emojis = ['⌛', '⏳', '⌛', '⏳'];
    for (let index = 0; index < emojis.length && active; index++) {
      await sendReaction(sock, message, emojis[index], { force: true });
      if (index < emojis.length - 1 && active) await delay(burstIntervalMs);
    }
  };

  burstPromise = Promise.resolve().then(runBurst);
  const scheduleNextBurst = async () => {
    await burstPromise;
    if (!active) return;
    cycleTimer = setTimeout(async () => {
      if (!active) return;
      burstPromise = runBurst();
      await burstPromise;
      void scheduleNextBurst();
    }, pauseMs);
    cycleTimer.unref?.();
  };
  void scheduleNextBurst();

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
      if (!active) return;
      active = false;
      if (cycleTimer) clearTimeout(cycleTimer);
      if (progressTimer) clearTimeout(progressTimer);
      await Promise.all([burstPromise, progressPromise, statusPromise]);
      const finalSuccess = success && !replyFailed;
      await updateStatus(finalSuccess ? '*[bot]* Listo.' : '*[bot]* Error.');
      const current = getReactionState(message);
      if (current === '✅' || current === '❌') return;
      await sendReaction(sock, message, finalSuccess ? '✅' : '❌');
    },
  };
}

module.exports = { createLoadingController };
