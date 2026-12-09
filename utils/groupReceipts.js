'use strict';

const { normalizeJid } = require('./jid');

const RECEIPT_TTL_MS = 10 * 60 * 1000;
const MAX_TRACKED_MESSAGES = 2000;

function receiptMessageId(key) {
  if (!key?.remoteJid || !key?.id) return null;
  return `${key.remoteJid}:${key.id}`;
}

function createGroupReceiptTracker({ now = Date.now, ttlMs = RECEIPT_TTL_MS, maxMessages = MAX_TRACKED_MESSAGES } = {}) {
  const messages = new Map();

  function prune() {
    const cutoff = now() - ttlMs;
    for (const [id, entry] of messages) {
      if (entry.at < cutoff) messages.delete(id);
    }
    while (messages.size > maxMessages) messages.delete(messages.keys().next().value);
  }

  function rememberSent(key) {
    const id = receiptMessageId(key);
    if (!id || !String(key.remoteJid).endsWith('@g.us')) return;
    prune();
    if (!messages.has(id)) messages.set(id, { users: new Set(), at: now() });
    prune();
  }

  function rememberUpdates(updates) {
    prune();
    for (const update of updates || []) {
      const key = update?.key;
      if (!String(key?.remoteJid || '').endsWith('@g.us')) continue;
      const id = receiptMessageId(key);
      const users = [update?.receipt?.userJid, update?.receipt?.userPn, update?.receipt?.userLid]
        .filter((user) => typeof user === 'string' && user);
      if (!id || !users.length) continue;
      let entry = messages.get(id);
      if (!entry) {
        entry = { users: new Set(), at: now() };
        messages.set(id, entry);
      }
      for (const user of users) entry.users.add(normalizeJid(user));
      entry.at = now();
    }
    prune();
  }

  function count(key) {
    prune();
    const id = receiptMessageId(key);
    return id ? (messages.get(id)?.users.size || 0) : 0;
  }

  function hasReceipt(key, users) {
    prune();
    const id = receiptMessageId(key);
    const entry = id ? messages.get(id) : null;
    const candidates = (Array.isArray(users) ? users : [users])
      .filter((user) => typeof user === 'string' && user)
      .map(normalizeJid);
    return !!entry && candidates.some((user) => entry.users.has(user));
  }

  return { rememberSent, rememberUpdates, count, hasReceipt, size: () => messages.size };
}

module.exports = { createGroupReceiptTracker, receiptMessageId, RECEIPT_TTL_MS, MAX_TRACKED_MESSAGES };
