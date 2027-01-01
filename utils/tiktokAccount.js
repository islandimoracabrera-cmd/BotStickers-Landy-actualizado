'use strict';

const fs = require('fs');
const { createStore } = require('./jsonStore');

// Cuenta de TikTok que comenta en los lives. Se guarda solo en este teléfono
// (data/ está fuera de GitHub) y se configura con: npm run conectar-tiktok
const store = () => createStore('tiktok-cuenta.json', {});

function loadAccount() {
  try {
    const { data } = store();
    return {
      sessionId: data.sessionId || null,
      ttTargetIdc: data.ttTargetIdc || null,
      apiKey: data.apiKey || process.env.TIKTOK_API_KEY || null,
    };
  } catch {
    return { sessionId: null, ttTargetIdc: null, apiKey: process.env.TIKTOK_API_KEY || null };
  }
}

function saveAccount({ sessionId, ttTargetIdc, apiKey }) {
  const account = store();
  Object.assign(account.data, { sessionId, ttTargetIdc, apiKey });
  account.save();
  return account.file;
}

function deleteAccount() {
  const { file } = store();
  if (!fs.existsSync(file)) return false;
  fs.unlinkSync(file);
  return true;
}

module.exports = { loadAccount, saveAccount, deleteAccount };
