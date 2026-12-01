'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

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
