'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../utils/jsonStore');
const { validateBotData } = require('../plugins/extra');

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

test('aplica el validador específico al estado ya combinado con defaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-store-'));
  try {
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ chat: null }));
    assert.throws(() => createStore('state.json', { chat: {}, rpg: {} }, {
      directory: dir,
      validate(data) {
        if (!data.chat || typeof data.chat !== 'object' || Array.isArray(data.chat)) {
          throw new TypeError('chat debe ser objeto');
        }
      },
    }), /chat debe ser objeto/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rechaza nodos anidados inválidos en chat y RPG', () => {
  assert.doesNotThrow(() => validateBotData({ chat: { 'x@g.us': {} }, rpg: { '1@s.whatsapp.net': { inventory: [] } } }));
  for (const invalid of [
    { chat: null, rpg: {} },
    { chat: { 'x@g.us': null }, rpg: {} },
    { chat: {}, rpg: { '1@s.whatsapp.net': null } },
    { chat: {}, rpg: { '1@s.whatsapp.net': { inventory: {} } } },
  ]) assert.throws(() => validateBotData(invalid), TypeError);
});

test('el estado por defecto de una secundaria queda en su carpeta privada', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-store-account-'));
  const previous = process.env.BOT_MANAGED_ACCOUNT_ID;
  process.env.BOT_MANAGED_ACCOUNT_ID = 'abcdef12';
  try {
    const store = createStore('state.json', { chat: {} }, { rootDir });
    assert.equal(store.file, path.join(rootDir, 'data', 'multi-accounts', 'abcdef12', 'data', 'state.json'));
    store.data.chat.example = true;
    store.save();
    assert.equal(fs.existsSync(store.file), true);
  } finally {
    if (previous === undefined) delete process.env.BOT_MANAGED_ACCOUNT_ID;
    else process.env.BOT_MANAGED_ACCOUNT_ID = previous;
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
