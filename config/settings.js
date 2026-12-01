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

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    const merged = { ...DEFAULTS, ...(data && typeof data === 'object' ? data : {}) };
    if (!Array.isArray(merged.allowedGroups)) merged.allowedGroups = [];
    if (!merged.newWelcomeGroups || typeof merged.newWelcomeGroups !== 'object' || Array.isArray(merged.newWelcomeGroups)) merged.newWelcomeGroups = {};
    if (!merged.dailyGreetingGroups || typeof merged.dailyGreetingGroups !== 'object' || Array.isArray(merged.dailyGreetingGroups)) merged.dailyGreetingGroups = {};
    return merged;
  } catch {
    return { ...DEFAULTS, allowedGroups: [], newWelcomeGroups: {}, dailyGreetingGroups: {} };
  }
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

module.exports = { getSetting, setSetting, allowGroup, removeGroup, isChatAllowed };
