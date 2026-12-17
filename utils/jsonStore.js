'use strict';
const fs = require('fs');
const path = require('path');

function createStore(fileName, defaults = {}, options = {}) {
  const rootDir = path.resolve(options.rootDir || path.join(__dirname, '..'));
  const accountId = String(process.env.BOT_MANAGED_ACCOUNT_ID || '').toLowerCase();
  const isolatedDirectory = /^[a-f0-9]{8}$/.test(accountId)
    ? path.join(rootDir, 'data', 'multi-accounts', accountId, 'data')
    : path.join(rootDir, 'data');
  const file = path.join(options.directory || isolatedDirectory, fileName);
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const clone = (v) => JSON.parse(JSON.stringify(v));
  let data;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TypeError('el estado debe ser un objeto JSON');
    }
    data = { ...clone(defaults), ...parsed };
    if (typeof options.validate === 'function') options.validate(data);
  } catch (error) {
    if (error.code === 'ENOENT') data = clone(defaults);
    else throw new Error(`No se pudo cargar el estado ${file} (${error.message}).`, { cause: error });
  }
  const save = () => {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return { file, data, save, clone };
}
module.exports = { createStore };
