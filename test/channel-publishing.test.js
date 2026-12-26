'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.OWNER_NUMBERS = '15551234567';
delete process.env.BOT_MANAGED_ACCOUNT_ID;

const {
  createWhatsAppChannelStore,
  COOLDOWN_MS,
} = require('../utils/whatsappChannelStore');
const {
  createChannelsPlugin,
  parseChannelInput,
  channelRole,
  canPublish,
  payloadFromMessage,
  publicationSource,
} = require('../plugins/channels');
const { createActionHistory } = require('../utils/actionHistory');
const { createBotDataPurger } = require('../utils/botDataPurge');

function root() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'whatsapp-channels-'));
}

function ownerMessage(text = '!cns') {
  return { key: { remoteJid: '15551234567@s.whatsapp.net' }, message: { conversation: text } };
}

function groupMessage(sender, message) {
  return {
    key: { remoteJid: '120363000000000000@g.us', participant: sender },
    message,
  };
}

function repliesRecorder() {
  const values = [];
  return { values, reply: async (text) => { values.push(text); return text; } };
}

function newsletterSock({ role = 'ADMIN', name = 'Canal Landy', sendMessage } = {}) {
  return {
    user: { id: '15550000000@s.whatsapp.net' },
    newsletterMetadata: async (type, key) => ({
      id: type === 'jid' ? key : '123456789012345@newsletter',
      name,
      viewer_metadata: { role },
    }),
    sendMessage: sendMessage || (async () => ({ key: { id: 'posted-message' } })),
  };
}

test('parsea enlaces/JID de canal y reconoce solo ADMIN/OWNER como publicadores', () => {
  assert.deepEqual(parseChannelInput('https://whatsapp.com/channel/AbCdEf_123?src=qr'), {
    type: 'invite', key: 'AbCdEf_123', invite: 'https://whatsapp.com/channel/AbCdEf_123?src=qr',
  });
  assert.deepEqual(parseChannelInput('123456789012345@newsletter'), {
    type: 'jid', key: '123456789012345@newsletter', invite: '',
  });
  assert.equal(parseChannelInput('http://whatsapp.com/channel/AbCdEf_123'), null);
  assert.equal(parseChannelInput('https://evil.example/channel/AbCdEf_123'), null);
  assert.equal(parseChannelInput('mensaje aleatorio'), null);
  assert.equal(channelRole({ viewer_metadata: { role: 'admin' } }), 'ADMIN');
  assert.equal(canPublish({ viewer_metadata: { role: 'OWNER' } }), true);
  assert.equal(canPublish({ viewer_metadata: { role: 'SUBSCRIBER' } }), false);
  assert.equal(canPublish(null), false);
});

test('extrae texto citado y multimedia de mensajes actuales/citados', () => {
  const current = payloadFromMessage({ imageMessage: { mimetype: 'image/png', caption: '!cn hola' } });
  assert.equal(current.kind, 'media');
  assert.equal(current.type, 'image');
  const direct = publicationSource({ message: { conversation: '!cn enlace https://example.com' } }, '!cn enlace https://example.com');
  assert.equal(direct.source.text, 'enlace https://example.com');
  const quoted = publicationSource({
    message: { extendedTextMessage: { text: '!cn adicional', contextInfo: { quotedMessage: { conversation: 'Texto citado' } } } },
  }, '!cn adicional');
  assert.equal(quoted.source.text, 'Texto citado\nadicional');
  const quotedMedia = publicationSource({
    message: { extendedTextMessage: { text: '!cn nota', contextInfo: { quotedMessage: { videoMessage: { mimetype: 'video/mp4', caption: 'Pie original' } } } } },
  }, '!cn nota');
  assert.equal(quotedMedia.source.type, 'video');
  assert.equal(quotedMedia.text, 'Pie original\nnota');
});

test('persiste canales, selección, publicaciones y límite al reiniciar el store', (t) => {
  const rootDir = root();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let clock = 1000;
  const store = createWhatsAppChannelStore({ rootDir, now: () => clock });
  store.register({ jid: '123456789012345@newsletter', name: 'Canal', role: 'ADMIN' });
  assert.equal(store.activate(1).ok, true);
  const publication = store.savePublication({
    channelJid: '123456789012345@newsletter', sender: '15550000001@s.whatsapp.net',
    chatJid: '120363000000000000@g.us', text: 'hola', mediaType: 'image',
    mediaBuffer: Buffer.from('media-content'), mediaExt: '.png',
  });
  store.finishPublication(publication.id, { ok: true, messageId: 'abc' });

  clock += 50;
  const reloaded = createWhatsAppChannelStore({ rootDir, now: () => clock });
  assert.equal(reloaded.list()[0].name, 'Canal');
  assert.equal(reloaded.active().jid, '123456789012345@newsletter');
  assert.equal(reloaded.remainingMs('15550000001@s.whatsapp.net'), COOLDOWN_MS - 50);
  const record = JSON.parse(fs.readFileSync(path.join(reloaded.archiveDir, `${publication.id}.json`), 'utf8'));
  assert.equal(record.status, 'sent');
  assert.equal(record.messageId, 'abc');
  assert.equal(fs.readFileSync(path.join(reloaded.archiveDir, record.mediaFile), 'utf8'), 'media-content');
  reloaded.clearAll();
  assert.equal(fs.existsSync(reloaded.dataDir), false);
});

test('preserva la reserva diaria tras reiniciar antes de confirmar la publicación', (t) => {
  const rootDir = root();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let clock = 12_345;
  const store = createWhatsAppChannelStore({ rootDir, now: () => clock });
  const sender = '15550000009@s.whatsapp.net';
  assert.equal(store.reserveSender(sender, clock).ok, true);
  clock += 1000;
  const restarted = createWhatsAppChannelStore({ rootDir, now: () => clock });
  assert.equal(restarted.remainingMs(sender), COOLDOWN_MS - 1000);
  assert.equal(restarted.reserveSender(sender, clock).ok, false);
});

test('descarta del store los cooldowns vencidos de canales y mantiene los vigentes', (t) => {
  const rootDir = root();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const clock = 100_000_000;
  const dataDir = path.join(rootDir, 'data', 'whatsapp-channels');
  fs.mkdirSync(dataDir, { recursive: true });
  const staleSender = '15550000007@s.whatsapp.net';
  const activeSender = '15550000008@s.whatsapp.net';
  fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({
    version: 1,
    channels: [],
    activeJid: null,
    lastSentBy: {
      [staleSender]: clock - COOLDOWN_MS - 1,
      [activeSender]: clock - 1000,
    },
  }));

  const store = createWhatsAppChannelStore({ rootDir, now: () => clock });
  assert.equal(store.remainingMs(staleSender), 0);
  assert.equal(store.remainingMs(activeSender), COOLDOWN_MS - 1000);
  store.deactivate();
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
  assert.equal(Object.hasOwn(saved.lastSentBy, staleSender), false);
  assert.equal(saved.lastSentBy[activeSender], clock - 1000);
});

test('!cn publica desde un grupo, archiva medios y aplica una sola publicación por persona cada 24 horas', async (t) => {
  const rootDir = root();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let clock = 5_000_000;
  const store = createWhatsAppChannelStore({ rootDir, now: () => clock });
  store.register({ jid: '123456789012345@newsletter', name: 'Canal Landy', role: 'ADMIN' });
  store.activate(1);
  const sent = [];
  const sock = newsletterSock({ sendMessage: async (jid, payload) => {
    sent.push({ jid, payload });
    return { key: { id: `m${sent.length}` } };
  } });
  const plugin = createChannelsPlugin({
    store,
    now: () => clock,
    lookupMetadata: async (type, key) => ({ id: type === 'jid' ? key : '123456789012345@newsletter', name: 'Canal Landy', viewer_metadata: { role: 'ADMIN' } }),
    downloadMedia: async () => Buffer.from('image-bytes'),
  });
  const { values, reply } = repliesRecorder();
  const sender = '15550000001@s.whatsapp.net';
  await plugin.handler(groupMessage(sender, { conversation: '!cn Hola desde el grupo' }), sock, reply, true, '!cn Hola desde el grupo');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].jid, '123456789012345@newsletter');
  assert.deepEqual(sent[0].payload, { text: 'Hola desde el grupo' });
  assert.match(values.at(-1), /Publicado/);

  const anotherMember = groupMessage(sender, { imageMessage: { mimetype: 'image/png', caption: '!cn Imagen adjunta' } });
  await plugin.handler(anotherMember, sock, reply, true, '!cn Imagen adjunta');
  assert.equal(sent.length, 1, 'el remitente no puede publicar otra vez antes de 24 horas');
  assert.match(values.at(-1), /últimas 24 horas/);

  clock += COOLDOWN_MS + 1;
  const nextMessage = groupMessage(sender, { imageMessage: { mimetype: 'image/png', caption: '!cn Imagen adjunta' } });
  await plugin.handler(nextMessage, sock, reply, true, '!cn Imagen adjunta');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].payload.image.toString(), 'image-bytes');
  assert.equal(sent[1].payload.caption, 'Imagen adjunta');
  const archived = fs.readdirSync(store.archiveDir).filter((name) => name.endsWith('.json'));
  assert.equal(archived.length, 2);
  const mediaRecord = archived.map((name) => JSON.parse(fs.readFileSync(path.join(store.archiveDir, name), 'utf8')))
    .find((record) => record.mediaType === 'image');
  assert.ok(mediaRecord);
  assert.equal(mediaRecord.status, 'sent');
  assert.ok(mediaRecord.mediaFile);
});

test('rechaza privados de otras personas, acepta al dueño en privado y exige permisos ADMIN/OWNER', async (t) => {
  const rootDir = root();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const store = createWhatsAppChannelStore({ rootDir });
  store.register({ jid: '123456789012345@newsletter', role: 'ADMIN' });
  store.activate(1);
  let sends = 0;
  const sock = newsletterSock({ sendMessage: async () => { sends++; return {}; } });
  const plugin = createChannelsPlugin({ store });
  const { values, reply } = repliesRecorder();
  await plugin.handler({ key: { remoteJid: '15559999999@s.whatsapp.net' }, message: { conversation: '!cn privado' } }, sock, reply, false, '!cn privado');
  assert.match(values.at(-1), /no funciona en privados de otras personas/);
  assert.equal(sends, 0);

  await plugin.handler(ownerMessage(), sock, reply, false, '!cn privado del dueño');
  assert.equal(sends, 1);

  const unprivileged = createChannelsPlugin({
    store,
    lookupMetadata: async () => ({ id: '123456789012345@newsletter', viewer_metadata: { role: 'SUBSCRIBER' } }),
  });
  await unprivileged.handler(groupMessage('15550000002@s.whatsapp.net', { conversation: '!cn no publicar' }), sock, reply, true, '!cn no publicar');
  assert.equal(sends, 1);
  assert.match(values.at(-1), /no aparece con rol ADMIN\/OWNER/);
});

test('registrarcanal requiere dueño privado y verifica ADMIN/OWNER antes de guardar', async (t) => {
  const rootDir = root();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const store = createWhatsAppChannelStore({ rootDir });
  const plugin = createChannelsPlugin({ store });
  const { values, reply } = repliesRecorder();
  const sock = newsletterSock();
  await plugin.handler({ key: { remoteJid: '15559999999@s.whatsapp.net' } }, sock, reply, false, '!registrarcanal https://whatsapp.com/channel/AbCdEf_123');
  assert.match(values.at(-1), /solo funciona en el chat privado del dueño/);
  assert.equal(store.list().length, 0);

  await plugin.handler(ownerMessage(), sock, reply, false, '!registrarcanal https://whatsapp.com/channel/AbCdEf_123');
  assert.equal(store.list().length, 1);
  assert.match(values.at(-1), /verificado y registrado/);
});

test('!cns numera solo canales con permisos vigentes y !activarcanal sigue esa numeración', async (t) => {
  const rootDir = root();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const store = createWhatsAppChannelStore({ rootDir });
  store.register({ jid: '111111111111111@newsletter', name: 'Sin permiso', role: 'ADMIN' });
  store.register({ jid: '222222222222222@newsletter', name: 'Visible A', role: 'ADMIN' });
  store.register({ jid: '333333333333333@newsletter', name: 'Visible B', role: 'ADMIN' });
  const plugin = createChannelsPlugin({
    store,
    lookupMetadata: async (_sock, _type, jid) => ({
      id: jid,
      name: jid.startsWith('111') ? 'Sin permiso' : jid.startsWith('222') ? 'Visible A' : 'Visible B',
      viewer_metadata: { role: jid.startsWith('111') ? 'SUBSCRIBER' : 'ADMIN' },
    }),
  });
  const { values, reply } = repliesRecorder();
  const sock = newsletterSock();
  await plugin.handler(ownerMessage(), sock, reply, false, '!cns');
  assert.match(values.at(-1), /1\. Visible A/);
  assert.match(values.at(-1), /2\. Visible B/);
  assert.equal(values.at(-1).includes('Sin permiso'), false);
  await plugin.handler(ownerMessage(), sock, reply, false, '!activarcanal 2');
  assert.equal(store.active().jid, '333333333333333@newsletter');
});

test('!activarcanal conserva el JID del último !cns y rechaza cambios temporales de metadata', async (t) => {
  const rootDir = root();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const store = createWhatsAppChannelStore({ rootDir });
  const firstJid = '444444444444444@newsletter';
  const secondJid = '555555555555555@newsletter';
  store.register({ jid: firstJid, name: 'Primero', role: 'ADMIN' });
  store.register({ jid: secondJid, name: 'Segundo', role: 'ADMIN' });
  let failFirst = false;
  const plugin = createChannelsPlugin({
    store,
    lookupMetadata: async (_sock, _type, jid) => {
      if (failFirst && jid === firstJid) throw new Error('fallo temporal de metadata');
      return { id: jid, name: jid === firstJid ? 'Primero' : 'Segundo', viewer_metadata: { role: 'ADMIN' } };
    },
  });
  const { values, reply } = repliesRecorder();
  const sock = newsletterSock();
  await plugin.handler(ownerMessage(), sock, reply, false, '!cns');
  assert.match(values.at(-1), /1\. Primero/);
  assert.match(values.at(-1), /2\. Segundo/);

  failFirst = true;
  await plugin.handler(ownerMessage(), sock, reply, false, '!activarcanal 1');
  assert.match(values.at(-1), /no cambié el destino activo/);
  assert.equal(store.active(), null, 'no debe activar silenciosamente el canal que cambió a la posición 1');

  failFirst = false;
  await plugin.handler(ownerMessage(), sock, reply, false, '!activarcanal 2');
  assert.equal(store.active().jid, secondJid);
});

test('auditoría excluye argumentos y !bh borra historial, archivos, sesiones y configuración local', (t) => {
  const rootDir = root();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const history = createActionHistory({ rootDir, now: () => '2026-12-15T00:00:00.000Z' });
  history.record({ command: '!cuenta', sender: '15550000001@s.whatsapp.net', chat: '15550000000@s.whatsapp.net', status: 'completed' });
  const line = fs.readFileSync(history.file, 'utf8');
  assert.ok(line.includes('!cuenta'));
  assert.equal(line.includes('15550000000'), true);
  assert.equal(line.includes('pairing-code'), false);

  const store = createWhatsAppChannelStore({ rootDir });
  store.register({ jid: '123456789012345@newsletter', role: 'ADMIN' });
  fs.mkdirSync(path.join(rootDir, 'temp'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'temp', 'leftover.tmp'), 'tmp');
  fs.mkdirSync(path.join(rootDir, 'baileys_auth_info'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'baileys_auth_info', 'creds.json'), '{}');
  fs.mkdirSync(path.join(rootDir, 'data', 'multi-accounts', 'aaaaaaaa', 'auth'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'data', 'multi-accounts', 'aaaaaaaa', 'auth', 'creds.json'), '{}');
  fs.writeFileSync(path.join(rootDir, 'data', 'multi-accounts.json'), '[]');
  fs.writeFileSync(path.join(rootDir, 'data', 'bot-data.json'), '{}');
  fs.mkdirSync(path.join(rootDir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'config', 'settings.json'), '{}');
  fs.writeFileSync(path.join(rootDir, 'config', 'owners.json'), '[]');
  fs.writeFileSync(path.join(rootDir, 'config', 'session-license.json'), '{}');

  const purger = createBotDataPurger({ rootDir, history, channels: store });
  const result = purger.clearLocalData();
  assert.equal(result.ok, true);
  assert.equal(fs.existsSync(history.file), false);
  assert.equal(history.record({ command: '!menu', sender: '15550000001@s.whatsapp.net' }), false);
  assert.equal(fs.existsSync(history.file), false, 'un comando pendiente no debe recrear el historial tras !bh');
  assert.equal(fs.existsSync(store.dataDir), false);
  assert.deepEqual(fs.readdirSync(path.join(rootDir, 'temp')), []);
  assert.equal(fs.existsSync(path.join(rootDir, 'baileys_auth_info')), false);
  assert.equal(fs.existsSync(path.join(rootDir, 'data', 'multi-accounts')), false);
  assert.equal(fs.existsSync(path.join(rootDir, 'data', 'multi-accounts.json')), false);
  assert.deepEqual(fs.readdirSync(path.join(rootDir, 'data')), []);
  for (const file of ['settings.json', 'owners.json', 'session-license.json']) {
    assert.equal(fs.existsSync(path.join(rootDir, 'config', file)), false, `${file} debe borrarse en el reinicio total`);
  }
});
