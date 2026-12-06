'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDcgCommand } = require('../utils/dcgCommand');
const { originalVideoArgs } = require('../utils/linkMedia');
const { createGroupReceiptTracker } = require('../utils/groupReceipts');

const URL = 'https://youtu.be/abcdefghijk';

test('!dcg parsea segundos, minutos y descarga completa', () => {
  assert.deepEqual(parseDcgCommand(`!dcg ${URL} 5 s`), { url: URL, durationSeconds: 5, full: false });
  assert.deepEqual(parseDcgCommand(`!dcg ${URL}`), { url: URL, durationSeconds: null, full: true });
  assert.deepEqual(parseDcgCommand(`!dcg ${URL}   `), { url: URL, durationSeconds: null, full: true });
  assert.deepEqual(parseDcgCommand(`!dcg ${URL} 20 minutos`), { url: URL, durationSeconds: 1200, full: false });
  assert.deepEqual(parseDcgCommand(`!dcg ${URL} 8`), { url: URL, durationSeconds: 8, full: false });
  assert.deepEqual(parseDcgCommand(`!dcg ${URL} todo`), { url: URL, durationSeconds: null, full: true });
  assert.deepEqual(parseDcgCommand(`!dcg ${URL} completo`), { url: URL, durationSeconds: null, full: true });
  assert.deepEqual(parseDcgCommand(`!dcg ${URL} 2000 m`), { url: URL, durationSeconds: 120000, full: false });
  assert.throws(() => parseDcgCommand(`!dcg ${URL} 0 s`), RangeError);
  assert.throws(() => parseDcgCommand(`!dcg ${URL} 999999999999999999 m`), RangeError);
});

test('!dcg usa la mejor pista de video y audio sin selector de resolución', () => {
  const args = originalVideoArgs(5);
  assert.ok(args.includes('--js-runtimes'));
  assert.ok(args.includes('node'));
  assert.ok(args.includes('--remote-components'));
  assert.ok(args.includes('ejs:github'));
  assert.ok(args.includes('bv*+ba/b'));
  assert.ok(args.includes('--download-sections'));
  assert.ok(args.includes('*0-5'));
  assert.equal(args.includes('-S'), false);
  assert.equal(args.some((arg) => /res:\d+/.test(arg)), false);
  assert.deepEqual(originalVideoArgs(null), [
    '--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '-f', 'bv*+ba/b', '--merge-output-format', 'mp4', '--break-match-filters', '!is_live',
  ]);
});

test('tracker de recibos deduplica usuarios y separa mensajes y grupos', () => {
  let clock = 100;
  const tracker = createGroupReceiptTracker({ now: () => clock, ttlMs: 1000, maxMessages: 10 });
  const first = { remoteJid: 'g1@g.us', id: 'm1' };
  const second = { remoteJid: 'g1@g.us', id: 'm2' };
  const otherGroup = { remoteJid: 'g2@g.us', id: 'm1' };
  tracker.rememberSent(first);
  tracker.rememberUpdates([
    { key: first, receipt: { userJid: '111:2@s.whatsapp.net' } },
    { key: first, receipt: { userJid: '111@s.whatsapp.net' } },
    { key: first, receipt: { userJid: '222@s.whatsapp.net' } },
    { key: second, receipt: { userJid: '333@s.whatsapp.net' } },
    { key: otherGroup, receipt: { userJid: '444@s.whatsapp.net' } },
  ]);
  assert.equal(tracker.count(first), 2);
  assert.equal(tracker.count(second), 1);
  assert.equal(tracker.count(otherGroup), 1);
  clock += 1001;
  assert.equal(tracker.count(first), 0);
});

test('tracker restringe almacenamiento al máximo configurado', () => {
  const tracker = createGroupReceiptTracker({ now: () => 1, maxMessages: 2 });
  for (let i = 0; i < 3; i += 1) tracker.rememberSent({ remoteJid: 'g@g.us', id: `m${i}` });
  assert.equal(tracker.size(), 2);
  assert.equal(tracker.count({ remoteJid: 'g@g.us', id: 'm0' }), 0);
});
