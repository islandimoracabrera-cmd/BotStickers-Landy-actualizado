'use strict';

const fs = require('fs');
const path = require('path');

const MIN_SESSION_DAYS = 10;
const MAX_SESSION_DAYS = 1000;
const DEFAULT_SESSION_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_LICENSE_FILE = path.join(__dirname, 'session-license.json');

function validateSessionDays(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) throw new RangeError('Los días deben ser un número entero.');
  const days = Number(text);
  if (!Number.isSafeInteger(days) || days < MIN_SESSION_DAYS || days > MAX_SESSION_DAYS) {
    throw new RangeError(`El tiempo debe estar entre ${MIN_SESSION_DAYS} y ${MAX_SESSION_DAYS} días.`);
  }
  return days;
}

function createSessionLicense(days, startedAt = null) {
  const validDays = validateSessionDays(days);
  if (startedAt === null) return { days: validDays, startedAt: null, expiresAt: null };
  const start = Number(startedAt);
  if (!Number.isFinite(start) || start <= 0) throw new RangeError('Fecha de inicio de sesión inválida.');
  return { days: validDays, startedAt: start, expiresAt: start + validDays * DAY_MS };
}

function isSessionExpired(license, now = Date.now()) {
  return license?.expiresAt != null && Number.isFinite(Number(license.expiresAt)) && Number(now) >= Number(license.expiresAt);
}

function createSessionLicenseStore(file = SESSION_LICENSE_FILE) {
  function read() {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const days = validateSessionDays(data?.days);
      if (data.startedAt == null && data.expiresAt == null) return createSessionLicense(days);
      return createSessionLicense(days, data.startedAt);
    } catch {
      return null;
    }
  }

  function write(record) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(record, null, 2), { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch (error) {
      try { fs.unlinkSync(temp); } catch {}
      throw error;
    }
  }

  function setDays(days) {
    const record = createSessionLicense(days);
    write(record);
    return record;
  }

  function activate(now = Date.now()) {
    const current = read();
    if (!current) return null;
    if (current.startedAt !== null) return current;
    const active = createSessionLicense(current.days, now);
    write(active);
    return active;
  }

  function clear() {
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  return { read, setDays, activate, clear };
}

const defaultStore = createSessionLicenseStore();

module.exports = {
  MIN_SESSION_DAYS,
  MAX_SESSION_DAYS,
  DEFAULT_SESSION_DAYS,
  DAY_MS,
  SESSION_LICENSE_FILE,
  validateSessionDays,
  createSessionLicense,
  isSessionExpired,
  createSessionLicenseStore,
  readSessionLicense: defaultStore.read,
  setSessionDays: defaultStore.setDays,
  activateSessionLicense: defaultStore.activate,
  clearSessionLicense: defaultStore.clear,
};
