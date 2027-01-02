'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { createTikTokLiveService, parseProfileHtml, parseUsername } = require('../utils/tiktokLive');

test('conecta, filtra comentarios por monedas y resume al salir', async () => {
  const connection = new EventEmitter();
  connection.connect = async () => ({});
  connection.disconnect = async () => {};
  const sent = [];
  const service = createTikTokLiveService({
    createConnection: async () => connection,
    fetchProfile: async () => ({ followers: '1500', following: 20, likes: 9000 }),
  });
  service.setSocket({ sendMessage: async (jid, content) => sent.push([jid, content.text]) });

  assert.match(await service.start('g@g.us', '@Creador'), /Me gusta del perfil: 9000/);
  service.setComments('g@g.us', '100');
  connection.emit('chat', { user: { id: '1', nickname: 'Ana' }, content: 'antes' });
  const gift = { user: { id: '1', nickname: 'Ana' }, gift: { type: 1, diamondCount: 50, name: 'Rosa' } };
  connection.emit('gift', { ...gift, repeatCount: 1, repeatEnd: 0 });
  connection.emit('gift', { ...gift, repeatCount: 2, repeatEnd: 1 });
  connection.emit('chat', { user: { id: '1', nickname: 'Ana' }, content: 'hola' });
  connection.emit('roomUser', { total: '12', totalUser: '80' });
  assert.match(service.top('g@g.us'), /1\. Ana: 100 monedas/);
  await service.stop('g@g.us');

  const text = sent.map(([, value]) => value).join('\n');
  assert.match(text, /12 viendo|Espectadores: 12/);
  assert.ok(sent.every(([jid]) => jid === 'g@g.us'));
  assert.match(text, /Rosa x2/);
  assert.match(text, /Ana: hola/);
  assert.doesNotMatch(text, /antes/);
  assert.match(text, /Vistas totales según TikTok: 80/);
});

test('lee usuario y datos del perfil', () => {
  assert.equal(parseUsername('https://www.tiktok.com/@Uno.Dos/live'), 'uno.dos');
  assert.equal(parseUsername('a b'), null);
  const data = { __DEFAULT_SCOPE__: { 'webapp.user-detail': { userInfo: { stats: { followerCount: 1, followingCount: 2, heartCount: 3 } } } } };
  const html = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script>`;
  assert.deepEqual(parseProfileHtml(html), { nickname: undefined, username: undefined, bio: undefined, verified: undefined, videos: undefined, followers: 1, following: 2, likes: 3 });
});

test('!livefv avisa una sola vez por live en el chat donde se activó', async () => {
  const sent = [];
  let live = false;
  const store = { data: { watches: [] }, save: () => {} };
  const service = createTikTokLiveService({ store, checkLive: async () => live });
  service.setSocket({ sendMessage: async (jid, content) => sent.push([jid, content.text]) });
  service.watch('g@g.us', '@creador');

  await service.checkWatches();
  assert.equal(sent.length, 0);
  live = true;
  await service.checkWatches();
  await service.checkWatches();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'g@g.us');
  live = false;
  await service.checkWatches();
  await service.checkWatches();
  live = true;
  await service.checkWatches();
  assert.equal(sent.length, 2);
  assert.match(service.watch('g@g.us', 'quitar', '@creador'), /desactivado/);
  assert.equal(store.data.watches.length, 0);
});

test('!perfilinfo @usuario muestra la descripción y las métricas de la página oficial', async () => {
  const { createPlugin } = require('../plugins/engagement');
  const replies = [];
  const plugin = createPlugin({
    extractPublicMetadata: async () => { throw new Error('no debe usarse'); },
    fetchTikTokProfile: async () => ({ nickname: 'Ana', bio: 'Hago videos', followers: '1200', following: '30', likes: '45000', videos: '12' }),
  });
  await plugin.handler({ key: { remoteJid: 'g@g.us' } }, {}, async (text) => replies.push(text), true, '!perfilinfo @ana');
  assert.match(replies[0], /Hago videos/);
  assert.match(replies[0], /Seguidores\/suscriptores: 1[.,\s]?200/);
  assert.match(replies[0], /Siguiendo: 30/);
  assert.match(replies[0], /Likes acumulados del creador: 45[.,\s]?000/);
});

test('!graciaslive agradece una vez por persona, agrupado, y se apaga si falla', async () => {
  const connection = new EventEmitter();
  connection.connect = async () => ({ roomId: 'sala1' });
  connection.disconnect = async () => {};
  const comments = [];
  const sent = [];
  let fail = false;
  const service = createTikTokLiveService({
    thanksMs: 5,
    createConnection: async () => connection,
    fetchProfile: async () => null,
    loadAccount: () => ({ sessionId: 's', ttTargetIdc: 't', apiKey: 'k' }),
    createSender: async () => async (content, roomId) => {
      if (fail) throw Object.assign(new Error('plan'), { name: 'PremiumFeatureError' });
      comments.push([content, roomId]);
    },
  });
  service.setSocket({ sendMessage: async (jid, content) => sent.push(content.text) });
  const wait = () => new Promise((resolve) => setTimeout(resolve, 40));
  const follow = (name) => connection.emit('follow', { user: { displayId: name } });

  await service.start('g@g.us', '@creador');
  follow('antes');
  assert.match(await service.setThanks('g@g.us', 'on'), /Agradeceré/);
  follow('ana'); follow('luis'); follow('ana');
  await wait();
  follow('ana');
  await wait();
  assert.deepEqual(comments, [['¡Gracias por seguirme @ana @luis!', 'sala1']]);

  fail = true;
  follow('eva'); await wait();
  follow('leo'); await wait();
  assert.match(sent.join('\n'), /Desactivé los agradecimientos.*plan/);
  await service.stop('g@g.us');
});

test('!graciaslive pide conectar la cuenta si falta', async () => {
  const connection = new EventEmitter();
  connection.connect = async () => ({});
  connection.disconnect = async () => {};
  const service = createTikTokLiveService({
    createConnection: async () => connection,
    fetchProfile: async () => null,
    loadAccount: () => ({ sessionId: null, ttTargetIdc: null, apiKey: null }),
  });
  await service.start('g@g.us', '@creador');
  assert.match(await service.setThanks('g@g.us', 'on'), /npm run conectar-tiktok/);
  await service.stop('g@g.us');
});

test('permisos de live: grupo autorizado, administradores y privado', async () => {
  const { createTikTokGroups } = require('../utils/tiktokGroups');
  const groups = createTikTokGroups({ store: { data: { groups: [] }, save: () => {} } });
  const can = (command, admin, isGroup = true) => groups.canUse({ command, chatJid: 'g@g.us', isGroup, isAdmin: async () => admin });

  assert.equal(await can('!liveconectar', false), false);
  assert.equal(await can('!liveconectar', true), true);
  assert.equal(await can('!graciaslive', true), false);
  groups.set('g@g.us', true);
  assert.equal(await can('!liveconectar', false), true);
  assert.equal(await can('!graciaslive', false), true);
  assert.equal(await can('!tiktokgrupo', true), false);
  assert.equal(await can('!liveconectar', true, false), false);
});

test('!estado live, !alerta regalo y !meta likes', async () => {
  const connection = new EventEmitter();
  connection.connect = async () => ({ roomId: 'sala1' });
  connection.disconnect = async () => {};
  const sent = [];
  const comments = [];
  const service = createTikTokLiveService({
    createConnection: async () => connection,
    fetchProfile: async () => null,
    loadAccount: () => ({ sessionId: 's', ttTargetIdc: 't', apiKey: 'k' }),
    createSender: async () => async (content) => comments.push(content),
  });
  service.setSocket({ sendMessage: async (jid, content) => sent.push(content.text) });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const like = async (total) => { connection.emit('like', { total: String(total) }); await tick(); };
  await service.start('g@g.us', '@creador');

  assert.match(service.setGiftAlert('g@g.us', '10'), /mínimo 100/);
  service.setGiftAlert('g@g.us', '500');
  connection.emit('gift', { user: { id: '1', nickname: 'Ana' }, gift: { name: 'León', diamondCount: 600 }, repeatCount: 1 });
  await tick();
  assert.match(sent.join('\n'), /REGALO GRANDE[\s\S]*León/);

  await like(500);
  assert.match(await service.setLikeGoal('g@g.us', ''), /10k, 50k, 100k/);
  await like(9999);
  assert.equal(comments.length, 0);
  await like(10050);
  await like(20000);
  await like(100200);
  await like(200000);
  assert.deepEqual(comments, ['¡Llegamos a la meta de 10k likes! ❤️', '¡Llegamos a la meta de 100k likes! ❤️']);
  assert.match(service.status('g@g.us'), /Likes del live: 200\.000[\s\S]*Meta de likes: completada/);
  await service.stop('g@g.us');
});

test('!tikland reenvía las alertas nuevas de la app', async () => {
  const { createTiklandBridge } = require('../utils/tiklandBridge');
  let last = 'vieja';
  const sent = [];
  const bridge = createTiklandBridge({ readLast: async () => last });
  bridge.setSocket({ sendMessage: async (jid, content) => sent.push([jid, content.text]) });
  await bridge.start('g@g.us');
  await bridge.poll();
  last = 'Ana envió Rosa';
  await bridge.poll();
  await bridge.poll();
  await bridge.flush();
  assert.deepEqual(sent, [['g@g.us', '*[bot]* 📲 Tikland\nAna envió Rosa']]);
  bridge.stop();
});

test('!descargar apk elige la versión más alta', () => {
  const fs = require('fs');
  const path = require('path');
  const { latestApk } = require('../utils/tiklandApk');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'apk-'));
  assert.equal(latestApk(dir), null);
  for (const name of ['App-v9.apk', 'App-v10.apk', 'nota.txt']) fs.writeFileSync(path.join(dir, name), 'x');
  assert.equal(latestApk(dir).name, 'App-v10.apk');
  fs.rmSync(dir, { recursive: true });
});
