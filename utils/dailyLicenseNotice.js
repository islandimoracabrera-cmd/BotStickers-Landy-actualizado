'use strict';

const fs = require('fs');
const path = require('path');
const { createSessionLicenseNotice } = require('./sessionLicenseNotice');

const CHECK_INTERVAL_MS = 30 * 1000;
const STATE_FILE = path.join(__dirname, '..', 'data', 'license-notice-state.json');

function readState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; }
  catch { return {}; }
}

// Envía el aviso de vigencia una sola vez al día, durante la hora de las
// 12:00 AM (hora del dispositivo), y no en cada conexión del bot. El día ya
// avisado se guarda en disco para que un reinicio no repita el aviso.
function createDailyLicenseNotice({ file = STATE_FILE, now = () => new Date(), onError = () => {} } = {}) {
  let timer = null;
  let sending = false;

  async function check(license, send) {
    const current = now();
    if (sending || current.getHours() !== 0) return;
    const today = `${current.getFullYear()}-${current.getMonth() + 1}-${current.getDate()}`;
    if (readState(file).lastSentDay === today) return;
    const notice = createSessionLicenseNotice(license, current.getTime());
    if (!notice) return;
    sending = true;
    try {
      await send(notice);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ lastSentDay: today }), { mode: 0o600 });
    } catch (error) {
      onError(error);
    } finally {
      sending = false;
    }
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function start(license, send) {
    stop();
    void check(license, send);
    timer = setInterval(() => { void check(license, send); }, CHECK_INTERVAL_MS);
    timer.unref?.();
  }

  return { start, stop, check };
}

module.exports = { createDailyLicenseNotice };
