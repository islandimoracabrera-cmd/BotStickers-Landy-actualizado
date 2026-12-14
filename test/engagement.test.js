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
  platformForUrl, parsePublicPageMetadata, parseYouTubePageMetadata,
} = require('../utils/publicMetadataSources');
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
    fetchPublicUrl: async () => ({ ok: false, status: 403, body: null }),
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

  const limitedTikTokProfile = formatProfileInfo({ extractor_key: 'TikTok', title: 'Creador', username: 'creator' }, tiktokProfile, true);
  assert.match(limitedTikTokProfile, /TikTok no entregó las métricas públicas/);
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
  await plugin.handler(message, {}, reply, false, `!vídeoinfo ${tiktokVideo}`);
  assert.match(response, /Información del video/);
  await plugin.handler(message, {}, reply, false, `!video info ${tiktokVideo}`);
  assert.match(response, /Información del video/);
  await plugin.handler(message, {}, reply, false, `!perfilinfo ${tiktokProfile}`);
  assert.match(response, /Información pública del perfil/);
});


test('!perfilinfo lee métricas públicas TikTok desde el perfil sin depender de yt-dlp', async () => {
  const profileUrl = 'https://www.tiktok.com/@the_landy_edits?_r=1&_t=ZS-9CB2nimMLFF';
  const state = {
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': {
        userInfo: {
          user: {
            id: '7559397133854786581', uniqueId: 'the_landy_edits', nickname: 'THE LANDY EDITS',
            signature: 'Creador de contenido', verified: true,
          },
          stats: { followerCount: 1270, followingCount: 49, heartCount: 11700, videoCount: 243 },
          statsV2: { followerCount: '1270', followingCount: '49', heartCount: '11710', videoCount: '243' },
        },
      },
    },
  };
  const html = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(state)}</script>`;
  const result = await extractPublicMetadata(profileUrl, {
    validateUrl: async () => {},
    fetchPublicUrl: async (url) => {
      assert.equal(new URL(url).pathname, '/@the_landy_edits');
      return { ok: true, status: 200, body: new Response(html).body };
    },
    runner: () => { throw new Error('TikTok HTML debe evitar yt-dlp cuando ya contiene estadísticas.'); },
  });
  const formatted = formatProfileInfo(result.info, result.sourceUrl, result.profileLink);
  assert.equal(result.profileLink, true);
  assert.match(formatted, /Creador: THE LANDY EDITS/);
  assert.match(formatted, /Usuario: @the_landy_edits/);
  assert.match(formatted, /Perfil: https:\/\/www\.tiktok\.com\/@the_landy_edits/);
  assert.match(formatted, /Seguidores\/suscriptores: 1[.,\s]?270/);
  assert.match(formatted, /Siguiendo: 49/);
  assert.match(formatted, /Likes acumulados del creador: 11[.,\s]?710/);
  assert.match(formatted, /Videos publicados: 243/);
  assert.match(formatted, /Verificado: Sí/);
});

test('!videoinfo obtiene estadísticas del video TikTok y datos públicos de su creador desde la página', async () => {
  const videoUrl = 'https://www.tiktok.com/@the_landy_edits/video/7718427940500933908';
  const state = {
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: {
          itemStruct: {
            id: '7718427940500933908', desc: '#freefire', createTime: '1797086554',
            video: { duration: 18 },
            author: { id: '7559397133854786581', uniqueId: 'the_landy_edits', nickname: 'THE LANDY EDITS', signature: 'Creador de contenido', verified: false },
            stats: { playCount: 3, diggCount: 2, commentCount: 0, shareCount: 0, collectCount: '1' },
            authorStats: { followerCount: 1270, followingCount: 49, heartCount: 11710, videoCount: 243 },
          },
        },
      },
    },
  };
  const html = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(state)}</script>`;
  const result = await extractPublicMetadata(videoUrl, {
    validateUrl: async () => {},
    fetchPublicUrl: async () => ({ ok: true, status: 200, body: new Response(html).body }),
    runner: () => { throw new Error('TikTok HTML debe evitar yt-dlp cuando ya contiene estadísticas.'); },
  });
  const formatted = formatVideoInfo(result.info, result.sourceUrl);
  assert.equal(result.profileLink, false);
  assert.match(formatted, /Título: #freefire/);
  assert.match(formatted, /Vistas: 3/);
  assert.match(formatted, /Likes: 2/);
  assert.match(formatted, /Comentarios: 0/);
  assert.match(formatted, /Compartidos: 0/);
  assert.match(formatted, /Guardados: 1/);
  assert.match(formatted, /Seguidores\/suscriptores del creador: 1[.,\s]?270/);
  assert.match(formatted, /Perfil: https:\/\/www\.tiktok\.com\/@the_landy_edits/);
});

test('!videoinfo completa datos TikTok parciales con yt-dlp sin cookies', async () => {
  const videoUrl = 'https://www.tiktok.com/@creator/video/1234567890123456789';
  const state = {
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: {
          itemStruct: {
            id: '1234567890123456789', desc: 'Video público',
            video: { duration: 12 },
            author: { uniqueId: 'creator', nickname: 'Creador' },
            stats: { playCount: 40, collectCount: 2 },
          },
        },
      },
    },
  };
  const html = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(state)}</script>`;
  let args;
  const result = await extractPublicMetadata(videoUrl, {
    validateUrl: async () => {},
    fetchPublicUrl: async () => ({ ok: true, status: 200, body: new Response(html).body }),
    startSafeEgressProxy: async () => ({ url: 'http://127.0.0.1:12345', close: async () => {} }),
    ytDlpPath: '/usr/bin/yt-dlp',
    runner: (_bin, invocationArgs, _options, callback) => {
      args = invocationArgs;
      callback(null, JSON.stringify({ extractor_key: 'TikTok', title: 'Video actualizado', channel: 'Creador', view_count: 41, like_count: 8, comment_count: 3 }), '');
    },
  });
  const formatted = formatVideoInfo(result.info, result.sourceUrl);
  assert.ok(args.includes('--no-cookies'));
  assert.match(formatted, /Título: Video actualizado/);
  assert.match(formatted, /Vistas: 41/);
  assert.match(formatted, /Likes: 8/);
  assert.match(formatted, /Guardados: 2/);
});

test('!perfilinfo explica si TikTok no encuentra la cuenta pública y no exige iniciar sesión', async () => {
  const html = '<html><body>Couldn\'t find this account</body></html>';
  await assert.rejects(() => extractPublicMetadata(tiktokProfile, {
    validateUrl: async () => {},
    fetchPublicUrl: async (url) => url.includes('/oembed')
      ? ({ ok: false, status: 400, body: null })
      : ({ ok: true, status: 200, body: new Response(html).body }),
    startSafeEgressProxy: async () => ({ url: 'http://127.0.0.1:12345', close: async () => {} }),
    runner: (_bin, _args, _options, callback) => callback(new Error('extractor failure'), '', 'Unable to extract secondary user ID'),
  }), /TikTok no encontró ese perfil.*no inicia sesión/i);
});

test('!videoinfo usa YouTube oEmbed como respaldo básico si yt-dlp no está disponible', async () => {
  const videoUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  const oembed = {
    title: 'Video público', author_name: 'Canal público', author_url: 'https://www.youtube.com/@canalpublico',
    thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
  };
  const result = await extractPublicMetadata(videoUrl, {
    validateUrl: async () => {},
    startSafeEgressProxy: async () => ({ url: 'http://127.0.0.1:12345', close: async () => {} }),
    runner: (_bin, _args, _options, callback) => callback(Object.assign(new Error('not installed'), { code: 'ENOENT' }), '', ''),
    fetchPublicUrl: async (url) => {
      const endpoint = new URL(url);
      assert.equal(endpoint.hostname, 'www.youtube.com');
      assert.equal(endpoint.pathname, '/oembed');
      assert.equal(endpoint.searchParams.get('format'), 'json');
      return { ok: true, status: 200, body: new Response(JSON.stringify(oembed)).body };
    },
  });
  const formatted = formatVideoInfo(result.info, result.sourceUrl);
  assert.match(formatted, /Título: Video público/);
  assert.match(formatted, /Creador: Canal público/);
  assert.match(formatted, /Vistas: No disponible/);
  assert.match(formatted, /Perfil: https:\/\/www\.youtube\.com\/@canalpublico/);
  assert.match(formatted, /Miniatura: https:\/\/i\.ytimg\.com\/vi\/dQw4w9WgXcQ\/hqdefault\.jpg/);
  assert.match(formatted, /Actualiza yt-dlp.*no hace falta iniciar sesión/i);
});

test('clasifica URLs de perfiles y videos de las plataformas públicas admitidas', () => {
  assert.equal(platformForUrl(tiktokProfile), 'TikTok');
  assert.equal(platformForUrl('https://www.youtube.com/@canal'), 'YouTube');
  assert.equal(platformForUrl('https://www.facebook.com/creador'), 'Facebook');
  assert.equal(platformForUrl('https://x.com/creador'), 'X');
  assert.equal(platformForUrl('https://www.instagram.com/creador'), 'Instagram');
  assert.equal(platformForUrl('https://www.pinterest.com/creador'), 'Pinterest');
  assert.equal(isProfileUrl('https://x.com/creador/status/123'), false);
  assert.equal(isProfileUrl('https://www.facebook.com/reel/123'), false);
});

test('extrae metadatos y contadores públicos de Open Graph y JSON-LD', () => {
  const html = `<meta property="og:title" content="Clip público">
    <meta property="og:description" content="Descripción &amp; detalles">
    <script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@type': 'VideoObject', name: 'Clip JSON-LD',
      duration: 'PT1M2S', interactionStatistic: [
        { '@type': 'InteractionCounter', interactionType: 'https://schema.org/WatchAction', userInteractionCount: '1234' },
        { '@type': 'InteractionCounter', interactionType: 'https://schema.org/LikeAction', userInteractionCount: 56 },
      ], author: { '@type': 'Person', name: 'Canal público', url: 'https://www.youtube.com/@canal' },
    })}</script>`;
  const info = parsePublicPageMetadata(html, 'https://www.youtube.com/watch?v=abc', false);
  assert.equal(info.title, 'Clip JSON-LD');
  assert.equal(info.description, 'Descripción & detalles');
  assert.equal(info.duration, 62);
  assert.equal(info.view_count, 1234);
  assert.equal(info.like_count, 56);
  assert.equal(info.channel, 'Canal público');
  assert.equal(info.channel_url, 'https://www.youtube.com/@canal');
});

test('extrae campos públicos básicos y contadores declarados en perfil Facebook sin oEmbed', () => {
  const html = '<meta property="og:title" content="Página Landy">'
    + '<meta property="og:description" content="Creador público">'
    + '<meta name="profile:username" content="landy">'
    + '<meta name="profile:followers" content="1200">';
  const info = parsePublicPageMetadata(html, 'https://www.facebook.com/landy', true);
  assert.equal(info.extractor_key, 'Facebook');
  assert.equal(info.title, 'Página Landy');
  assert.equal(info.username, 'landy');
  assert.equal(info.channel_follower_count, 1200);
  assert.equal(info.channel_description, 'Creador público');
});

test('lee nombre, suscriptores, videos y vistas de canal de YouTube desde ytInitialData', () => {
  const data = {
    metadata: { channelMetadataRenderer: {
      title: 'Canal público', description: 'Descripción del canal',
      vanityChannelUrl: '/@canalpublico', externalId: 'UC123',
    } },
    header: { c4TabbedHeaderRenderer: {
      subscriberCountText: { simpleText: '1.2K subscribers' },
      videosCountText: { simpleText: '34 videos' },
      viewCountText: { simpleText: '56K views' },
    } },
  };
  const html = `var ytInitialData = ${JSON.stringify(data)};`;
  const info = parseYouTubePageMetadata(html, 'https://www.youtube.com/@canalpublico', true);
  assert.equal(info.title, 'Canal público');
  assert.equal(info.channel, 'Canal público');
  assert.equal(info.channel_url, 'https://www.youtube.com/@canalpublico');
  assert.equal(info.channel_id, 'UC123');
  assert.equal(info.channel_follower_count, 1200);
  assert.equal(info.channel_video_count, 34);
  assert.equal(info.channel_view_count, 56000);
  assert.equal(info.channel_description, 'Descripción del canal');
});

test('!videoinfo conserva datos YouTube de la página pública y no exige iniciar sesión', async () => {
  const videoUrl = 'https://www.youtube.com/watch?v=abc123';
  const player = { videoDetails: {
    videoId: 'abc123', title: 'Clip visible', shortDescription: 'Descripción', author: 'Canal',
    channelId: 'UC123', viewCount: '321', lengthSeconds: '44',
    thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/abc123/hqdefault.jpg' }] },
  } };
  const html = `var ytInitialPlayerResponse = ${JSON.stringify(player)};`;
  const result = await extractPublicMetadata(videoUrl, {
    validateUrl: async () => {},
    fetchPublicUrl: async () => ({ ok: true, status: 200, body: new Response(html).body }),
    runner: () => { throw new Error('No debe llamar yt-dlp si la página ya entrega métricas completas.'); },
  });
  const formatted = formatVideoInfo(result.info, result.sourceUrl);
  assert.match(formatted, /Título: Clip visible/);
  assert.match(formatted, /Vistas: 321/);
  assert.match(formatted, /Duración: 0:44/);
  assert.match(formatted, /Perfil: https:\/\/www\.youtube\.com\/channel\/UC123/);
});

test('!videoinfo usa oEmbed público de X como respaldo básico sin atribuir métricas', async () => {
  const videoUrl = 'https://x.com/creador/status/123456789';
  const oembed = { author_name: 'Creador X', author_url: 'https://x.com/creador', html: '<blockquote><p>Publicación abierta</p></blockquote>' };
  let requestedEmbed = false;
  const result = await extractPublicMetadata(videoUrl, {
    validateUrl: async () => {},
    startSafeEgressProxy: async () => ({ url: 'http://127.0.0.1:12345', close: async () => {} }),
    runner: (_bin, _args, _options, callback) => callback(Object.assign(new Error('not installed'), { code: 'ENOENT' }), '', ''),
    fetchPublicUrl: async (url) => {
      if (new URL(url).pathname === '/oembed') {
        requestedEmbed = true;
        return { ok: true, status: 200, body: new Response(JSON.stringify(oembed)).body };
      }
      return { ok: true, status: 200, body: new Response('<html></html>').body };
    },
  });
  const formatted = formatVideoInfo(result.info, result.sourceUrl);
  assert.equal(requestedEmbed, true);
  assert.match(formatted, /Creador: Creador X/);
  assert.match(formatted, /Vistas: No disponible/);
  assert.match(formatted, /Likes: No disponible/);
});

test('!perfilinfo no consulta Instagram oEmbed para analítica y no usa cookies', async () => {
  const profileUrl = 'https://www.instagram.com/creador/';
  let invocation;
  const result = await extractPublicMetadata(profileUrl, {
    validateUrl: async () => {},
    startSafeEgressProxy: async () => ({ url: 'http://127.0.0.1:12345', close: async () => {} }),
    runner: (_bin, args, _options, callback) => {
      invocation = args;
      callback(null, JSON.stringify({ extractor_key: 'Instagram', channel: 'Creador', username: 'creador' }), '');
    },
    fetchPublicUrl: async (url) => {
      assert.equal(new URL(url).pathname, '/creador/');
      return { ok: true, status: 200, body: new Response('<html></html>').body };
    },
  });
  assert.equal(result.profileLink, true);
  assert.ok(invocation.includes('--no-cookies'));
  assert.equal(invocation.some((arg) => /oembed/i.test(arg)), false);
});

test('!perfilinfo obtiene datos públicos del canal YouTube directamente de su página', async () => {
  const profileUrl = 'https://www.youtube.com/@canalpublico';
  const data = {
    metadata: { channelMetadataRenderer: {
      title: 'Canal público', description: 'Descripción visible',
      vanityChannelUrl: '/@canalpublico', externalId: 'UC123',
    } },
    header: { c4TabbedHeaderRenderer: {
      subscriberCountText: { simpleText: '1.2K subscribers' },
      videosCountText: { simpleText: '34 videos' },
      viewCountText: { simpleText: '56K views' },
    } },
  };
  const html = `var ytInitialData = ${JSON.stringify(data)};`;
  const result = await extractPublicMetadata(profileUrl, {
    validateUrl: async () => {},
    fetchPublicUrl: async () => ({ ok: true, status: 200, body: new Response(html).body }),
    runner: () => { throw new Error('No debe llamar yt-dlp cuando el HTML público ya trae estadísticas del canal.'); },
  });
  const formatted = formatProfileInfo(result.info, result.sourceUrl, result.profileLink);
  assert.equal(result.profileLink, true);
  assert.match(formatted, /Creador: Canal público/);
  assert.match(formatted, /Seguidores\/suscriptores: 1[.,\s]?200/);
  assert.match(formatted, /Vistas acumuladas del canal: 56[.,\s]?000/);
  assert.match(formatted, /Videos publicados: 34/);
});
