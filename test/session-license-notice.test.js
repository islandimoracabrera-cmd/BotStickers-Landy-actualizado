'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DAY_MS } = require('../config/sessionLicense');
const { createSessionLicenseNotice } = require('../utils/sessionLicenseNotice');

test('el aviso de licencia incluye los días restantes y la fecha de vencimiento', () => {
  const now = Date.UTC(2026, 0, 1, 12);
  const expiresAt = now + 3 * DAY_MS;
  const text = createSessionLicenseNotice({ expiresAt }, now);
  const localDate = new Date(expiresAt).toLocaleDateString('es-ES', {
    day: 'numeric', month: 'long', year: 'numeric',
  });
  assert.match(text, /^\[BOT\] Bot activado\./);
  assert.ok(text.includes(`Vence en 3 días, el ${localDate}.`));
  assert.match(text, /Le quedan 3 días para que se desconecte automáticamente\./);
});

test('el aviso usa el singular si queda un día y no inventa una licencia sin vencimiento', () => {
  const now = Date.UTC(2026, 0, 1, 12);
  assert.match(
    createSessionLicenseNotice({ expiresAt: now + DAY_MS }, now),
    /Vence en 1 día,/,
  );
  assert.equal(createSessionLicenseNotice(null, now), null);
  assert.equal(createSessionLicenseNotice({ expiresAt: null }, now), null);
});
