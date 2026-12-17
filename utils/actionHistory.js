'use strict';

const fs = require('node:fs');
const path = require('node:path');

function createActionHistory(options = {}) {
  const rootDir = path.resolve(options.rootDir || path.join(__dirname, '..'));
  const dataDir = path.join(rootDir, 'data');
  const file = path.join(dataDir, 'command-history.ndjson');
  const now = options.now || (() => new Date().toISOString());
  let acceptingRecords = true;

  function record(entry) {
    if (!acceptingRecords) return false;
    if (!entry || typeof entry.command !== 'string' || !/^[#!][^\s]{1,80}$/.test(entry.command)) return false;
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(dataDir, 0o700);
    const line = JSON.stringify({
      at: now(),
      command: entry.command.toLowerCase(),
      status: entry.status === 'failed' ? 'failed' : 'completed',
      sender: String(entry.sender || '').slice(0, 160),
      chat: String(entry.chat || '').slice(0, 160),
      account: String(entry.account || 'principal').slice(0, 40),
    }) + '\n';
    fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
    return true;
  }

  function clear() {
    acceptingRecords = false;
    try { fs.unlinkSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  return { file, record, clear };
}

const actionHistory = createActionHistory();

module.exports = { createActionHistory, actionHistory };
