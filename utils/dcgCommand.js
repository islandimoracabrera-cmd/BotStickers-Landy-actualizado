'use strict';

const URL_RE = /https?:\/\/[^\s<>"“”]+/i;
function parseDcgCommand(body) {
  const text = String(body || '').trim();
  const match = text.match(/^!dcg(?:\s+|$)/i);
  if (!match) throw new Error('Uso: !dcg <link> [duración]. Sin duración descarga el video completo; también puedes indicar 5 s, 20 m o todo.');
  const rest = text.slice(match[0].length).trim();
  const urlMatch = rest.match(URL_RE);
  if (!urlMatch) throw new Error('Uso: !dcg <link> [duración]. Sin duración descarga el video completo; también puedes indicar 5 s, 20 m o todo.');
  const url = urlMatch[0].replace(/[),.;!?]+$/, '');
  const durationText = rest.replace(urlMatch[0], ' ').trim();
  if (!durationText) return { url, durationSeconds: null, full: true };
  if (/^(?:todo|completo|completa|full|entero|entera)$/i.test(durationText)) {
    return { url, durationSeconds: null, full: true };
  }
  const duration = durationText.match(/^(\d+)\s*(s|seg|segs|segundo|segundos|m|min|mins|minuto|minutos)?$/i);
  if (!duration) throw new Error('Duración inválida. Usa «5 s», «20 m» o «todo»; si la omites, descarga el video completo.');
  const amount = Number(duration[1]);
  const unit = (duration[2] || 's').toLowerCase();
  const multiplier = unit.startsWith('m') ? 60 : 1;
  const durationSeconds = amount * multiplier;
  if (!Number.isSafeInteger(durationSeconds) || durationSeconds < 1) {
    throw new RangeError('La duración debe ser un entero positivo representable en segundos.');
  }
  return { url, durationSeconds, full: false };
}

module.exports = { parseDcgCommand };
