'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { createStore } = require('./jsonStore');
const loggerDefault = require('./logger');

const MAX_REMINDERS = 1000;
const MAX_PER_USER = 20;
const MAX_MESSAGE_LENGTH = 500;
const MAX_DELAY_MS = 365 * 24 * 60 * 60 * 1000;
const RETRY_DELAY_MS = 5 * 60 * 1000;

function isJid(value) {
  return typeof value === 'string' && /^(?:[0-9]{6,25}(?:-[0-9]{1,12})?@g\.us|[0-9]{8,15}@s\.whatsapp\.net|[\w.-]{6,80}@lid)$/i.test(value);
}

function validateState(state) {
  if (!Array.isArray(state.reminders) || state.reminders.length > MAX_REMINDERS) {
    throw new TypeError('reminders debe ser una lista dentro del límite permitido');
  }
  const ids = new Set();
  for (const reminder of state.reminders) {
    if (!reminder || typeof reminder !== 'object'
      || !/^[a-f0-9-]{36}$/i.test(reminder.id || '') || ids.has(reminder.id)
      || !isJid(reminder.chatJid) || !isJid(reminder.userJid)
      || typeof reminder.text !== 'string' || !reminder.text.trim() || reminder.text.length > MAX_MESSAGE_LENGTH
      || !Number.isFinite(Date.parse(reminder.dueAt))
      || (reminder.nextAttemptAt && !Number.isFinite(Date.parse(reminder.nextAttemptAt)))) {
      throw new TypeError('hay un recordatorio inválido');
    }
    ids.add(reminder.id);
  }
}

function parseReminderRequest(body, now = Date.now()) {
  const match = String(body || '').trim().match(/^!recordatorio\s+(\d{1,5})\s*(s|segundos?|m|minutos?|h|horas?|d|d[ií]as?)\s+([\s\S]+)$/i);
  if (!match) return { error: 'Uso: !recordatorio <tiempo> <aviso>. Ejemplos: !recordatorio 10m tomar agua; !recordatorio 2h iniciar reunión.' };
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier = unit.startsWith('s') ? 1000
    : unit.startsWith('m') ? 60 * 1000
      : unit.startsWith('h') ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const delayMs = value * multiplier;
  const text = match[3].trim();
  if (!Number.isSafeInteger(delayMs) || delayMs < 1000 || delayMs > MAX_DELAY_MS) {
    return { error: 'El tiempo debe ser de al menos 1 segundo y no puede superar 365 días.' };
  }
  if (!text || text.length > MAX_MESSAGE_LENGTH) return { error: `El aviso debe tener entre 1 y ${MAX_MESSAGE_LENGTH} caracteres.` };
  return { text, delayMs, dueAt: new Date(now + delayMs).toISOString() };
}

function createReminderService(options = {}) {
  const directory = options.directory || path.join(__dirname, '..', 'data');
  const store = createStore(options.fileName || 'reminders.json', { reminders: [] }, {
    directory,
    validate: validateState,
  });
  const now = options.now || Date.now;
  const setTimeoutFn = options.setTimeout || setTimeout;
  const clearTimeoutFn = options.clearTimeout || clearTimeout;
  const logger = options.logger || loggerDefault;
  let sock = null;
  let timer = null;
  let processing = false;

  function arm() {
    if (timer) clearTimeoutFn(timer);
    timer = null;
    if (!sock || processing || !store.data.reminders.length) return;
    const earliest = Math.min(...store.data.reminders.map((item) => Date.parse(item.nextAttemptAt || item.dueAt)));
    const delay = Math.max(0, earliest - now());
    timer = setTimeoutFn(() => { timer = null; void processDue(); }, Math.min(delay, 0x7fffffff));
    timer?.unref?.();
  }

  function add({ chatJid, userJid, text, dueAt }) {
    if (!isJid(chatJid) || !isJid(userJid)) throw new Error('No pude identificar el chat o a la persona que pidió el recordatorio.');
    if (store.data.reminders.length >= MAX_REMINDERS) throw new Error('Se alcanzó el máximo de recordatorios pendientes del bot.');
    const activeByUser = store.data.reminders.filter((item) => item.userJid === userJid).length;
    if (activeByUser >= MAX_PER_USER) throw new Error(`Cada persona puede tener hasta ${MAX_PER_USER} recordatorios pendientes.`);
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_MESSAGE_LENGTH || !Number.isFinite(Date.parse(dueAt))) {
      throw new Error('El aviso o la fecha del recordatorio no son válidos.');
    }
    const reminder = {
      id: crypto.randomUUID(), chatJid, userJid, text: text.trim(),
      dueAt: new Date(Date.parse(dueAt)).toISOString(),
    };
    store.data.reminders.push(reminder);
    try { store.save(); }
    catch (error) { store.data.reminders.pop(); throw error; }
    arm();
    return { ...reminder };
  }

  function cancel({ id, chatJid, userJid }) {
    const prefix = String(id || '').trim().toLowerCase();
    const index = store.data.reminders.findIndex((item) => item.id.startsWith(prefix)
      && item.chatJid === chatJid && item.userJid === userJid);
    if (index < 0) return false;
    const [removed] = store.data.reminders.splice(index, 1);
    try { store.save(); }
    catch (error) { store.data.reminders.splice(index, 0, removed); throw error; }
    arm();
    return true;
  }

  function list({ chatJid, userJid }) {
    return store.data.reminders
      .filter((item) => item.chatJid === chatJid && item.userJid === userJid)
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
      .map((item) => ({ ...item }));
  }

  async function processDue() {
    if (!sock || processing) return;
    processing = true;
    try {
      const due = store.data.reminders
        .filter((item) => Date.parse(item.nextAttemptAt || item.dueAt) <= now())
        .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
      for (const reminder of due) {
        try {
          await sock.sendMessage(reminder.chatJid, { text: `*[BOT]* Recordatorio: ${reminder.text}` });
          store.data.reminders = store.data.reminders.filter((item) => item.id !== reminder.id);
          store.save();
        } catch (error) {
          const current = store.data.reminders.find((item) => item.id === reminder.id);
          if (current) current.nextAttemptAt = new Date(now() + RETRY_DELAY_MS).toISOString();
          try { store.save(); } catch (saveError) { logger.warn(`No se guardó el reintento del recordatorio: ${saveError.message}`); }
          logger.warn(`No se pudo entregar el recordatorio ${reminder.id}: ${error?.message || error}`);
        }
      }
    } finally {
      processing = false;
      arm();
    }
  }

  function setSocket(nextSock) {
    sock = nextSock || null;
    arm();
    if (sock) void processDue();
  }

  return { add, cancel, list, setSocket, processDue, get reminders() { return store.data.reminders.map((item) => ({ ...item })); } };
}

const reminderService = createReminderService();

module.exports = {
  MAX_REMINDERS,
  MAX_PER_USER,
  MAX_MESSAGE_LENGTH,
  MAX_DELAY_MS,
  parseReminderRequest,
  createReminderService,
  reminderService,
  validateState,
  isJid,
};
