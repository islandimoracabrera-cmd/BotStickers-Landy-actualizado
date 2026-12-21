'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const plugin = require('../plugins/tiktokDelivery');
const { createScheduledOwnerVideoService, MAX_CAPTION_LENGTH, MAX_DELIVERY_ATTEMPTS, captionLength } = require('../utils/scheduledOwnerVideo');

test('!subir tiktok interpreta enlace, descripción y hora final', () => {
  assert.deepEqual(plugin.parseRequest('!subir TikTok https://example.com/v.mp4 #free fire 17:45'), {
    url: 'https://example.com/v.mp4', caption: '#free fire', hour: 17, minute: 45, time: '17:45',
  });
  assert.deepEqual(plugin.parseRequest('!tiktoksubir #video nuevo 4:25'), {
    url: null, caption: '#video nuevo', hour: 4, minute: 25, time: '4:25',
  });
});

test('el parser rechaza hora inválida y requiere formato de hora', () => {
  assert.match(plugin.parseRequest('!subir tiktok #hola').error, /Falta la hora/);
  assert.match(plugin.parseRequest('!subir tiktok #hola 27:90').error, /no es válida/);
});

test('el límite de caption cuenta caracteres Unicode igual en parser y servicio', () => {
  const caption = '😀'.repeat(MAX_CAPTION_LENGTH);
  const accepted = plugin.parseRequest(`!subir tiktok ${caption} 17:45`);
  assert.equal(accepted.caption, caption);
  assert.equal(captionLength(accepted.caption), MAX_CAPTION_LENGTH);
  assert.match(plugin.parseRequest(`!subir tiktok ${caption}😀 17:45`).error, /supera el máximo/);
});

test('la hora local pasada se programa para mañana y una futura para hoy', () => {
  const now = new Date(2026, 11, 7, 11, 30, 0);
  const sameDay = plugin.nextLocalOccurrence(12, 0, now);
  assert.equal(sameDay.getDate(), 7);
  assert.equal(sameDay.getHours(), 12);
  const nextDay = plugin.nextLocalOccurrence(4, 25, now);
  assert.equal(nextDay.getDate(), 8);
  assert.equal(nextDay.getHours(), 4);
  assert.equal(nextDay.getMinutes(), 25);
});

test('el plugin es owner-only y agenda video adjunto o respondido sin publicar en TikTok', async () => {
  assert.equal(plugin.ownerOnly, true);
  const calls = [];
  const service = {
    setSocket(sock) { calls.push(['socket', sock]); },
    async scheduleMessageVideo(input) { calls.push(['video', input]); return { id: 'job' }; },
  };
  const handler = plugin.createPlugin({ service, resolveOwnerJid: () => '15551234567@s.whatsapp.net' }).handler;
  const message = {
    key: { remoteJid: 'group@g.us', participant: '15551234567@s.whatsapp.net' },
    message: { videoMessage: { mimetype: 'video/mp4', fileLength: '10' } },
  };
  const replies = [];
  const sock = { async sendMessage() { throw new Error('no se publica ni se envía hasta la hora'); } };
  await handler(message, sock, async (text) => replies.push(text), true, '!subir tiktok #free fire 17:45');
  assert.equal(calls[1][0], 'video');
  assert.equal(calls[1][1].type, 'video');
  assert.equal(calls[1][1].ownerJid, '15551234567@s.whatsapp.net');
  assert.equal(calls[1][1].caption, '#free fire');
  assert.match(replies[0], /no se publicará en TikTok/i);
});

test('un link descargable se limita a 1 GiB y se limpia tras guardar la programación', async () => {
  const calls = [];
  const service = {
    setSocket() {},
    async scheduleLocalFile(input) { calls.push(['schedule', input]); return { id: 'job' }; },
  };
  const handler = plugin.createPlugin({
    service,
    resolveOwnerJid: () => '15551234567@s.whatsapp.net',
    downloadDcg: async (...args) => { calls.push(['download', args]); return { file: '/tmp/example.mp4', isVideo: true }; },
    removeDownloaded: async (result) => calls.push(['remove', result]),
  }).handler;
  const replies = [];
  await handler({ key: { remoteJid: '15551234567@s.whatsapp.net' }, message: { conversation: '!subir tiktok https://example.com/v.mp4 #free fire 17:45' } },
    { async sendMessage() {} }, async (text) => replies.push(text), false,
    '!subir tiktok https://example.com/v.mp4 #free fire 17:45');
  assert.equal(calls[0][0], 'download');
  assert.equal(calls[0][1][0], 'https://example.com/v.mp4');
  assert.equal(calls[0][1][2], 1024 * 1024 * 1024);
  assert.equal(calls[1][0], 'schedule');
  assert.equal(calls[2][0], 'remove');
  assert.match(replies[0], /hora local de Termux/i);
});

test('la cola persiste al reiniciar y envía video más caption al privado en un único mensaje', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scheduled-owner-video-'));
  const sourceFile = path.join(directory, 'source.mp4');
  const bytes = Buffer.from('video-test-data');
  await fs.writeFile(sourceFile, bytes);
  let now = Date.now();
  const quietLogger = { info() {}, warn() {}, error() {} };
  const options = { directory, now: () => now, logger: quietLogger };
  const serviceBeforeRestart = createScheduledOwnerVideoService(options);
  const scheduledAt = new Date(now + 60_000).toISOString();
  try {
    const job = await serviceBeforeRestart.scheduleLocalFile({
      sourceFile,
      ownerJid: '15551234567@s.whatsapp.net',
      caption: '#free fire',
      scheduledAt,
    });
    assert.equal(serviceBeforeRestart.list().length, 1);

    const serviceAfterRestart = createScheduledOwnerVideoService(options);
    const sent = [];
    serviceAfterRestart.setSocket({
      async sendMessage(jid, content) {
        const chunks = [];
        for await (const chunk of content.video.stream) chunks.push(chunk);
        sent.push({ jid, content, video: Buffer.concat(chunks) });
      },
    });
    now += 60_001;
    await serviceAfterRestart.processDue();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, '15551234567@s.whatsapp.net');
    assert.equal(sent[0].content.caption, '#free fire');
    assert.equal(sent[0].content.mimetype, 'video/mp4');
    assert.deepEqual(sent[0].video, bytes);
    assert.equal(serviceAfterRestart.list().length, 0);
    await assert.rejects(fs.stat(path.join(directory, 'scheduled-owner-videos', job.fileName)), { code: 'ENOENT' });
    serviceAfterRestart.stop();
  } finally {
    serviceBeforeRestart.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('las programaciones concurrentes reservan espacio antes de escribir el video', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scheduled-owner-video-limit-'));
  const sourceFile = path.join(directory, 'source.mp4');
  await fs.writeFile(sourceFile, Buffer.from('video-test-data'));
  const now = Date.now();
  const scheduledAt = new Date(now + 60_000).toISOString();
  const service = createScheduledOwnerVideoService({
    directory,
    now: () => now,
    logger: { info() {}, warn() {}, error() {} },
    downloadIncoming: async () => require('stream').Readable.from([Buffer.from('scheduled-video')]),
  });
  try {
    for (let i = 0; i < 19; i++) {
      await service.scheduleLocalFile({
        sourceFile,
        ownerJid: '15551234567@s.whatsapp.net',
        caption: '',
        scheduledAt,
      });
    }

    const attempt = () => service.scheduleMessageVideo({
      media: { mimetype: 'video/mp4', fileLength: '16' },
      type: 'video',
      ownerJid: '15551234567@s.whatsapp.net',
      caption: '',
      scheduledAt,
    });
    const results = await Promise.allSettled([attempt(), attempt()]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
    assert.equal(service.list().length, 20);
  } finally {
    service.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});


test('las entregas fallidas se retiran tras el máximo de intentos, liberan el archivo y avisan al dueño', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scheduled-owner-video-retry-cap-'));
  const sourceFile = path.join(directory, 'source.mp4');
  await fs.writeFile(sourceFile, Buffer.from('video-test-data'));
  let now = Date.now();
  const notices = [];
  const service = createScheduledOwnerVideoService({
    directory,
    now: () => now,
    logger: { info() {}, warn() {}, error() {} },
  });
  try {
    const job = await service.scheduleLocalFile({
      sourceFile,
      ownerJid: '15551234567@s.whatsapp.net',
      caption: 'caption',
      scheduledAt: new Date(now + 1000).toISOString(),
    });
    const scheduledFile = path.join(directory, 'scheduled-owner-videos', job.fileName);
    await fs.stat(scheduledFile);
    service.setSocket({
      async sendMessage(_jid, content) {
        if (content.video) {
          for await (const _chunk of content.video.stream) { /* el transporte leyó el archivo antes del fallo */ }
          throw new Error('WhatsApp no acepta el envío');
        }
        notices.push(content.text);
      },
    });
    now = Date.parse(job.scheduledAt) + 1;
    for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS; attempt++) {
      await service.processDue();
      if (service.list().length) now = Date.parse(service.list()[0].nextAttemptAt) + 1;
    }
    assert.equal(service.list().length, 0);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /después de 5 intentos/);
    await assert.rejects(fs.stat(scheduledFile), { code: 'ENOENT' });
  } finally {
    service.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
