'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadSettings } = require('../config/settings');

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
