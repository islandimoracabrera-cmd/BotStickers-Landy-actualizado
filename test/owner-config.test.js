'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadSaved } = require('../config/owner');

test('la lista de dueños ausente es una instalación nueva', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-config-'));
  try {
    assert.deepEqual(loadSaved(path.join(dir, 'missing.json')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('la lista de dueños corrupta o con tipos/rangos inválidos falla cerrada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-config-'));
  const file = path.join(dir, 'owners.json');
  try {
    fs.writeFileSync(file, '{');
    assert.throws(() => loadSaved(file), /JSON válido/);
    fs.writeFileSync(file, '{"owner":"12345678"}');
    assert.throws(() => loadSaved(file), /lista de números/);
    fs.writeFileSync(file, '["12", "no es número"]');
    assert.throws(() => loadSaved(file), /número inválido/);
    fs.writeFileSync(file, '["+50212345678", "50212345678"]');
    assert.deepEqual(loadSaved(file), ['50212345678']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
