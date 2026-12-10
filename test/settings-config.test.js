'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadSettings, getSetting, setSetting, isChatAllowed } = require('../config/settings');

test('usa defaults solo si el archivo de ajustes todavía no existe', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-config-'));
  try {
    const settings = loadSettings(path.join(dir, 'settings.json'));
    assert.equal(settings.groups, true);
    assert.deepEqual(settings.allowedGroups, []);
    assert.deepEqual(settings.dailyGreetingGroups, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('solo funcionan los grupos autorizados y el interruptor global también se respeta', () => {
  const previousGroups = getSetting('groups');
  const previousAllowedGroups = getSetting('allowedGroups');
  try {
    setSetting('allowedGroups', ['grupo-uno@g.us', 'grupo-dos@g.us']);
    setSetting('groups', true);
    assert.equal(isChatAllowed(true, 'grupo-uno@g.us'), true);
    assert.equal(isChatAllowed(true, 'grupo-dos@g.us'), true);
    assert.equal(isChatAllowed(true, 'grupo-cien@g.us'), false);
    assert.equal(isChatAllowed(false, 'persona@s.whatsapp.net'), true);
    setSetting('groups', false);
    assert.equal(isChatAllowed(true, 'grupo-uno@g.us'), false);
  } finally {
    setSetting('groups', previousGroups);
    setSetting('allowedGroups', previousAllowedGroups);
  }
});

test('no oculta JSON corrupto ni estructuras de ajustes inválidas', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-config-'));
  const file = path.join(dir, 'settings.json');
  try {
    fs.writeFileSync(file, '{');
    assert.throws(() => loadSettings(file), /JSON válido/);
    fs.writeFileSync(file, '[]');
    assert.throws(() => loadSettings(file), /objeto JSON/);
    fs.writeFileSync(file, JSON.stringify({ allowedGroups: 'no-es-lista' }));
    assert.throws(() => loadSettings(file), /allowedGroups/);
    fs.writeFileSync(file, JSON.stringify({ allowedGroups: [null] }));
    assert.throws(() => loadSettings(file), /JID de grupo/);
    fs.writeFileSync(file, JSON.stringify({ newWelcomeGroups: { '123@g.us': 'on' } }));
    assert.throws(() => loadSettings(file), /valores booleanos/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rechaza tipos inválidos en interruptores de seguridad y disponibilidad', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-config-'));
  const file = path.join(dir, 'settings.json');
  try {
    for (const name of ['groups', 'private', 'rateLimit', 'messageLimitEnabled']) {
      fs.writeFileSync(file, JSON.stringify({ [name]: 'false' }));
      assert.throws(() => loadSettings(file), new RegExp(`${name} debe ser booleano`));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
