'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  MIN_SESSION_DAYS,
  MAX_SESSION_DAYS,
  DAY_MS,
  validateSessionDays,
  createSessionLicense,
  isSessionExpired,
  createSessionLicenseStore,
} = require('../config/sessionLicense');

test('valida días enteros inclusivos entre 10 y 1000', () => {
  assert.equal(MIN_SESSION_DAYS, 10);
  assert.equal(MAX_SESSION_DAYS, 1000);
  assert.equal(validateSessionDays('10'), 10);
  assert.equal(validateSessionDays(1000), 1000);
  for (const value of [9, 1001, 10.5, '', '10d', NaN]) {
    assert.throws(() => validateSessionDays(value), RangeError);
  }
});

test('inicia la vigencia al conectarse y vence justo al llegar la fecha límite', () => {
  const startedAt = 1_800_000_000_000;
  const license = createSessionLicense(10, startedAt);
  assert.equal(license.expiresAt, startedAt + 10 * DAY_MS);
  assert.equal(isSessionExpired(license, license.expiresAt - 1), false);
  assert.equal(isSessionExpired(license, license.expiresAt), true);
  assert.equal(isSessionExpired(createSessionLicense(30), startedAt), false);
});

test('guarda los días pendientes y conserva la fecha de inicio al reiniciar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-session-license-'));
  const file = path.join(dir, 'config', 'session-license.json');
  const store = createSessionLicenseStore(file);
  try {
    assert.deepEqual(store.setDays(21), { days: 21, startedAt: null, expiresAt: null });
    assert.equal(store.read().days, 21);
    const active = store.activate(1_800_000_000_000);
    assert.equal(active.expiresAt, 1_800_000_000_000 + 21 * DAY_MS);
    assert.deepEqual(createSessionLicenseStore(file).read(), active);
    store.clear();
    assert.equal(store.read(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
