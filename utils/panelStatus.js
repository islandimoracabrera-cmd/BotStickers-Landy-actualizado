'use strict';
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, '..', 'config', 'panel-status.json');
function setPanelConnectionState(state, code = null) {
  if (!['connecting', 'online', 'offline', 'unlinked'].includes(state)) return;
  const safeCode = typeof code === 'number' && Number.isInteger(code) && code > 0 && code < 10000 ? code : null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify({ state, code: safeCode, at: Date.now() })}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
    fs.chmodSync(file, 0o600);
  } catch {}
}
module.exports = { setPanelConnectionState };
