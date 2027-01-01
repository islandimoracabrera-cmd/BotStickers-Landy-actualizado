'use strict';

const { normalizeJid } = require('./jid');

const RECEIPT_TTL_MS = 10 * 60 * 1000;
const MAX_TRACKED_MESSAGES = 2000;

function receiptMessageId(key) {
  if (!key?.remoteJid || !key?.id) return null;
  return `${key.remoteJid}:${key.id}`;
}

function createGroupReceiptTracker({ now = Date.now, ttlMs = RECEIPT_TTL_MS, maxMessages = MAX_TRACKED_MESSAGES } = {}) {
  // entry.users: Map<jid normalizado, 'delivered' | 'read'>. Una vez que un
  // usuario pasa a 'read' (leyó el mensaje) ya no se vuelve a bajar a
  // 'delivered' aunque llegue otro recibo de entrega atrasado.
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
    if (!messages.has(id)) messages.set(id, { users: new Map(), at: now() });
    prune();
  }

  function rememberUpdates(updates) {
    prune();
    for (const update of updates || []) {
      const key = update?.key;
      if (!String(key?.remoteJid || '').endsWith('@g.us')) continue;
      const id = receiptMessageId(key);
      const receipt = update?.receipt || {};
      const users = [receipt.userJid, receipt.userPn, receipt.userLid]
        .filter((user) => typeof user === 'string' && user);
      if (!id || !users.length) continue;
      // readTimestamp/playedTimestamp implican que ya lo vio; receiptTimestamp
      // (o la sola presencia del recibo) significa que solo le llegó.
      const state = (receipt.readTimestamp || receipt.playedTimestamp) ? 'read' : 'delivered';
      let entry = messages.get(id);
      if (!entry) {
        entry = { users: new Map(), at: now() };
        messages.set(id, entry);
      }
      for (const rawUser of users) {
        const user = normalizeJid(rawUser);
        if (state === 'read' || entry.users.get(user) !== 'read') entry.users.set(user, state);
      }
      entry.at = now();
    }
    prune();
  }

  // { delivered, read, total }: delivered = solo les llegó (no leído),
  // read = lo leyeron, total = delivered + read (alcanzados de alguna forma).
  // exclude: las identidades del propio bot, que no cuentan como integrantes.
  function counts(key, exclude = []) {
    const own = new Set(exclude.filter(Boolean).map(normalizeJid));
    prune();
    const id = receiptMessageId(key);
    const entry = id ? messages.get(id) : null;
    if (!entry) return { delivered: 0, read: 0, total: 0 };
    let delivered = 0;
    let read = 0;
    for (const [user, state] of entry.users) {
      if (own.has(user)) continue;
     
      if (state === 'read') read += 1; else delivered += 1;
    }
    return { delivered, read, total: delivered + read };
  }

  function count(key) {
    return counts(key).total;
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

  return { rememberSent, rememberUpdates, count, counts, hasReceipt, size: () => messages.size };
}

// En grupos, WhatsApp también agrupa los avisos de varias personas en un solo
// <receipt><participants>…</participants></receipt>. La versión de Baileys
// instalada los descarta, así que se leen aquí directamente.
function parseAggregatedReceipt(node) {
  const remoteJid = String(node?.attrs?.from || '');
  if (!remoteJid.endsWith('@g.us') || !Array.isArray(node.content)) return [];
  const group = node.content.find((child) => child?.tag === 'participants');
  if (!group || !Array.isArray(group.content)) return [];
  const byMessage = group.attrs?.message_id !== undefined;
  const id = group.attrs?.message_id ?? group.attrs?.key;
  if (!id) return [];
  const updates = [];
  for (const child of group.content) {
    if (child?.tag !== 'user' || !child.attrs?.jid) continue;
    const type = byMessage ? child.attrs.type : node.attrs.type;
    let field;
    if (type === undefined) field = 'receiptTimestamp';
    else if (type === 'read' || type === 'read-self') field = 'readTimestamp';
    else if (type === 'played') field = 'playedTimestamp';
    const timestamp = Number(child.attrs.t);
    if (!field || !(timestamp > 0)) continue;
    updates.push({ key: { remoteJid, id, fromMe: true }, receipt: { userJid: child.attrs.jid, [field]: timestamp } });
  }
  return updates;
}

module.exports = {
  parseAggregatedReceipt, createGroupReceiptTracker, receiptMessageId, RECEIPT_TTL_MS, MAX_TRACKED_MESSAGES };
