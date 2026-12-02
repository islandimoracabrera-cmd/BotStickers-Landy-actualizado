'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeJid } = require('../utils/jid');

test('quita el device id sin crear dobles @ y normaliza el dominio', () => {
  assert.equal(normalizeJid('50211111111:9@s.whatsapp.net'), '50211111111@s.whatsapp.net');
  assert.equal(normalizeJid('777:2@LID'), '777@lid');
  assert.equal(normalizeJid('50211111111@s.whatsapp.net'), '50211111111@s.whatsapp.net');
  assert.equal(normalizeJid(null), '');
});
