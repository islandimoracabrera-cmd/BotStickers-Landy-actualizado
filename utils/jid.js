'use strict';

function normalizeJid(jid) {
  return String(jid || '').replace(/:\d+(?=@)/, '').toLowerCase();
}

module.exports = { normalizeJid };
