'use strict';

const { sendReaction } = require('./common');

const PROGRESS_EMOJIS = ['🕛', '🕒', '🕕', '🕘'];
const PROGRESS_DOTS = ['.', '..', '...', '..'];
const INITIAL_TEXT = '*[bot]* Procesando';

function createLoadingController(message, sock, { intervalMs = 1000 } = {}) {
  const chatId = message?.key?.remoteJid;
  let active = true;
  let shown = false;
  let frameIndex = 0;
  let lastDots = '';
  let tickRunning = false;
  let timer = null;
  let statusPromise = null;
  let baseText = INITIAL_TEXT;
  let operations = Promise.resolve();

  const enqueue = (operation) => {
    operations = operations.then(operation).catch(() => undefined);
    return operations;
  };

  const updateStatus = async (text) => {
    if (!chatId) return null;
    if (!statusPromise) {
      statusPromise = Promise.resolve()
        .then(() => sock.sendMessage(chatId, { text, quoted: message }))
        .catch(() => null);
      return statusPromise;
    }
    const sent = await statusPromise;
    if (!sent?.key) return null;
    try {
      await sock.sendMessage(chatId, { text, edit: sent.key });
    } catch {}
    return sent;
  };

  const tick = async () => {
    if (!active || tickRunning) return;
    tickRunning = true;
    const index = frameIndex % PROGRESS_EMOJIS.length;
    const dots = PROGRESS_DOTS[index];
    frameIndex += 1;
    shown = true;
    lastDots = dots;
    try {
      await enqueue(async () => {
        if (!active) return;
        await updateStatus(`${baseText}${dots}`);
        if (active) await sendReaction(sock, message, PROGRESS_EMOJIS[index]);
      });
    } finally {
      tickRunning = false;
    }
  };

  timer = setInterval(() => { void tick(); }, intervalMs);
  timer.unref?.();

  return {
    async reply(text) {
      if (!active) {
        try {
          return await sock.sendMessage(chatId, { text: `*[bot]* ${text}` }, { quoted: message });
        } catch {
          return undefined;
        }
      }
      baseText = `*[bot]* ${text}`;
      let sent;
      await enqueue(async () => {
        sent = await updateStatus(`${baseText}${shown ? lastDots : ''}`);
      });
      return sent;
    },

    async finish(success = true) {
      if (!active) return;
      active = false;
      if (timer) clearInterval(timer);
      await operations;
      if (!statusPromise) return;
      if (baseText === INITIAL_TEXT) {
        baseText = success ? '*[bot]* Listo.' : '*[bot]* No pude completar la solicitud.';
      }
      await enqueue(async () => {
        await updateStatus(baseText);
        if (shown) await sendReaction(sock, message, success ? '✅' : '❌');
      });
    },
  };
}

module.exports = { createLoadingController, PROGRESS_EMOJIS, PROGRESS_DOTS };
