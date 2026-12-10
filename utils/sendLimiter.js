'use strict';

const logger = require('./logger');
const { hasPriority } = require('./ffmpegQueue');
const { getSetting } = require('../config/settings');

const STICKER_PER_MIN = 20;
const STICKER_GAP_MS = [1000, 3000];
const GENERAL_GAP_MS = [250, 750];
const DROP_REACTIONS_AT = 15;
const GLOBAL_PER_HOUR = 160;
const LARGE_GROUP_PER_HOUR = 80;
const HOUR_MS = 60 * 60 * 1000;

class SendQuotaExceededError extends Error {
  constructor() {
    super('cuota horaria de mensajes agotada');
    this.name = 'SendQuotaExceededError';
    this.code = 'SEND_QUOTA_EXCEEDED';
    this.userMsg = 'Se alcanzó el límite horario de mensajes. Este envío no se realizó; vuelve a intentarlo más tarde.';
  }
}

const lanes = global.__sendLimiter || (global.__sendLimiter = {
  sticker: { queue: [], running: false, lastAt: 0, sent: [], gap: STICKER_GAP_MS, perMin: STICKER_PER_MIN },
  general: { queue: [], running: false, lastAt: 0, sent: [], gap: GENERAL_GAP_MS, perMin: 0 },
});

const rand = ([min, max]) => min + Math.random() * (max - min);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const quota = global.__sendQuota || (global.__sendQuota = { all: [], largeGroups: new Map() });
let quotaReservation = Promise.resolve();

function prune(now) {
  const timestamp = (entry) => typeof entry === 'number' ? entry : entry.at;
  while (quota.all.length && now - timestamp(quota.all[0]) >= HOUR_MS) quota.all.shift();
  for (const [jid, timestamps] of quota.largeGroups) {
    while (timestamps.length && now - timestamp(timestamps[0]) >= HOUR_MS) timestamps.shift();
    if (!timestamps.length) quota.largeGroups.delete(jid);
  }
}

async function reserveQuotaUnlocked(jid, getGroupSize) {
  // Los comandos del dueño se ejecutan con prioridad y no consumen la cuota
  // destinada a integrantes. WhatsApp conserva sus propios límites externos.
  let now = Date.now();
  prune(now);
  if (quota.all.length >= GLOBAL_PER_HOUR) return null;
  // Sin metadata se aplica el límite más conservador para que un fallo de
  // consulta no permita saltarse la cuota de un grupo grande.
  let large = Boolean(jid?.endsWith('@g.us'));
  if (large && getGroupSize) {
    try {
      const rawSize = await getGroupSize(jid);
      if (rawSize !== null && rawSize !== undefined && rawSize !== '') {
        const size = Number(rawSize);
        if (Number.isFinite(size) && size >= 0) large = size > 50;
      }
    } catch {}
  }
  now = Date.now();
  prune(now);
  if (quota.all.length >= GLOBAL_PER_HOUR) return null;
  const group = large ? (quota.largeGroups.get(jid) || []) : null;
  if (group && group.length >= LARGE_GROUP_PER_HOUR) return null;
  const reservation = { at: now, jid: large ? jid : null };
  quota.all.push(reservation);
  if (group) group.push(reservation), quota.largeGroups.set(jid, group);
  return reservation;
}

function reserveQuotaTicket(jid, getGroupSize) {
  if (hasPriority() || getSetting('messageLimitEnabled') === false) return Promise.resolve({ bypassed: true });
  const reservation = quotaReservation.then(() => reserveQuotaUnlocked(jid, getGroupSize));
  quotaReservation = reservation.then(() => undefined, () => undefined);
  return reservation;
}

function rollbackQuota(reservation) {
  if (!reservation || reservation.bypassed) return;
  const allIndex = quota.all.indexOf(reservation);
  if (allIndex >= 0) quota.all.splice(allIndex, 1);
  if (!reservation.jid) return;
  const group = quota.largeGroups.get(reservation.jid);
  if (!group) return;
  const index = group.indexOf(reservation);
  if (index >= 0) group.splice(index, 1);
  if (!group.length) quota.largeGroups.delete(reservation.jid);
}

function reserveQuota(jid, getGroupSize) {
  return reserveQuotaTicket(jid, getGroupSize).then(Boolean);
}

async function pump(lane) {
  if (lane.running) return;
  lane.running = true;
  try {
    while (lane.queue.length) {
      let wait = lane.lastAt + rand(lane.gap) - Date.now();
      if (lane.perMin) {
        const now = Date.now();
        while (lane.sent.length && now - lane.sent[0] >= 60000) lane.sent.shift();
        if (lane.sent.length >= lane.perMin) wait = Math.max(wait, lane.sent[0] + 60000 - now);
      }
      if (wait > 0) await sleep(wait);

      const job = lane.queue.shift();
      lane.lastAt = Date.now();
      if (lane.perMin) lane.sent.push(lane.lastAt);

      Promise.resolve().then(job.fn).then(job.resolve, job.reject);
    }
  } finally {
    lane.running = false;
  }
}

function schedule(kind, fn) {
  const urgent = hasPriority();
  if (kind === 'reaction' && !urgent && lanes.general.queue.length >= DROP_REACTIONS_AT) {
    return Promise.resolve(undefined);
  }
  const lane = kind === 'sticker' ? lanes.sticker : lanes.general;
  return new Promise((resolve, reject) => {
    const job = { fn, resolve, reject, urgent };
    const i = urgent ? lane.queue.findIndex((j) => !j.urgent) : -1;
    lane.queue.splice(i < 0 ? lane.queue.length : i, 0, job);
    if (lane.queue.length % 10 === 0) {
      logger.info(`[sendLimiter] ${lane.queue.length} envíos en espera (${kind === 'sticker' ? 'stickers' : 'mensajes'}).`);
    }
    pump(lane);
  });
}

function kindOfContent(content) {
  if (content?.sticker) return 'sticker';
  if (content?.react) return 'reaction';
  return 'general';
}

function kindOfMessage(message) {
  if (message?.stickerMessage || message?.audioStickerMessage) return 'sticker';
  if (message?.reactionMessage) return 'reaction';
  return 'general';
}

function installSendLimiter(sock, { getGroupSize } = {}) {
  if (!sock || sock.__sendLimited) return sock;
  sock.__sendLimited = true;

  const sendMessage = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, content, options) => {
    const reservation = await reserveQuotaTicket(jid, getGroupSize);
    if (!reservation) throw new SendQuotaExceededError();
    try {
      const result = await schedule(kindOfContent(content), () => sendMessage(jid, content, options));
      if (result === undefined) rollbackQuota(reservation);
      return result;
    } catch (error) {
      rollbackQuota(reservation);
      throw error;
    }
  };

  const relayMessage = sock.relayMessage.bind(sock);
  sock.relayMessage = async (jid, message, options) => {
    const reservation = await reserveQuotaTicket(jid, getGroupSize);
    if (!reservation) throw new SendQuotaExceededError();
    try {
      const result = await schedule(kindOfMessage(message), () => relayMessage(jid, message, options));
      if (result === undefined) rollbackQuota(reservation);
      return result;
    } catch (error) {
      rollbackQuota(reservation);
      throw error;
    }
  };

  return sock;
}

module.exports = { installSendLimiter, reserveQuota, rollbackQuota, GLOBAL_PER_HOUR, LARGE_GROUP_PER_HOUR, SendQuotaExceededError };
