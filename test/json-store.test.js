'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../utils/jsonStore');

test('inicializa un store nuevo con defaults y persiste mediante archivo temporal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-store-'));
  try {
    const store = createStore('state.json', { chat: {} }, { directory: dir });
    assert.deepEqual(store.data, { chat: {} });
    store.data.chat.group = { enabled: true };
    store.save();
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), { chat: { group: { enabled: true } } });
    assert.equal(fs.statSync(path.join(dir, 'state.json')).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('un estado JSON corrupto o no-objeto no se interpreta silenciosamente como defaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-store-'));
  const file = path.join(dir, 'state.json');
  try {
    fs.writeFileSync(file, '{');
    assert.throws(() => createStore('state.json', { chat: {} }, { directory: dir }), /No se pudo cargar el estado/);
    fs.writeFileSync(file, '[]');
    assert.throws(() => createStore('state.json', {}, { directory: dir }), /estado debe ser un objeto/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
