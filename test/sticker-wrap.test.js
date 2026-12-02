'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { wrapText } = require('../plugins/stickers');

test('wrapText conserva palabras largas completas y respeta el límite por línea', () => {
  const input = 'ABCDEFGHIJKLMN supercalifragilistico';
  const lines = wrapText(input);
  assert.equal(lines.join(''), 'ABCDEFGHIJKLMNsupercalifragilistico');
  assert.ok(lines.every((line) => Array.from(line).length <= 13));
});

test('wrapText conserva símbolos Unicode sin cortar surrogate pairs', () => {
  const input = '😀'.repeat(15);
  const lines = wrapText(input);
  assert.equal(lines.join(''), input);
  assert.ok(lines.every((line) => Array.from(line).length <= 13));
});
