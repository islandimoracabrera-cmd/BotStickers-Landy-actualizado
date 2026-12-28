'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractPublicMetadata } = require('../utils/publicVideoInfo');
const { parseYouTubePageMetadata, isProfileUrl, youTubeChannelRoot } = require('../utils/publicMetadataSources');

const proxy = async () => ({ url: 'http://127.0.0.1:12345', close: async () => {} });
const page = (html, url) => async () => ({ ok: true, status: 200, url, body: new Response(html).body });
const youtube = (data, profile = true) => parseYouTubePageMetadata(
  `var ytInitialData = ${JSON.stringify(data)};`, 'https://www.youtube.com/@c', profile,
);

test('yt-dlp se ejecuta con una ruta de texto cuando no se inyecta una', async () => {
  let binary;
  await extractPublicMetadata('https://www.tiktok.com/@a/video/123', {
    validateUrl: async () => {},
    fetchPublicUrl: page('<html></html>'),
    startSafeEgressProxy: proxy,
    runner: (bin, _args, _options, callback) => {
      binary = bin;
      callback(null, JSON.stringify({ title: 'v', uploader: 'a', view_count: 1 }), '');
    },
  });
  assert.equal(typeof binary, 'string');
});

test('interpreta suscriptores de YouTube en español e inglés', () => {
  const cases = { '12 mil suscriptores': 12000, '1,25 M de suscriptores': 1250000,
    '3 millones de suscriptores': 3000000, '1.2K subscribers': 1200, '530 suscriptores': 530 };
  for (const [text, expected] of Object.entries(cases)) {
    const info = youtube({ header: { h: { subscriberCountText: { simpleText: text } } } });
    assert.equal(info.channel_follower_count, expected, text);
  }
});

test('no confunde vistas de un video con las del canal', () => {
  const info = youtube({
    metadata: { channelMetadataRenderer: { title: 'C' } },
    contents: { videoRenderer: { viewCountText: { simpleText: '999 vistas' } } },
  });
  assert.equal(info.channel_view_count, undefined);
});

test('lee la cabecera nueva y la sección Acerca de', () => {
  const info = youtube({
    header: { pageHeaderViewModel: { rows: [{ text: { content: '12 mil suscriptores' } }, { text: { content: '340 videos' } }] } },
    popup: { aboutChannelViewModel: { viewCountText: '1.234.567 visualizaciones' } },
  });
  assert.equal(info.channel_follower_count, 12000);
  assert.equal(info.channel_video_count, 340);
  assert.equal(info.channel_view_count, 1234567);
});

test('las pestañas de un canal de YouTube cuentan como perfil', () => {
  assert.equal(isProfileUrl('https://www.youtube.com/@c/videos'), true);
  assert.equal(youTubeChannelRoot('https://www.youtube.com/@c/shorts'), 'https://www.youtube.com/@c');
  assert.equal(isProfileUrl('https://www.youtube.com/shorts/abc'), false);
});

test('un enlace corto de TikTok que lleva a un perfil se trata como perfil', async () => {
  const result = await extractPublicMetadata('https://vm.tiktok.com/ZMabc/', {
    validateUrl: async () => {},
    fetchPublicUrl: page('<meta property="og:title" content="Landy">', 'https://www.tiktok.com/@landy?x=1'),
    startSafeEgressProxy: proxy,
    runner: (_bin, _args, _options, callback) => callback(new Error('x'), '', ''),
  });
  assert.equal(result.profileLink, true);
  assert.equal(result.sourceUrl, 'https://www.tiktok.com/@landy');
});
