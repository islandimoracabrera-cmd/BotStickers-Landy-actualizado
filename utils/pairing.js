'use strict';

function shouldRequestPairingCode({ linked, phoneNumber, requested, qr }) {
  return !linked && Boolean(phoneNumber) && !requested && Boolean(qr);
}

function normalizePairingCode(rawCode) {
  const code = String(rawCode || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
  if (code.length !== 8) {
    throw new Error(`WhatsApp devolvió un código de longitud inesperada (${code.length})`);
  }
  return code;
}

module.exports = { shouldRequestPairingCode, normalizePairingCode };
