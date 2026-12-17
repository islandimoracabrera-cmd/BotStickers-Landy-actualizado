'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { getCommandCatalog, formatCommandCatalog } = require('../utils/commandCatalog');

const pluginNames = ['stickers', 'toimg', 'tomp4', 'namesticker', 'recortar', 'owner', 'extra', 'tiktokDelivery', 'engagement', 'multiAccount', 'channels'];

test('el catálogo coincide con todos los comandos y aliases registrados por los plugins', () => {
  const expected = new Set();
  for (const name of pluginNames) {
    const plugin = require(path.join('..', 'plugins', name));
    expected.add(plugin.command);
    for (const alias of plugin.aliases || []) expected.add(alias);
  }
  const catalog = getCommandCatalog();
  assert.equal(catalog.length, expected.size);
  assert.deepEqual(new Set(catalog.map(({ command }) => command)), expected);
  assert.ok(catalog.some(({ command, access }) => command === '!sacar' && access === 'owner'));
  assert.ok(catalog.some(({ command, access, permission }) => command === '!cuentas' && access === 'owner' && permission === 'owner'));
  assert.ok(catalog.some(({ command, access, permission }) => command === '!cuenta' && access === 'owner' && permission === 'owner'));
  assert.ok(catalog.some(({ command, access }) => command === '!acertijo' && access === 'public'));
  assert.ok(catalog.some(({ command, access }) => command === '!cn' && access === 'public'));
  assert.ok(catalog.some(({ command, access, permission }) => command === '!cns' && access === 'owner' && permission === 'owner'));
  assert.ok(catalog.some(({ command, access, permission }) => command === '!registrarcanal' && access === 'owner' && permission === 'owner'));
  assert.ok(catalog.some(({ command, access, permission }) => command === '!confirmar' && access === 'public' && permission === 'groupAction'));
  assert.ok(catalog.some(({ command, permission }) => command === '!cancelarconfirmacion' && permission === 'groupAction'));
});

test('las versiones española e inglesa contienen todos los comandos y marcan los restringidos', () => {
  const es = formatCommandCatalog('es');
  const en = formatCommandCatalog('en');
  for (const { command } of getCommandCatalog()) {
    assert.ok(es.includes(command), `menú español omite ${command}`);
    assert.ok(en.includes(command), `menú inglés omite ${command}`);
  }
  assert.match(es, /Solo dueño/);
  assert.match(es, /solo quien inició la acción/);
  assert.match(en, /Owner only/);
  assert.match(en, /action initiator only/);
  assert.match(es, /│ ✦ ![^\n]+\n│   < · · · · · · · · >\n│ ✦ !/);
  assert.match(en, /│ ✦ ![^\n]+\n│   < · · · · · · · · >\n│ ✦ !/);
  assert.equal(es.includes('  !'), false, 'los comandos ya no deben amontonarse en una misma línea');
  assert.equal(en.includes('  !'), false, 'commands should not be crowded on the same line');
});
