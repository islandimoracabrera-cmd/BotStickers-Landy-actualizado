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
  connection.emit('chat', { user: { userId: '1', nickname: 'Ana' }, comment: 'antes' });
  const gift = { user: { userId: '1', nickname: 'Ana' }, giftDetails: { giftType: 1, diamondCount: 50, giftName: 'Rosa' } };
  connection.emit('gift', { ...gift, repeatCount: 1, repeatEnd: 0 });
  connection.emit('gift', { ...gift, repeatCount: 2, repeatEnd: 1 });
  connection.emit('chat', { user: { userId: '1', nickname: 'Ana' }, comment: 'hola' });
  connection.emit('roomUser', { viewerCount: 12, totalUser: 80 });
  assert.match(service.top('g@g.us'), /1\. Ana: 100 monedas/);
  await service.stop('g@g.us');

  const text = sent.map(([, value]) => value).join('\n');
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
