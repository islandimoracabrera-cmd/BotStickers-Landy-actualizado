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

function sessionLicenseError(code, message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code });
}

function createSessionLicenseStore(file = SESSION_LICENSE_FILE) {
  function read() {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw sessionLicenseError('SESSION_LICENSE_READ', `No se pudo leer la licencia de sesión: ${error.message}`, error);
    }
    let data;
    try { data = JSON.parse(raw); }
    catch (error) {
      throw sessionLicenseError('SESSION_LICENSE_CORRUPT', `El archivo de licencia no contiene JSON válido: ${error.message}`, error);
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw sessionLicenseError('SESSION_LICENSE_INVALID', 'El archivo de licencia debe ser un objeto JSON.');
    }
    let days;
    try { days = validateSessionDays(data.days); }
    catch (error) {
      throw sessionLicenseError('SESSION_LICENSE_INVALID', `La licencia tiene un plazo inválido: ${error.message}`, error);
    }
    if (data.startedAt === null && data.expiresAt === null) return createSessionLicense(days);
    if (data.startedAt == null || data.expiresAt == null) {
      throw sessionLicenseError('SESSION_LICENSE_INVALID', 'La licencia debe tener ambas fechas activas o ninguna.');
    }
    let active;
    try { active = createSessionLicense(days, data.startedAt); }
    catch (error) {
      throw sessionLicenseError('SESSION_LICENSE_INVALID', `La fecha de inicio de la licencia es inválida: ${error.message}`, error);
    }
    if (Number(data.expiresAt) !== active.expiresAt) {
      throw sessionLicenseError('SESSION_LICENSE_INVALID', 'La fecha de vencimiento no coincide con la duración guardada.');
    }
    return active;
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
  sessionLicenseError,
  readSessionLicense: defaultStore.read,
  setSessionDays: defaultStore.setDays,
  activateSessionLicense: defaultStore.activate,
  clearSessionLicense: defaultStore.clear,
};
