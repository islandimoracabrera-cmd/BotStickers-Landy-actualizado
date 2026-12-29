const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SETTINGS_FILE = path.join(__dirname, 'settings.json');
const SETTINGS_LOCK_FILE = `${SETTINGS_FILE}.lock`;
const LOCK_TIMEOUT_MS = 15000;
const STALE_EMPTY_LOCK_MS = 15000;
const DEFAULTS = {
  groups: true,
  private: true,
  rateLimit: true,
  messageLimitEnabled: true,
  stickersEnabled: true,
  downloadsEnabled: true,
  newWelcomeGroups: {},
  dailyGreetingGroups: {},
  allowedGroups: [],
  packName: null,
  packAuthor: null,
};

function validateSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('La configuración debe ser un objeto JSON.');
  for (const name of ['groups', 'private', 'rateLimit', 'messageLimitEnabled', 'stickersEnabled', 'downloadsEnabled']) {
    if (typeof value[name] !== 'boolean') throw new TypeError(`${name} debe ser booleano.`);
  }
  if (!Array.isArray(value.allowedGroups)) throw new TypeError('allowedGroups debe ser una lista.');
  if (value.allowedGroups.some((jid) => typeof jid !== 'string' || !jid.endsWith('@g.us'))) {
    throw new TypeError('Cada elemento de allowedGroups debe ser un JID de grupo.');
  }
  for (const name of ['newWelcomeGroups', 'dailyGreetingGroups']) {
    const groups = value[name];
    if (!groups || typeof groups !== 'object' || Array.isArray(groups)) throw new TypeError(`${name} debe ser un objeto.`);
    if (Object.values(groups).some((enabled) => typeof enabled !== 'boolean')) {
      throw new TypeError(`${name} solo puede contener valores booleanos.`);
    }
  }
  return value;
}

function load(file = SETTINGS_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { ...DEFAULTS, allowedGroups: [], newWelcomeGroups: {}, dailyGreetingGroups: {} };
    throw new Error(`No se pudo leer la configuración (${error.message}).`, { cause: error });
  }
  let data;
  try { data = JSON.parse(raw); }
  catch (error) { throw new Error(`La configuración no contiene JSON válido (${error.message}).`, { cause: error }); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new TypeError('La configuración debe ser un objeto JSON.');
  }
  const merged = { ...DEFAULTS, ...data };
  return validateSettings(merged);
}

const settings = load();

const clone = (value) => JSON.parse(JSON.stringify(value));
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function mergeRecordChanges(base, requested, current) {
  const merged = { ...current };
  const keys = new Set([...Object.keys(base || {}), ...Object.keys(requested || {})]);
  for (const key of keys) {
    if (sameJson(base?.[key], requested?.[key])) continue;
    if (Object.prototype.hasOwnProperty.call(requested || {}, key)) merged[key] = clone(requested[key]);
    else delete merged[key];
  }
  return merged;
}

function mergeArrayChanges(base, requested, current) {
  const baseSet = new Set(base);
  const requestedSet = new Set(requested);
  const removals = new Set(base.filter((item) => !requestedSet.has(item)));
  const additions = requested.filter((item) => !baseSet.has(item));
  const merged = current.filter((item) => !removals.has(item));
  for (const item of additions) if (!merged.includes(item)) merged.push(item);
  return merged;
}

function mergeSettings(base, requested, current) {
  validateSettings(requested);
  validateSettings(current);
  const merged = clone(current);
  const keys = new Set([...Object.keys(base), ...Object.keys(requested)]);
  for (const key of keys) {
    if (sameJson(base[key], requested[key])) continue;
    if (key === 'allowedGroups') merged[key] = mergeArrayChanges(base[key], requested[key], current[key]);
    else if (key === 'newWelcomeGroups' || key === 'dailyGreetingGroups') {
      merged[key] = mergeRecordChanges(base[key], requested[key], current[key]);
    } else if (Object.prototype.hasOwnProperty.call(requested, key)) merged[key] = clone(requested[key]);
    else delete merged[key];
  }
  return validateSettings(merged);
}

function readLockOwner(file = SETTINGS_LOCK_FILE) {
  try {
    const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Number.isInteger(owner.pid) && owner.pid > 0 && typeof owner.token === 'string') return owner;
  } catch {}
  return null;
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function pauseBriefly() {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}

function removeStaleLock(now) {
  let stat;
  try { stat = fs.statSync(SETTINGS_LOCK_FILE); }
  catch (error) { return error.code === 'ENOENT'; }

  const owner = readLockOwner();
  if (owner && isProcessAlive(owner.pid)) return false;
  if (!owner && now - stat.mtimeMs < STALE_EMPTY_LOCK_MS) return false;

  const staleFile = `${SETTINGS_LOCK_FILE}.stale-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try { fs.renameSync(SETTINGS_LOCK_FILE, staleFile); }
  catch (error) { return error.code === 'ENOENT'; }

  const movedOwner = readLockOwner(staleFile);
  if (owner && movedOwner?.pid === owner.pid && movedOwner?.token === owner.token && !isProcessAlive(movedOwner.pid)) {
    fs.unlinkSync(staleFile);
    return true;
  }
  if (!owner && !movedOwner) {
    let movedStat;
    try { movedStat = fs.statSync(staleFile); } catch { return true; }
    if (now - movedStat.mtimeMs >= STALE_EMPTY_LOCK_MS) {
      fs.unlinkSync(staleFile);
      return true;
    }
  }

  try { fs.renameSync(staleFile, SETTINGS_LOCK_FILE); } catch {}
  return false;
}

function acquireSettingsLock(token) {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    let fd;
    try {
      fd = fs.openSync(SETTINGS_LOCK_FILE, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token }));
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      return;
    } catch (error) {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch {}
        try { fs.unlinkSync(SETTINGS_LOCK_FILE); } catch {}
      }
      if (error.code !== 'EEXIST') throw error;
      removeStaleLock(Date.now());
      pauseBriefly();
    }
  }
  throw new Error('No se pudo obtener el bloqueo para guardar los ajustes en 15 segundos.');
}

function ownsSettingsLock(token) {
  const owner = readLockOwner();
  return owner?.token === token && owner?.pid === process.pid;
}

function releaseSettingsLock(token) {
  if (ownsSettingsLock(token)) {
    try { fs.unlinkSync(SETTINGS_LOCK_FILE); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function save(next) {
  validateSettings(next);
  const token = crypto.randomBytes(16).toString('hex');
  acquireSettingsLock(token);
  let tempFile;
  try {
    const requested = clone(next);
    const merged = mergeSettings(clone(settings), requested, load(SETTINGS_FILE));
    if (!ownsSettingsLock(token)) throw new Error('Se perdió el bloqueo de los ajustes antes de escribir.');
    tempFile = `${SETTINGS_FILE}.${process.pid}.${token}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(merged, null, 2), { mode: 0o600 });
    if (!ownsSettingsLock(token)) throw new Error('Se perdió el bloqueo de los ajustes antes de publicar el archivo.');
    fs.renameSync(tempFile, SETTINGS_FILE);
    for (const key of Object.keys(settings)) delete settings[key];
    Object.assign(settings, merged);
  } catch (error) {
    if (tempFile) try { fs.unlinkSync(tempFile); } catch {}
    throw error;
  } finally {
    releaseSettingsLock(token);
  }
}

function getSetting(name) {
  const value = settings[name];
  return value && typeof value === 'object' ? clone(value) : value;
}

function setSetting(name, value) {
  const next = clone(settings);
  next[name] = clone(value);
  save(next);
}

function allowGroup(id) {
  if (settings.allowedGroups.includes(id)) return false;
  const next = clone(settings);
  next.allowedGroups.push(id);
  save(next);
  return true;
}

function removeGroup(id) {
  const i = settings.allowedGroups.indexOf(id);
  if (i < 0) return false;
  const next = clone(settings);
  next.allowedGroups.splice(i, 1);
  save(next);
  return true;
}

function isChatAllowed(isGroup, chatId) {
  if (!isGroup) return settings.private !== false;
  if (settings.groups === false) return false;
  return settings.allowedGroups.includes(chatId);
}

module.exports = { getSetting, setSetting, allowGroup, removeGroup, isChatAllowed, loadSettings: load, mergeSettings };
