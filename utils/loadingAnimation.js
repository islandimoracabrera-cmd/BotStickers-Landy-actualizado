'use strict';

const { sendReaction, getReactionState } = require('./common');

function isFailureReply(text) {
  return /(?:^|\n)\s*(?:error\b|no se pudo\b|no pude\b|no puedo\b|uso:|formato no compatible\b|comando no disponible\b|este comando solo\b|demasiado grande\b|el video es muy largo\b)/i.test(String(text || ''));
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createLoadingController(message, sock, { burstIntervalMs = 200, pauseMs = 3000 } = {}) {
  let active = true;
  let replyFailed = false;
  let cycleTimer = null;
  let burstPromise;

  const runBurst = async () => {
    for (let index = 0; index < 4 && active; index++) {
      await sendReaction(sock, message, '⏳', { force: true });
      if (index < 3 && active) await delay(burstIntervalMs);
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
      await burstPromise;
      const current = getReactionState(message);
      if (current === '✅' || current === '❌') return;
      await sendReaction(sock, message, success && !replyFailed ? '✅' : '❌');
    },
  };
}

module.exports = { createLoadingController };
