'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createActionHistory } = require('./actionHistory');
const { createWhatsAppChannelStore } = require('./whatsappChannelStore');

function clearDirectoryContents(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const entry of fs.readdirSync(directory)) {
    fs.rmSync(path.join(directory, entry), { recursive: true, force: true });
  }
}

function createBotDataPurger(options = {}) {
  const rootDir = path.resolve(options.rootDir || path.join(__dirname, '..'));
  const history = options.history || createActionHistory({ rootDir });
  const channels = options.channels || createWhatsAppChannelStore({ rootDir });
  const directories = {
    temporary: path.join(rootDir, 'temp'),
    data: path.join(rootDir, 'data'),
    logs: path.join(rootDir, 'logs'),
  };
  const files = [
    path.join(rootDir, 'baileys_auth_info'),
    path.join(rootDir, 'qr.txt'),
    path.join(rootDir, 'config', 'owners.json'),
    path.join(rootDir, 'config', 'settings.json'),
    path.join(rootDir, 'config', 'session-license.json'),
    path.join(rootDir, 'config', 'session-expired'),
    path.join(rootDir, 'config', 'panel-status.json'),
  ];

  function clearLocalData() {
    const errors = [];
    for (const [label, action] of [
      ['historial de comandos', () => history.clear()],
      ['registro y archivo de canales', () => channels.clearAll()],
      ['archivos temporales', () => clearDirectoryContents(directories.temporary)],
      ['datos persistentes de todas las cuentas', () => clearDirectoryContents(directories.data)],
      ['logs locales', () => clearDirectoryContents(directories.logs)],
      ['credenciales y configuración de la cuenta', () => {
        for (const file of files) fs.rmSync(file, { recursive: true, force: true });
      }],
    ]) {
      try { action(); }
      catch (error) { errors.push(`${label}: ${error.message}`); }
    }
    return { ok: errors.length === 0, errors };
  }

  return { clearLocalData };
}

const botDataPurger = createBotDataPurger();

module.exports = { createBotDataPurger, botDataPurger, clearDirectoryContents };
