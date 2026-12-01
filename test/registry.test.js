'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldRequestPairingCode, normalizePairingCode } = require('../utils/pairing');

const PLUGINS = ['stickers', 'toimg', 'tomp4', 'namesticker', 'recortar', 'owner', 'extra'];

test('todos los plugins tienen comando, handler y aliases únicos', () => {
  const commands = new Map();
  for (const name of PLUGINS) {
    const plugin = require(`../plugins/${name}`);
    assert.match(plugin.command, /^![^\s]+$/, `${name} debe tener un comando ! válido`);
    assert.equal(typeof plugin.handler, 'function', `${name} debe exportar handler`);
    for (const command of [plugin.command, ...(plugin.aliases || [])]) {
      assert.match(command, /^![^\s]+$/, `${name} contiene alias inválido: ${command}`);
      assert.equal(commands.has(command), false, `alias duplicado: ${command}`);
      commands.set(command, name);
    }
  }
  assert.equal(commands.size, 89);
});

test('los aliases antiguos con # no están registrados', () => {
  const commands = new Set();
  for (const name of PLUGINS) {
    const plugin = require(`../plugins/${name}`);
    for (const command of [plugin.command, ...(plugin.aliases || [])]) commands.add(command);
  }
  for (const command of commands) assert.equal(command.startsWith('#'), false, command);
});

test('el código solo se pide cuando Baileys ya entregó el evento QR', () => {
  const state = { linked: false, phoneNumber: '50212345678', requested: false };
  assert.equal(shouldRequestPairingCode({ ...state, qr: undefined }), false);
  assert.equal(shouldRequestPairingCode({ ...state, qr: 'qr-payload' }), true);
  assert.equal(shouldRequestPairingCode({ ...state, linked: true, qr: 'qr-payload' }), false);
  assert.equal(shouldRequestPairingCode({ ...state, requested: true, qr: 'qr-payload' }), false);
  assert.equal(shouldRequestPairingCode({ ...state, phoneNumber: '', qr: 'qr-payload' }), false);
});

test('normaliza el código de vinculación y rechaza longitudes incorrectas', () => {
  assert.equal(normalizePairingCode('abcd-1234'), 'ABCD1234');
  assert.throws(() => normalizePairingCode('12345'), /longitud inesperada/);
});
