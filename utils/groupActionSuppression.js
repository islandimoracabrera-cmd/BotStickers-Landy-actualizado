'use strict';

const { normalizeJid } = require('./jid');

const pending = new Map();
const DEFAULT_TTL_MS = 30 * 1000;

function suppressionKey(groupJid, participantJid, action) {
  if (!groupJid || !participantJid || !action) return null;
  return `${normalizeJid(groupJid)}|${normalizeJid(participantJid)}|${action}`;
}

function suppressGroupAction(groupJid, participantJid, action, ttlMs = DEFAULT_TTL_MS) {
  const key = suppressionKey(groupJid, participantJid, action);
  if (!key) return false;
  const now = Date.now();
  for (const [pendingKey, expiresAt] of pending) {
    if (expiresAt <= now) pending.delete(pendingKey);
  }
  pending.set(key, now + Math.max(0, Number(ttlMs) || 0));
  return true;
}

function clearSuppressedGroupAction(groupJid, participantJid, action) {
  const key = suppressionKey(groupJid, participantJid, action);
  if (!key) return false;
  return pending.delete(key);
}

function consumeSuppressedGroupAction(groupJid, participantJid, action) {
  const key = suppressionKey(groupJid, participantJid, action);
  if (!key) return false;
  const expiresAt = pending.get(key);
  if (!expiresAt) return false;
  pending.delete(key);
  return expiresAt > Date.now();
}

module.exports = { suppressGroupAction, clearSuppressedGroupAction, consumeSuppressedGroupAction };
