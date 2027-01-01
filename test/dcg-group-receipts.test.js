'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDcgCommand } = require('../utils/dcgCommand');
const { originalVideoArgs, isPublicIpAddress, validatePublicDownloadUrl, isDcgCompatibleMediaInfo } = require('../utils/linkMedia');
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

test('!dcg conserva la mejor pista disponible con un máximo de 720p', () => {
  const args = originalVideoArgs(5);
  assert.ok(args.includes('--js-runtimes'));
  assert.ok(args.includes('node'));
  assert.ok(args.includes('--remote-components'));
  assert.ok(args.includes('ejs:github'));
  assert.ok(args.includes('bv*[height<=720]+ba/b[height<=720]'));
  assert.ok(args.includes('--download-sections'));
  assert.ok(args.includes('*0-5'));
  assert.equal(args.includes('-S'), false);
  assert.ok(args.some((arg) => /height<=720/.test(arg)));
  assert.deepEqual(originalVideoArgs(null), [
    '--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '--max-filesize', '1024M',
    '-f', 'bv*[height<=720]+ba/b[height<=720]', '--merge-output-format', 'mp4', '--break-match-filters', '!is_live',
  ]);
});

test('!dcg conserva archivos MP4 H.264/AAC compatibles y normaliza otros códecs', () => {
  const compatible = {
    format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' },
      { codec_type: 'audio', codec_name: 'aac', profile: 'LC' },
    ],
  };
  assert.equal(isDcgCompatibleMediaInfo(compatible, '/tmp/video.mp4'), true);
  assert.equal(isDcgCompatibleMediaInfo(compatible, '/tmp/video.webm'), false);
  assert.equal(isDcgCompatibleMediaInfo({
    ...compatible,
    streams: [{ codec_type: 'video', codec_name: 'vp9', pix_fmt: 'yuv420p' }],
  }, '/tmp/video.mp4'), false);
  assert.equal(isDcgCompatibleMediaInfo({
    ...compatible,
    streams: [
      { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p10le' },
      { codec_type: 'audio', codec_name: 'opus' },
    ],
  }, '/tmp/video.mp4'), false);
});

test('validador !dcg distingue IP públicas de direcciones privadas y reservadas', () => {
  for (const ip of ['93.184.216.34', '8.8.8.8', '192.0.3.1', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
    assert.equal(isPublicIpAddress(ip), true, `${ip} debe ser pública`);
  }
  for (const ip of [
    '0.1.2.3', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.1.1',
    '172.16.0.1', '192.0.0.8', '192.0.2.1', '192.168.1.1', '198.18.0.1',
    '198.51.100.1', '203.0.113.1', '224.0.0.1', '::1', 'fc00::1', 'fe80::1',
    '2001:db8::1', '2002::1',
  ]) {
    assert.equal(isPublicIpAddress(ip), false, `${ip} no debe admitirse como IP pública`);
  }
});

test('!dcg rechaza esquemas, credenciales y destinos locales o reservados', async () => {
  await assert.rejects(validatePublicDownloadUrl('ftp://example.com/video'), /URL no permitida/);
  await assert.rejects(validatePublicDownloadUrl('https://user:pass@example.com/video'), /URL no permitida/);
  await assert.rejects(validatePublicDownloadUrl('http://localhost/video'), /host local/);
  await assert.rejects(validatePublicDownloadUrl('http://127.0.0.1/video'), /host privado/);
  await assert.rejects(validatePublicDownloadUrl('http://192.0.2.1/video'), /host privado/);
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
  assert.equal(tracker.hasReceipt(first, ['111@s.whatsapp.net', '111@lid']), true);
  assert.equal(tracker.hasReceipt(first, ['999@s.whatsapp.net']), false);
  clock += 1001;
  assert.equal(tracker.count(first), 0);
  assert.equal(tracker.hasReceipt(first, '111@s.whatsapp.net'), false);
});

test('tracker distingue entregado (recibido) de leído (visto) y no baja de leído a entregado', () => {
  const tracker = createGroupReceiptTracker({ now: () => 1, ttlMs: 1000, maxMessages: 10 });
  const key = { remoteJid: 'g1@g.us', id: 'm1' };
  tracker.rememberSent(key);
  tracker.rememberUpdates([
    { key, receipt: { userJid: '111@s.whatsapp.net', receiptTimestamp: 1 } },
    { key, receipt: { userJid: '222@s.whatsapp.net', readTimestamp: 2 } },
    { key, receipt: { userJid: '333@s.whatsapp.net' } },
  ]);
  assert.deepEqual(tracker.counts(key), { delivered: 2, read: 1, total: 3 });
  assert.equal(tracker.count(key), 3);
  // Un recibo de entrega atrasado no debe bajar a alguien que ya leyó.
  tracker.rememberUpdates([{ key, receipt: { userJid: '222@s.whatsapp.net', receiptTimestamp: 2 } }]);
  assert.deepEqual(tracker.counts(key), { delivered: 2, read: 1, total: 3 });
  // playedTimestamp (notas de voz) también cuenta como leído/reproducido.
  tracker.rememberUpdates([{ key, receipt: { userJid: '333@s.whatsapp.net', playedTimestamp: 3 } }]);
  assert.deepEqual(tracker.counts(key), { delivered: 1, read: 2, total: 3 });
});

test('tracker restringe almacenamiento al máximo configurado', () => {
  const tracker = createGroupReceiptTracker({ now: () => 1, maxMessages: 2 });
  for (let i = 0; i < 3; i += 1) tracker.rememberSent({ remoteJid: 'g@g.us', id: `m${i}` });
  assert.equal(tracker.size(), 2);
  assert.equal(tracker.count({ remoteJid: 'g@g.us', id: 'm0' }), 0);
});

test('lee los avisos agrupados de entrega y no cuenta al propio bot', () => {
  const { createGroupReceiptTracker, parseAggregatedReceipt } = require('../utils/groupReceipts');
  const remoteJid = '123@g.us';
  const updates = parseAggregatedReceipt({
    tag: 'receipt',
    attrs: { from: remoteJid },
    content: [{ tag: 'participants', attrs: { key: 'ABC' }, content: [
      { tag: 'user', attrs: { jid: '1@lid', t: '10' } },
      { tag: 'user', attrs: { jid: '2@s.whatsapp.net', t: '11' } },
      { tag: 'user', attrs: { jid: '999@s.whatsapp.net', t: '12' } },
    ] }],
  });
  const tracker = createGroupReceiptTracker();
  tracker.rememberUpdates(updates);
  assert.deepEqual(tracker.counts({ remoteJid, id: 'ABC' }, ['999:3@s.whatsapp.net', undefined]),
    { delivered: 2, read: 0, total: 2 });
});
