const fs = require('fs');
const path = require('path');

const SETTINGS_FILE = path.join(__dirname, 'settings.json');
const DEFAULTS = {
  groups: true,
  private: true,
  rateLimit: true,
  messageLimitEnabled: true,
  newWelcomeGroups: {},
  dailyGreetingGroups: {},
  allowedGroups: [],
  packName: null,
  packAuthor: null,
};

function validateSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('La configuración debe ser un objeto JSON.');
  for (const name of ['groups', 'private', 'rateLimit', 'messageLimitEnabled']) {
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
function save(next) {
  validateSettings(next);
  const tempFile = `${SETTINGS_FILE}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tempFile, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tempFile, SETTINGS_FILE);
  } catch (error) {
    try { fs.unlinkSync(tempFile); } catch {}
    throw error;
  }
  for (const key of Object.keys(settings)) delete settings[key];
  Object.assign(settings, next);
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

module.exports = { getSetting, setSetting, allowGroup, removeGroup, isChatAllowed, loadSettings: load };
