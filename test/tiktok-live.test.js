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
  assert.deepEqual(parseProfileHtml(html), { nickname: undefined, followers: 1, following: 2, likes: 3 });
});
