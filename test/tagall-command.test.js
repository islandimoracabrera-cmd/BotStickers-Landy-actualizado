'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTagallCommand } = require('../utils/tagallCommand');

test('normaliza !tagall al principio, en medio o al final y conserva el aviso', () => {
  const examples = [
    ['!tagall aviso para todos', '!tagall aviso para todos'],
    ['aviso para todos !tagall', '!tagall aviso para todos'],
    ['Hola !tagall por favor lean esto', '!tagall Hola por favor lean esto'],
    ['Aviso general !TAGALL.', '!tagall Aviso general'],
  ];
  for (const [input, expected] of examples) {
    assert.equal(normalizeTagallCommand(input), expected, input);
  }
});

test('solo detecta el comando completo y devuelve null si no aparece', () => {
  for (const input of ['tagall por favor', 'hola!tagall', '!tagallery', '!tagall5']) {
    assert.equal(normalizeTagallCommand(input), null, input);
  }
  assert.equal(normalizeTagallCommand('mensaje (!tagall) ahora'), '!tagall mensaje ahora');
  assert.equal(normalizeTagallCommand(null), null);
});
