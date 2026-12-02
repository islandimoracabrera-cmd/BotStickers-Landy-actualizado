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
  if (!Array.isArray(merged.allowedGroups)) throw new TypeError('allowedGroups debe ser una lista.');
  if (!merged.newWelcomeGroups || typeof merged.newWelcomeGroups !== 'object' || Array.isArray(merged.newWelcomeGroups)) {
    throw new TypeError('newWelcomeGroups debe ser un objeto.');
  }
  if (!merged.dailyGreetingGroups || typeof merged.dailyGreetingGroups !== 'object' || Array.isArray(merged.dailyGreetingGroups)) {
    throw new TypeError('dailyGreetingGroups debe ser un objeto.');
  }
  return merged;
}

const settings = load();

function save() {
  const tempFile = `${SETTINGS_FILE}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tempFile, JSON.stringify(settings, null, 2), { mode: 0o600 });
    fs.renameSync(tempFile, SETTINGS_FILE);
  } catch (error) {
    try { fs.unlinkSync(tempFile); } catch {}
    throw error;
  }
}

function getSetting(name) {
  return settings[name];
}

function setSetting(name, value) {
  settings[name] = value;
  save();
}

function allowGroup(id) {
  if (settings.allowedGroups.includes(id)) return false;
  settings.allowedGroups.push(id);
  save();
  return true;
}

function removeGroup(id) {
  const i = settings.allowedGroups.indexOf(id);
  if (i < 0) return false;
  settings.allowedGroups.splice(i, 1);
  save();
  return true;
}

function isChatAllowed(isGroup, chatId) {
  if (!isGroup) return settings.private !== false;
  if (settings.groups === false) return false;
  return settings.allowedGroups.includes(chatId);
}

module.exports = { getSetting, setSetting, allowGroup, removeGroup, isChatAllowed, loadSettings: load };
