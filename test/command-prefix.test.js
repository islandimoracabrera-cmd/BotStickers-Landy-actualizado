'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCommandSpacing } = require('../utils/commandPrefix');

test('quita el espacio entre ! o # y el nombre del comando', () => {
  const examples = [
    ['! agregar +5311111111', '!agregar +5311111111'],
    ['!  sacar @usuario', '!sacar @usuario'],
    ['# cm1', '#cm1'],
    ['!agregar +5311111111', '!agregar +5311111111'],
    ['!comandos', '!comandos'],
  ];
  for (const [input, expected] of examples) {
    assert.equal(normalizeCommandSpacing(input), expected, input);
  }
});

test('no toca mensajes que no empiecen con ! o # seguido de espacio', () => {
  for (const input of ['hola a todos', '! ', '!', 'texto con ! en medio', '']) {
    assert.equal(normalizeCommandSpacing(input), input);
  }
});

test('ignora valores que no son string', () => {
  assert.equal(normalizeCommandSpacing(null), null);
  assert.equal(normalizeCommandSpacing(undefined), undefined);
});
