'use strict';

// Reenvía a WhatsApp las alertas de la app Tikland, que las publica en este
// mismo teléfono. La app solo expone la ÚLTIMA alerta: si llegan dos entre dos
// lecturas, o dos iguales seguidas, solo se ve una.
const URL_LAST = 'http://127.0.0.1:8787/api/last';
const POLL_MS = 1500;
const FLUSH_MS = 20 * 1000;
const MAX_LINES = 25;

async function readLast() {
  const response = await fetch(process.env.TIKLAND_URL || URL_LAST, { signal: AbortSignal.timeout(3000) });
  const data = await response.json();
  return String(data?.last || '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function createTiklandBridge(options = {}) {
  const read = options.readLast || readLast;
  const state = { chatJid: null, last: '', lines: [], skipped: 0, timers: [] };
  let socket = null;
  let polling = false;

  async function poll() {
    if (polling || !state.chatJid) return;
    polling = true;
    try {
      const text = await read();
      if (text && text !== state.last && state.chatJid) {
        state.last = text;
        if (state.lines.length < MAX_LINES) state.lines.push(text);
        else state.skipped += 1;
      }
    } catch {
      // La app está cerrada o el servidor apagado: se reintenta en la próxima lectura.
    } finally {
      polling = false;
    }
  }

  async function flush() {
    if (!socket || !state.chatJid || !state.lines.length) return;
    const lines = state.lines.splice(0);
    const extra = state.skipped ? `\n... y ${state.skipped} alertas más.` : '';
    state.skipped = 0;
    try { await socket.sendMessage(state.chatJid, { text: `*[bot]* 📲 Tikland\n${lines.join('\n')}${extra}` }); }
    catch {}
  }

  function stop() {
    if (!state.chatJid) return 'Las alertas de Tikland ya estaban apagadas.';
    state.timers.splice(0).forEach(clearInterval);
    state.chatJid = null;
    state.lines.length = 0;
    state.skipped = 0;
    return 'Dejé de enviar las alertas de Tikland.';
  }

  async function start(chatJid) {
    if (state.chatJid) stop();
    let current;
    try { current = await read(); }
    catch { return 'No encuentro la app. Ábrela en este teléfono, conecta tu LIVE hasta que diga "Servidor OBS iniciado" y repite !tikland on.'; }
    state.chatJid = chatJid;
    state.last = current;
    state.timers = [
      setInterval(() => { void poll(); }, options.pollMs || POLL_MS),
      setInterval(() => { void flush(); }, options.flushMs || FLUSH_MS),
    ];
    state.timers.forEach((timer) => timer.unref?.());
    return '✅ Enviaré aquí las alertas de Tikland.';
  }

  const status = () => (state.chatJid ? 'Alertas de Tikland activadas.' : 'Alertas de Tikland apagadas. Usa !tikland on');

  return { start, stop, status, poll, flush, setSocket: (sock) => { socket = sock; } };
}

module.exports = { createTiklandBridge, tiklandBridge: createTiklandBridge() };
