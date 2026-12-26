'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { loadSettings, getSetting, setSetting, isChatAllowed, mergeSettings } = require('../config/settings');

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

test('combina cambios independientes hechos desde snapshots de ajustes distintos', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-merge-'));
  try {
    const base = loadSettings(path.join(dir, 'missing-settings.json'));
    const requestA = { ...base, groups: false };
    const currentAfterA = mergeSettings(base, requestA, base);
    const requestB = {
      ...base,
      allowedGroups: ['grupo-nuevo@g.us'],
      dailyGreetingGroups: { 'grupo-nuevo@g.us': true },
    };
    const combined = mergeSettings(base, requestB, currentAfterA);
    assert.equal(combined.groups, false);
    assert.deepEqual(combined.allowedGroups, ['grupo-nuevo@g.us']);
    assert.deepEqual(combined.dailyGreetingGroups, { 'grupo-nuevo@g.us': true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('serializa guardados concurrentes de procesos con snapshots inicialmente iguales', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-concurrent-'));
  const configDir = path.join(dir, 'config');
  fs.mkdirSync(configDir);
  const modulePath = path.join(configDir, 'settings.js');
  const settingsFile = path.join(configDir, 'settings.json');
  fs.copyFileSync(require.resolve('../config/settings'), modulePath);
  fs.writeFileSync(settingsFile, JSON.stringify(loadSettings(path.join(dir, 'missing-settings.json'))));
  const goFile = path.join(dir, 'go');
  const worker = [
    "const fs = require('fs');",
    'const settings = require(process.argv[1]);',
    'const key = process.argv[2];',
    'const readyFile = process.argv[3];',
    'const goFile = process.argv[4];',
    "const groups = settings.getSetting('newWelcomeGroups');",
    'groups[key] = true;',
    "fs.writeFileSync(readyFile, 'ready');",
    'while (!fs.existsSync(goFile)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);',
    "settings.setSetting('newWelcomeGroups', groups);",
  ].join('\n');
  const keys = ['120363000000000001@g.us', '120363000000000002@g.us'];
  const children = keys.map((key, index) => spawn(process.execPath, [
    '-e', worker, modulePath, key, path.join(dir, `ready-${index}`), goFile,
  ], { stdio: 'ignore' }));
  t.after(() => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const deadline = Date.now() + 10_000;
  while (keys.some((_, index) => !fs.existsSync(path.join(dir, `ready-${index}`)))) {
    assert.ok(Date.now() < deadline, 'los procesos secundarios deben capturar su snapshot antes del límite');
    for (const child of children) assert.notEqual(child.exitCode, 1, 'el proceso secundario no debe fallar antes de estar listo');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  fs.writeFileSync(goFile, 'go');
  await Promise.all(children.map((child) => new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Proceso secundario terminó con código ${code}.`)));
  })));

  const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  for (const key of keys) assert.equal(saved.newWelcomeGroups[key], true);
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
