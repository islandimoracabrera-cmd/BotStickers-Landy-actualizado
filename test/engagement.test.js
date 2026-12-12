'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  extractPublicMetadata, formatVideoInfo, formatProfileInfo, isProfileUrl,
} = require('../utils/publicVideoInfo');
const {
  parseReminderRequest, createReminderService, isJid,
} = require('../utils/reminders');
const {
  createPlugin, parsePollRequest,
} = require('../plugins/engagement');

const tiktokVideo = 'https://www.tiktok.com/@creator/video/1234567890123456789';
const tiktokProfile = 'https://www.tiktok.com/@creator';

 test('extractor pide JSON sin cookies, solo descarga skips y reconoce profile URLs', async () => {
  let invocation;
  const result = await extractPublicMetadata(tiktokVideo, {
    validateUrl: async () => {},
    runner: (bin, args, options, callback) => {
      invocation = { bin, args, options };
      callback(null, JSON.stringify({ title: 'Video', view_count: 17 }), '');
    },
    ytDlpPath: '/usr/bin/yt-dlp',
  });
  assert.equal(result.info.view_count, 17);
  assert.equal(invocation.bin, '/usr/bin/yt-dlp');
  assert.ok(invocation.args.includes('--no-cookies'));
  assert.ok(invocation.args.includes('--skip-download'));
  assert.ok(invocation.args.includes('--ignore-no-formats-error'), 'la consulta de metadatos debe funcionar aunque no haya formatos descargables');
  assert.ok(invocation.args.includes('--no-playlist'));
  assert.ok(!invocation.args.some((arg) => /cookie|browser/i.test(arg) && arg !== '--no-cookies'));
  assert.equal(isProfileUrl(tiktokProfile), true);
  assert.equal(isProfileUrl(tiktokVideo), false);
});

test('extractor rechaza dominio no permitido antes de ejecutar yt-dlp', async () => {
  let ran = false;
  await assert.rejects(() => extractPublicMetadata('https://example.org/video', {
    validateUrl: async () => {},
    runner: (_bin, _args, _options, callback) => { ran = true; callback(null, '{}', ''); },
  }), /plataformas públicas admitidas/);
  assert.equal(ran, false);
});

test('formateadores muestran datos públicos conocidos y campos ausentes como No disponible', () => {
  const video = formatVideoInfo({
    extractor_key: 'TikTok', title: 'Clip', uploader: 'Canal', duration: 61,
    view_count: 1200, like_count: 89, collaborators: [{ name: 'Otra persona' }],
  }, tiktokVideo);
  assert.match(video, /Vistas: 1[.,\s]?200/);
  assert.match(video, /Likes: 89/);
  assert.match(video, /Duración: 1:01/);
  assert.match(video, /Comentarios: No disponible/);
  assert.match(video, /Compartidos: No disponible/);
  assert.match(video, /Colaboradores declarados por la plataforma: Otra persona/);
  assert.doesNotMatch(video, /colaboración confirmada/i);

  const profile = formatProfileInfo({ extractor_key: 'YouTube', channel: 'Canal', channel_follower_count: 42 }, 'https://www.youtube.com/@canal', true);
  assert.match(profile, /Plataforma: YouTube/);
  assert.match(profile, /Seguidores\/suscriptores: 42/);
  assert.match(profile, /Likes acumulados del creador: No disponible/);
  assert.match(profile, /Vistas acumuladas del canal: No disponible/);
});

test('recordatorio valida tiempos, formatos y JID estándar de grupo', () => {
  const now = Date.parse('2026-12-01T00:00:00.000Z');
  const parsed = parseReminderRequest('!recordatorio 10m tomar agua', now);
  assert.equal(parsed.text, 'tomar agua');
  assert.equal(parsed.dueAt, '2026-12-01T00:10:00.000Z');
  assert.equal(parseReminderRequest('!recordatorio 1s aviso', now).delayMs, 1000);
  assert.match(parseReminderRequest('!recordatorio 0m aviso', now).error, /al menos 1 segundo/);
  assert.equal(isJid('120363000000000000-123@g.us'), true);
  assert.equal(isJid('incorrecto@g.us'), false);
});

test('recordatorios sobreviven reinicio, se listan por creador/chat, se entregan y se cancelan solo por creador', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-reminders-'));
  const now = Date.parse('2026-12-01T00:00:00.000Z');
  const chatJid = '120363000000000001-7@g.us';
  const userJid = '15551234567@s.whatsapp.net';
  const otherJid = '15557654321@s.whatsapp.net';
  let current = now;
  let timerCallback;
  const fakeSetTimeout = (callback) => { timerCallback = callback; return { unref() {} }; };
  const fakeClearTimeout = () => {};
  const makeService = () => createReminderService({
    directory,
    now: () => current,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    logger: { warn() {} },
  });
  try {
    const first = makeService();
    const created = first.add({ chatJid, userJid, text: 'tomar agua', dueAt: new Date(now + 1000).toISOString() });
    assert.equal(first.list({ chatJid, userJid }).length, 1);
    assert.equal(first.cancel({ id: created.id.slice(0, 8), chatJid, userJid: otherJid }), false);
    assert.equal(first.cancel({ id: created.id.slice(0, 8), chatJid: '120363000000000002@g.us', userJid }), false);

    const resumed = makeService();
    assert.equal(resumed.reminders.length, 1, 'el registro debe leerse desde disco');
    current += 1000;
    const sent = [];
    resumed.setSocket({ async sendMessage(jid, content) { sent.push({ jid, content }); } });
    await resumed.processDue();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, chatJid);
    assert.match(sent[0].content.text, /tomar agua/);
    assert.equal(resumed.reminders.length, 0);

    const another = resumed.add({ chatJid, userJid, text: 'aviso dos', dueAt: new Date(current + 60000).toISOString() });
    assert.equal(resumed.cancel({ id: another.id.slice(0, 8), chatJid, userJid }), true);
    assert.equal(resumed.reminders.length, 0);
    assert.ok(timerCallback);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('encuesta valida pregunta y opciones distintas y el plugin publica poll solo en grupo', async () => {
  assert.deepEqual(parsePollRequest('!encuesta ¿Qué jugamos? | A | B'), { question: '¿Qué jugamos?', values: ['A', 'B'] });
  assert.match(parsePollRequest('!encuesta pregunta | A').error, /entre 2 y 12/);
  assert.match(parsePollRequest('!encuesta pregunta | A | a').error, /No repitas/);
  assert.match(parsePollRequest('!encuesta pregunta | A | B | C | D | E | F | G | H | I | J | K | L | M').error, /entre 2 y 12/);

  const sent = [];
  const plugin = createPlugin({
    extractPublicMetadata: async () => ({ info: { title: 'Test' }, profileLink: false, sourceUrl: tiktokVideo }),
    reminderService: { add() {}, list() { return []; }, cancel() { return false; }, setSocket() {} },
  });
  const groupMessage = { key: { remoteJid: '120363000000000001@g.us', participant: '15551234567@s.whatsapp.net' } };
  await plugin.handler(groupMessage, { async sendMessage(jid, content) { sent.push({ jid, content }); } }, async () => {}, true,
    '!encuesta ¿Qué jugamos? | A | B');
  assert.deepEqual(sent[0].content.poll, { name: '¿Qué jugamos?', values: ['A', 'B'], selectableCount: 1 });

  let response;
  await plugin.handler({ key: { remoteJid: '15551234567@s.whatsapp.net' } }, { async sendMessage() {} }, async (text) => { response = text; }, false,
    '!encuesta ¿Qué jugamos? | A | B');
  assert.match(response, /dentro de un grupo/);
});

test('!videoinfo, !perfilinfo y !video info contestan con datos ausentes visibles', async () => {
  let response;
  const plugin = createPlugin({
    extractPublicMetadata: async (url) => ({
      info: { extractor_key: 'TikTok', title: 'Clip', view_count: 8 },
      profileLink: url === tiktokProfile,
      sourceUrl: url,
    }),
    reminderService: { add() {}, list() { return []; }, cancel() { return false; }, setSocket() {} },
  });
  const message = { key: { remoteJid: '15551234567@s.whatsapp.net' } };
  const reply = async (text) => { response = text; };
  await plugin.handler(message, {}, reply, false, `!videoinfo ${tiktokVideo}`);
  assert.match(response, /Vistas: 8/);
  assert.match(response, /Likes: No disponible/);
  await plugin.handler(message, {}, reply, false, `!video info ${tiktokVideo}`);
  assert.match(response, /Información del video/);
  await plugin.handler(message, {}, reply, false, `!perfilinfo ${tiktokProfile}`);
  assert.match(response, /Información pública del perfil/);
});
