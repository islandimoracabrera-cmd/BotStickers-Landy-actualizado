'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateDays, normalizePanelUrl, isBotProcessCommand } = require('../panel-agent');

test('la validación de plazo acepta solo enteros permitidos por el bot', () => {
  assert.equal(validateDays(1), 1);
  assert.equal(validateDays(2000), 2000);
  for (const value of [0, 2001, 1.5, NaN, Infinity]) {
    assert.throws(() => validateDays(value), RangeError);
  }
});

test('el agente exige HTTPS fuera de localhost y descarta parámetros de URL', () => {
  assert.equal(normalizePanelUrl('https://panel.example/control/'), 'https://panel.example');
  assert.equal(normalizePanelUrl('http://localhost:3000'), 'http://localhost:3000');
  assert.throws(() => normalizePanelUrl('http://panel.example'));
  assert.throws(() => normalizePanelUrl('https://user:pass@panel.example'));
  assert.throws(() => normalizePanelUrl('https://panel.example?token=x'));
});

test('el detector de procesos reconoce el bot y excluye el agente de control', () => {
  assert.equal(isBotProcessCommand('bash start.sh'), true);
  assert.equal(isBotProcessCommand('node index.js'), true);
  assert.equal(isBotProcessCommand('node panel-agent.js'), false);
  assert.equal(isBotProcessCommand('node unrelated.js'), false);
});
