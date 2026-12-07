'use strict';

const TAGALL_TOKEN = /(^|[^\p{L}\p{N}_])(!tagall)(?=$|[^\p{L}\p{N}_])/iu;
const EDGE_PUNCTUATION = /^[\p{P}\p{Z}\s]+|[\p{P}\p{Z}\s]+$/gu;

function normalizeTagallCommand(body) {
  if (typeof body !== 'string') return null;
  const match = TAGALL_TOKEN.exec(body);
  if (!match) return null;

  const commandStart = match.index + match[1].length;
  const commandEnd = commandStart + match[2].length;
  const before = body.slice(0, commandStart).replace(/[\s([{]+$/u, '');
  const after = body.slice(commandEnd).replace(/^[\s)\]}.,;:!?]+/u, '');
  const context = `${before} ${after}`
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(EDGE_PUNCTUATION, '')
    .trim();

  return context ? `!tagall ${context}` : '!tagall';
}

module.exports = { normalizeTagallCommand };
