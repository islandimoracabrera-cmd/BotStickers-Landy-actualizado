'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

function createSessionLicenseNotice(license, now = Date.now()) {
  const expiresAt = Number(license?.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= 0) return null;

  const remainingDays = Math.max(0, Math.ceil((expiresAt - Number(now)) / DAY_MS));
  const dayWord = remainingDays === 1 ? 'día' : 'días';
  const expiryDate = new Date(expiresAt).toLocaleDateString('es-ES', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return `[BOT] Bot activado.\nVence en ${remainingDays} ${dayWord}, el ${expiryDate}.\nLe quedan ${remainingDays} ${dayWord} para que se desconecte automáticamente.`;
}

module.exports = { createSessionLicenseNotice };
