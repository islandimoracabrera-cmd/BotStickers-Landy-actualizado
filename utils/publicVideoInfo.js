'use strict';

const { execFile } = require('node:child_process');
const { isAllowedLink, validatePublicDownloadUrl, ytDlpPath } = require('./linkMedia');
const {
  startSafeEgressProxy,
  safeDownloaderArgs,
  proxyRunner,
  fetchPublicUrl,
} = require('./safeEgressProxy');
const {
  isTikTokUrl,
  isYouTubeUrl,
  isXUrl,
  platformForUrl,
  isProfileUrl,
  youTubeChannelRoot,
  decodeHtmlEntities,
  parsePublicPageMetadata,
  parseYouTubePageMetadata,
} = require('./publicMetadataSources');

const METADATA_TIMEOUT_MS = 45 * 1000;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;
const MAX_PUBLIC_PAGE_BYTES = 3 * 1024 * 1024;
const PUBLIC_PAGE_TIMEOUT_MS = 20 * 1000;
const PUBLIC_PAGE_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function runMetadataCommand(runner, bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    runner(bin, args, { timeout: timeoutMs, maxBuffer: MAX_METADATA_BYTES, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = String(stdout || '');
        error.stderr = String(stderr || '');
        return reject(error);
      }
      resolve(String(stdout || '').trim());
    });
  });
}

async function readBodyTextLimited(body, maxBytes = MAX_PUBLIC_PAGE_BYTES) {
  if (!body) return '';
  const reader = body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) throw new Error('La página pública excede el límite de lectura.');
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, totalBytes).toString('utf8');
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function readPublicPage(url, options = {}) {
  const fetcher = options.fetchPublicUrl || fetchPublicUrl;
  const response = await fetcher(url, {
    timeoutMs: options.timeoutMs || PUBLIC_PAGE_TIMEOUT_MS,
    maxRedirects: 4,
    headers: {
      'user-agent': PUBLIC_PAGE_USER_AGENT,
      accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'accept-language': 'es,en-US;q=0.8,en;q=0.7',
    },
  });
  if (!response?.ok) {
    await response?.body?.cancel().catch(() => {});
    throw Object.assign(new Error(`La página pública respondió HTTP ${response?.status || 0}.`), { status: response?.status || 0 });
  }
  return { html: await readBodyTextLimited(response.body), finalUrl: response.url || url };
}

function isTikTokShortLink(value) {
  if (!isTikTokUrl(value)) return false;
  const { hostname, pathname } = new URL(value);
  return /^(?:vm|vt)\./i.test(hostname) || /^\/t\//i.test(pathname);
}

// Un enlace corto puede apuntar a un perfil o a un video: se decide con el destino.
function resolveShortLink(sourceUrl, finalUrl) {
  if (!isTikTokShortLink(sourceUrl) || !isTikTokUrl(finalUrl)) return sourceUrl;
  const target = new URL(finalUrl);
  return /^\/@[\w.-]+(?:\/(?:video|photo)\/\d+)?\/?$/i.test(target.pathname)
    ? `${target.origin}${target.pathname}` : sourceUrl;
}

function parseTikTokState(html) {
  const match = String(html || '').match(/<script\b(?=[^>]*\bid\s*=\s*["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'])[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return null;
  try {
    const state = JSON.parse(match[1]);
    return state && typeof state === 'object' ? state.__DEFAULT_SCOPE__ || null : null;
  } catch {
    return null;
  }
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function statValue(primary, secondary, key) {
  return numberOrNull(primary?.[key] ?? secondary?.[key]);
}

function canonicalTikTokProfileUrl(uniqueId, fallback) {
  if (!uniqueId || !/^[\w.-]+$/.test(String(uniqueId))) return fallback;
  return `https://www.tiktok.com/@${encodeURIComponent(uniqueId)}`;
}

function parseTikTokPageMetadata(html, sourceUrl, profileLink = isProfileUrl(sourceUrl)) {
  const scope = parseTikTokState(html);
  if (!scope) return null;

  if (profileLink) {
    const userInfo = scope['webapp.user-detail']?.userInfo;
    const user = userInfo?.user;
    if (!user || typeof user !== 'object') return null;
    const stats = userInfo.statsV2 || userInfo.stats || {};
    const uniqueId = user.uniqueId || user.unique_id || null;
    const nickname = user.nickname || user.nickName || uniqueId;
    const profileUrl = canonicalTikTokProfileUrl(uniqueId, sourceUrl);
    return {
      extractor: 'TikTok',
      extractor_key: 'TikTok',
      _type: 'profile',
      id: user.id || null,
      title: nickname,
      channel: nickname,
      uploader: uniqueId || nickname,
      username: uniqueId,
      user_id: uniqueId || user.id || null,
      channel_id: uniqueId || user.id || null,
      uploader_id: uniqueId || user.id || null,
      channel_url: profileUrl,
      uploader_url: profileUrl,
      webpage_url: profileUrl,
      channel_description: user.signature || '',
      channel_follower_count: statValue(stats, userInfo.stats, 'followerCount'),
      channel_following_count: statValue(stats, userInfo.stats, 'followingCount'),
      channel_likes_count: numberOrNull(stats.heartCount ?? stats.heart ?? userInfo.stats?.heartCount ?? userInfo.stats?.heart),
      channel_video_count: statValue(stats, userInfo.stats, 'videoCount'),
      channel_is_verified: typeof user.verified === 'boolean' ? user.verified : null,
    };
  }

  const item = scope['webapp.video-detail']?.itemInfo?.itemStruct;
  if (!item || typeof item !== 'object') return null;
  const videoId = String(item.id || '');
  const requestedId = new URL(sourceUrl).pathname.match(/\/video\/(\d+)/)?.[1];
  if (requestedId && videoId && requestedId !== videoId) return null;

  const author = item.author || {};
  const stats = item.statsV2 || item.stats || {};
  const authorStats = item.authorStatsV2 || item.authorStats || {};
  const uniqueId = author.uniqueId || author.unique_id || null;
  const profileUrl = canonicalTikTokProfileUrl(uniqueId, null);
  const video = item.video || {};
  return {
    extractor: 'TikTok',
    extractor_key: 'TikTok',
    _type: 'video',
    id: videoId || null,
    title: item.desc || null,
    description: item.desc || '',
    channel: author.nickname || uniqueId || null,
    uploader: uniqueId || author.nickname || null,
    username: uniqueId,
    user_id: uniqueId || author.id || null,
    channel_id: uniqueId || author.id || null,
    uploader_id: uniqueId || author.id || null,
    channel_url: profileUrl,
    uploader_url: profileUrl,
    webpage_url: sourceUrl,
    duration: numberOrNull(video.duration),
    timestamp: numberOrNull(item.createTime),
    view_count: statValue(stats, item.stats, 'playCount'),
    like_count: statValue(stats, item.stats, 'diggCount'),
    comment_count: statValue(stats, item.stats, 'commentCount'),
    share_count: statValue(stats, item.stats, 'shareCount'),
    save_count: statValue(stats, item.stats, 'collectCount'),
    channel_follower_count: statValue(authorStats, item.authorStats, 'followerCount'),
    channel_following_count: statValue(authorStats, item.authorStats, 'followingCount'),
    channel_likes_count: numberOrNull(authorStats.heartCount ?? authorStats.heart ?? item.authorStats?.heartCount ?? item.authorStats?.heart),
    channel_video_count: statValue(authorStats, item.authorStats, 'videoCount'),
    channel_is_verified: typeof author.verified === 'boolean' ? author.verified : null,
    channel_description: author.signature || '',
  };
}

async function extractTikTokPageMetadata(sourceUrl, profileLink, options = {}) {
  const { html } = await readPublicPage(sourceUrl, options);
  if (/couldn.t find this account|account not found|couldn.t find this video|video not found/i.test(html)) {
    throw Object.assign(new Error('TikTok no encontró ese contenido público.'), {
      code: profileLink ? 'PUBLIC_PROFILE_NOT_FOUND' : 'PUBLIC_VIDEO_NOT_FOUND',
    });
  }
  return parseTikTokPageMetadata(html, sourceUrl, profileLink);
}

function parsePublicPage(html, sourceUrl, profileLink) {
  const generic = parsePublicPageMetadata(html, sourceUrl, profileLink);
  const specific = isTikTokUrl(sourceUrl)
    ? parseTikTokPageMetadata(html, sourceUrl, profileLink)
    : isYouTubeUrl(sourceUrl) ? parseYouTubePageMetadata(html, sourceUrl, profileLink) : null;
  return mergeMissingMetadata(specific, generic);
}

function hasCompletePublicMetrics(info, profileLink, sourceUrl) {
  if (!info) return false;
  const root = metadataRoot(info);
  const platform = platformForUrl(sourceUrl);
  let fields;
  if (profileLink) {
    fields = platform === 'TikTok'
      ? ['channel_follower_count', 'channel_following_count', 'channel_likes_count', 'channel_video_count']
      : platform === 'YouTube'
        ? ['channel_follower_count', 'channel_view_count', 'channel_video_count']
        : ['channel_follower_count', 'channel_following_count', 'channel_video_count'];
  } else {
    fields = platform === 'TikTok'
      ? ['view_count', 'like_count', 'comment_count', 'share_count', 'save_count']
      : ['view_count', 'like_count', 'comment_count'];
  }
  return fields.every((field) => root[field] !== undefined && root[field] !== null && Number.isFinite(Number(root[field])));
}

function oEmbedEndpoint(sourceUrl) {
  const url = new URL(sourceUrl);
  let base;
  if (isTikTokUrl(sourceUrl)) base = 'https://www.tiktok.com/oembed';
  else if (isYouTubeUrl(sourceUrl)) base = 'https://www.youtube.com/oembed';
  else if (isXUrl(sourceUrl) && /\/status\/\d+(?:\/|$)/i.test(url.pathname)) base = 'https://publish.x.com/oembed';
  else return null;
  const endpoint = new URL(base);
  endpoint.searchParams.set('url', sourceUrl);
  if (isYouTubeUrl(sourceUrl)) endpoint.searchParams.set('format', 'json');
  return endpoint.href;
}

function textFromEmbedHtml(value) {
  const text = String(value || '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  return decodeHtmlEntities(text.replace(/\s+/g, ' ').trim());
}

async function fetchOEmbedMetadata(sourceUrl, profileLink, options = {}) {
  const endpoint = oEmbedEndpoint(sourceUrl);
  if (!endpoint) return null;
  let response;
  try {
    const fetcher = options.fetchPublicUrl || fetchPublicUrl;
    response = await fetcher(endpoint, {
      timeoutMs: options.timeoutMs || PUBLIC_PAGE_TIMEOUT_MS,
      maxRedirects: 2,
      headers: { accept: 'application/json', 'user-agent': PUBLIC_PAGE_USER_AGENT },
    });
    if (!response?.ok) {
      await response?.body?.cancel().catch(() => {});
      return null;
    }
    const text = await readBodyTextLimited(response.body, 1024 * 1024);
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') return null;

    const authorUrlCandidate = typeof data.author_url === 'string' ? data.author_url : null;
    const authorUrl = authorUrlCandidate && (isTikTokUrl(authorUrlCandidate) || isYouTubeUrl(authorUrlCandidate) || isXUrl(authorUrlCandidate))
      ? authorUrlCandidate : null;
    const authorHandle = authorUrl
      ? (new URL(authorUrl).pathname.match(/\/@?([\w.-]+)/)?.[1] || null)
      : null;
    const author = data.author_name || authorHandle || null;
    const productId = data.embed_product_id || new URL(sourceUrl).pathname.match(/\/(?:video|shorts)\/(\d+)/)?.[1] || null;
    const platform = platformForUrl(sourceUrl);
    const embedText = textFromEmbedHtml(data.html);
    const xStatusId = isXUrl(sourceUrl) ? new URL(sourceUrl).pathname.match(/\/status\/(\d+)/i)?.[1] : null;
    return {
      extractor: platform,
      extractor_key: platform,
      _type: profileLink ? 'profile' : 'video',
      id: productId || xStatusId,
      title: profileLink ? (author || data.title || null) : (data.title || embedText || null),
      description: !profileLink && embedText ? embedText : undefined,
      channel: author,
      uploader: authorHandle || author,
      username: authorHandle,
      user_id: authorHandle,
      channel_id: authorHandle,
      uploader_id: authorHandle,
      channel_url: authorUrl,
      uploader_url: authorUrl,
      webpage_url: sourceUrl,
      thumbnail: data.thumbnail_url || null,
    };
  } catch {
    await response?.body?.cancel().catch(() => {});
    return null;
  }
}

function mergeMissingMetadata(primary, fallback) {
  if (!fallback) return primary;
  const merged = { ...primary };
  for (const [key, value] of Object.entries(fallback)) {
    if ((merged[key] === undefined || merged[key] === null || merged[key] === '')
        && value !== undefined && value !== null && value !== '') merged[key] = value;
  }
  return merged;
}

function hasBasicMetadata(info, profileLink) {
  const root = metadataRoot(info);
  const hasCreator = Boolean(firstValue(root, ['channel', 'uploader', 'creator', 'artist']));
  if (profileLink) return hasCreator || Boolean(firstValue(root, ['title']));
  return Boolean(firstValue(root, ['title'])) && hasCreator;
}

function metadataFailure(error, { profileLink = false, isTikTok = false } = {}) {
  const detail = String(error?.stderr || error?.message || '');
  if (isTikTok && (error?.code === 'PUBLIC_PROFILE_NOT_FOUND' || error?.code === 'PUBLIC_VIDEO_NOT_FOUND'
      || error?.status === 404 || /unable to extract secondary user id|couldn.t find this (?:account|video)/i.test(detail))) {
    return new Error(profileLink
      ? 'TikTok no encontró ese perfil ni sus datos públicos. Verifica el @usuario y que la cuenta siga disponible públicamente; el bot no inicia sesión ni puede leer cuentas privadas o eliminadas.'
      : 'TikTok no encontró ese video ni sus datos públicos. Verifica el enlace y que el video siga disponible públicamente; el bot no inicia sesión ni puede leer contenido privado o eliminado.');
  }
  if (error?.code === 'ENOENT') return new Error('No encuentro yt-dlp y la página no ofreció metadatos públicos de respaldo. Estos comandos no inician sesión ni usan cookies.');
  if (error?.killed || error?.code === 'ETIMEDOUT') return new Error('La plataforma tardó demasiado en responder; inténtalo más tarde.');
  return new Error('No pude leer ese enlace. Confirma que el contenido sea público y que no pida iniciar sesión.');
}

async function extractPublicMetadata(value, options = {}) {
  let url;
  try { url = new URL(String(value)); } catch {
    throw new Error('Escribe un enlace público válido.');
  }
  let normalizedUrl = url.href;
  const allowed = (options.isAllowedLink || isAllowedLink)(normalizedUrl);
  if (!allowed) throw new Error('Ese sitio no está dentro de las plataformas públicas admitidas por el bot.');
  await (options.validateUrl || validatePublicDownloadUrl)(normalizedUrl);

  let profileLink = isProfileUrl(normalizedUrl);
  let pageInfo = null;
  let publicPageError = null;
  try {
    const { html, finalUrl } = await readPublicPage(normalizedUrl, options);
    normalizedUrl = resolveShortLink(normalizedUrl, finalUrl);
    profileLink = isProfileUrl(normalizedUrl);
    if (isTikTokUrl(normalizedUrl)
        && /couldn.t find this account|account not found|couldn.t find this video|video not found/i.test(html)) {
      throw Object.assign(new Error('TikTok no encontró ese contenido público.'), {
        code: profileLink ? 'PUBLIC_PROFILE_NOT_FOUND' : 'PUBLIC_VIDEO_NOT_FOUND',
      });
    }
    pageInfo = parsePublicPage(html, normalizedUrl, profileLink);
    if (pageInfo && hasCompletePublicMetrics(pageInfo, profileLink, normalizedUrl)) {
      return { info: pageInfo, profileLink, sourceUrl: normalizedUrl };
    }
  } catch (error) {
    publicPageError = error;
  }

  const args = [
    '--ignore-config', '--no-cookies', '--no-warnings', '--no-progress',
    '--socket-timeout', '15', '--dump-single-json', '--skip-download', '--ignore-no-formats-error',
    ...(profileLink ? ['--flat-playlist', '--playlist-end', '1'] : ['--no-playlist']),
    '--', profileLink ? youTubeChannelRoot(normalizedUrl) : normalizedUrl,
  ];
  let info = pageInfo;
  let metadataError = null;
  let proxy;
  try {
    proxy = await (options.startSafeEgressProxy || startSafeEgressProxy)();
    const stdout = await runMetadataCommand(
      proxyRunner(options.runner || execFile, proxy.url),
      options.ytDlpPath || ytDlpPath(),
      safeDownloaderArgs(args, proxy.url),
      options.timeoutMs || METADATA_TIMEOUT_MS,
    );
    const parsed = JSON.parse(stdout);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('metadata inválida');
    info = mergeMissingMetadata(parsed, pageInfo);
  } catch (error) {
    metadataError = error;
  } finally {
    await proxy?.close().catch(() => {});
  }

  if (info && hasCompletePublicMetrics(info, profileLink, normalizedUrl)) return { info, profileLink, sourceUrl: normalizedUrl };
  const fallback = await fetchOEmbedMetadata(normalizedUrl, profileLink, options);
  info = mergeMissingMetadata(info, fallback);
  if (info && (hasBasicMetadata(info, profileLink) || hasAnyMetadata(info))) {
    return { info, profileLink, sourceUrl: normalizedUrl };
  }
  if (metadataError) throw metadataFailure(
    publicPageError?.code === 'PUBLIC_PROFILE_NOT_FOUND' || publicPageError?.code === 'PUBLIC_VIDEO_NOT_FOUND'
      ? publicPageError : metadataError,
    { profileLink, isTikTok: isTikTokUrl(normalizedUrl) },
  );
  if (publicPageError) throw metadataFailure(publicPageError, { profileLink, isTikTok: isTikTokUrl(normalizedUrl) });
  throw new Error('La plataforma no devolvió información pública legible para ese enlace.');
}

function hasAnyMetadata(info) {
  const root = metadataRoot(info);
  return ['title', 'channel', 'uploader', 'creator', 'id', 'view_count', 'like_count', 'comment_count',
    'channel_follower_count', 'subscriber_count', 'username', 'description', 'channel_description']
    .some((key) => root?.[key] !== undefined && root[key] !== null && root[key] !== '');
}

function firstValue(object, keys) {
  for (const key of keys) {
    const value = object?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return null;
}

function displayValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return new Intl.NumberFormat('es').format(value);
  if (typeof value === 'string' && value.trim()) return value.trim().replace(/[\r\n]+/g, ' ').slice(0, 180);
  return 'No disponible';
}

function displayDuration(value) {
  if (!Number.isFinite(Number(value)) || Number(value) < 0) return 'No disponible';
  const seconds = Math.floor(Number(value));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function metadataRoot(info) {
  const entry = Array.isArray(info.entries) ? info.entries.find((item) => item && typeof item === 'object') : null;
  return entry ? { ...entry, ...info } : info;
}

function platformName(info) {
  const source = String(info.extractor_key || info.extractor || '').toLowerCase();
  if (source.includes('tiktok')) return 'TikTok';
  if (source.includes('youtube')) return 'YouTube';
  return displayValue(info.extractor || info.extractor_key);
}

function canonicalProfileUrl(info, fallback) {
  const candidates = [info?.uploader_url, info?.creator_url, info?.channel_url];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    try {
      const url = new URL(candidate);
      if (isTikTokUrl(candidate)) {
        const handle = url.pathname.match(/^\/@([\w.-]+)/)?.[1];
        if (handle) return `https://www.tiktok.com/@${handle}`;
      }
      if (isYouTubeUrl(candidate) && /youtube\.com$/i.test(url.hostname)) return candidate;
      if (isAllowedLink(candidate)) return candidate;
    } catch {}
  }
  return typeof fallback === 'string' && isAllowedLink(fallback) ? fallback : null;
}

function profileUser(info) {
  const url = canonicalProfileUrl(info, null);
  const tiktokHandle = url && isTikTokUrl(url) ? new URL(url).pathname.match(/^\/@([\w.-]+)/)?.[1] : null;
  const username = firstValue(info, ['username', 'unique_id']);
  if (username && isTikTokUrl(url || '')) return `@${String(username).replace(/^@/, '')}`;
  return username || (tiktokHandle ? `@${tiktokHandle}` : null)
    || firstValue(info, ['uploader_id', 'channel_id', 'user_id', 'id']);
}

function formatVideoInfo(info, sourceUrl) {
  const video = metadataRoot(info);
  const collabs = firstValue(video, ['collaborators', 'coauthors', 'co_authors']);
  const collaborators = Array.isArray(collabs)
    ? collabs.map((person) => typeof person === 'string' ? person : person?.name || person?.username).filter(Boolean)
    : [];
  const lines = [
    '*[BOT]* Información del video',
    `Plataforma: ${platformName(video)}`,
    `Título: ${displayValue(video.title)}`,
    `Creador: ${displayValue(firstValue(video, ['channel', 'uploader', 'creator', 'artist']))}`,
    `Perfil: ${displayValue(canonicalProfileUrl(video, firstValue(video, ['channel_url', 'uploader_url', 'creator_url'])))}`,
    `Duración: ${displayDuration(video.duration)}`,
    `Vistas: ${displayValue(firstValue(video, ['view_count']))}`,
    `Likes: ${displayValue(firstValue(video, ['like_count']))}`,
    `Comentarios: ${displayValue(firstValue(video, ['comment_count']))}`,
    `Compartidos: ${displayValue(firstValue(video, ['share_count']))}`,
    `Guardados: ${displayValue(firstValue(video, ['save_count', 'bookmark_count']))}`,
    `Reposts: ${displayValue(firstValue(video, ['repost_count']))}`,
    `Seguidores/suscriptores del creador: ${displayValue(firstValue(video, ['channel_follower_count', 'uploader_follower_count', 'follower_count', 'subscriber_count']))}`,
    `Likes acumulados del creador: ${displayValue(firstValue(video, ['channel_likes_count', 'uploader_likes_count', 'likes_count']))}`,
  ];
  if (video.id) lines.push(`ID del video: ${displayValue(video.id)}`);
  if (video.thumbnail) lines.push(`Miniatura: ${displayValue(video.thumbnail)}`);
  if (collaborators.length) lines.push(`Colaboradores declarados por la plataforma: ${collaborators.join(', ').slice(0, 250)}`);
  const mentions = firstValue(video, ['video_mention_list']);
  if (Array.isArray(mentions) && mentions.length) {
    lines.push(`Cuentas mencionadas (no confirma colaboración): ${mentions.map(displayValue).join(', ').slice(0, 250)}`);
  }
  if (['view_count', 'like_count', 'comment_count'].every((key) => video[key] === null || video[key] === undefined)) {
    lines.push(platformName(video) === 'YouTube'
      ? 'Nota: YouTube solo entregó datos básicos. Actualiza yt-dlp para intentar obtener métricas públicas; no hace falta iniciar sesión.'
      : 'Nota: la plataforma no entregó métricas públicas en esta consulta; confirma que el video esté disponible públicamente y prueba más tarde.');
  }
  lines.push(`Enlace: ${displayValue(video.webpage_url || sourceUrl)}`);
  return lines.join('\n');
}

function formatProfileInfo(info, sourceUrl, profileLink) {
  const profile = metadataRoot(info);
  const isDirectProfile = profileLink || info._type === 'playlist' || info._type === 'profile' || Array.isArray(info.entries);
  const creator = firstValue(profile, ['channel', 'uploader', 'creator', 'artist', 'title']);
  const lines = [
    '*[BOT]* Información pública del perfil',
    `Plataforma: ${platformName(profile)}`,
    `Creador: ${displayValue(creator)}`,
    `Usuario: ${displayValue(profileUser(profile))}`,
    `Perfil: ${displayValue(canonicalProfileUrl(profile, isDirectProfile ? sourceUrl : null))}`,
    `Seguidores/suscriptores: ${displayValue(firstValue(profile, ['channel_follower_count', 'uploader_follower_count', 'follower_count', 'subscriber_count']))}`,
    `Siguiendo: ${displayValue(firstValue(profile, ['channel_following_count', 'following_count']))}`,
    `Likes acumulados del creador: ${displayValue(firstValue(profile, ['channel_likes_count', 'uploader_likes_count', 'likes_count']))}`,
    `Vistas acumuladas del canal: ${displayValue(firstValue(profile, ['channel_view_count', 'uploader_view_count']))}`,
    `Videos publicados: ${displayValue(firstValue(profile, ['channel_video_count', 'uploader_video_count', 'video_count']))}`,
    `Verificado: ${typeof profile.channel_is_verified === 'boolean' || typeof profile.is_verified === 'boolean' || typeof profile.verified === 'boolean'
      ? ((profile.channel_is_verified ?? profile.is_verified ?? profile.verified) ? 'Sí' : 'No')
      : 'No disponible'}`,
  ];
  const description = firstValue(profile, ['channel_description', 'uploader_description', 'bio', 'bio_description', 'signature']);
  if (description) lines.push(`Descripción: ${displayValue(description)}`);
  if (['channel_follower_count', 'channel_following_count', 'channel_likes_count', 'channel_view_count', 'channel_video_count']
    .every((key) => profile[key] === null || profile[key] === undefined)) {
    lines.push(platformName(profile) === 'TikTok'
      ? 'Nota: TikTok no entregó las métricas públicas en esta consulta; confirma que el perfil siga disponible públicamente y prueba más tarde.'
      : 'Nota: no se encontraron métricas públicas del perfil en esta consulta; pueden estar ocultas o no disponibles en la plataforma.');
  }
  if (!isDirectProfile) lines.push(`Video consultado: ${displayValue(profile.title)}`);
  return lines.join('\n');
}

module.exports = {
  extractPublicMetadata,
  extractTikTokPageMetadata,
  parseTikTokPageMetadata,
  fetchOEmbedMetadata,
  formatVideoInfo,
  formatProfileInfo,
  displayValue,
  displayDuration,
  isProfileUrl,
  METADATA_TIMEOUT_MS,
};
