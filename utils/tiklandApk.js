'use strict';

const fs = require('fs');
const path = require('path');

const APK_DIR = path.join(__dirname, '..', 'apk');

// La versión más alta según el nombre (v10 va después de v9).
function latestApk(dir = APK_DIR) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return null; }
  const name = names.filter((item) => item.toLowerCase().endsWith('.apk'))
    .sort((a, b) => a.localeCompare(b, 'es', { numeric: true })).pop();
  return name ? { name, path: path.join(dir, name) } : null;
}

module.exports = { latestApk };
