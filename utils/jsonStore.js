'use strict';
const fs = require('fs');
const path = require('path');

function createStore(fileName, defaults = {}) {
  const file = path.join(__dirname, '..', 'data', fileName);
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const clone = (v) => JSON.parse(JSON.stringify(v));
  let data;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    data = parsed && typeof parsed === 'object' ? { ...clone(defaults), ...parsed } : clone(defaults);
  } catch {
    data = clone(defaults);
  }
  const save = () => {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  };
  return { file, data, save, clone };
}
module.exports = { createStore };
