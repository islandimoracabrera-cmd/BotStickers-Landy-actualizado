'use strict';

const PLATFORM_HOSTS = {
  TikTok: ['tiktok.com'],
  YouTube: ['youtube.com', 'youtube-nocookie.com', 'youtu.be'],
  Facebook: ['facebook.com', 'fb.com', 'fb.watch'],
  X: ['x.com', 'twitter.com'],
  Instagram: ['instagram.com', 'instagr.am'],
  Pinterest: ['pin.it'],
};

function hostMatches(value, domains) {
  try {
    const hostname = new URL(value).hostname.toLowerCase().replace(/\.$/, '');
    return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function isTikTokUrl(value) { return hostMatches(value, PLATFORM_HOSTS.TikTok); }
function isYouTubeUrl(value) { return hostMatches(value, PLATFORM_HOSTS.YouTube); }
function isFacebookUrl(value) { return hostMatches(value, PLATFORM_HOSTS.Facebook); }
function isXUrl(value) { return hostMatches(value, PLATFORM_HOSTS.X); }
function isInstagramUrl(value) { return hostMatches(value, PLATFORM_HOSTS.Instagram); }
function isPinterestUrl(value) {
  if (hostMatches(value, PLATFORM_HOSTS.Pinterest)) return true;
  try { return /(^|\.)pinterest\.[a-z.]+$/i.test(new URL(value).hostname); } catch { return false; }
}

function platformForUrl(value) {
  if (isTikTokUrl(value)) return 'TikTok';
  if (isYouTubeUrl(value)) return 'YouTube';
  if (isFacebookUrl(value)) return 'Facebook';
  if (isXUrl(value)) return 'X';
  if (isInstagramUrl(value)) return 'Instagram';
  if (isPinterestUrl(value)) return 'Pinterest';
  return 'Video';
}

// Canal de YouTube, con o sin pestaña (/videos, /shorts, etc.).
const YOUTUBE_CHANNEL_PATH = /^(\/@[^/]+|\/(?:channel|c|user)\/[^/]+)(?:\/(?:featured|videos|shorts|streams|releases|playlists|community|posts|about))?$/i;

function youTubeChannelRoot(value) {
  if (!isYouTubeUrl(value)) return value;
  const url = new URL(value);
  const root = url.pathname.replace(/\/+$/, '').match(YOUTUBE_CHANNEL_PATH)?.[1];
  return root ? `${url.origin}${root}` : value;
}

function isProfileUrl(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const segments = path.split('/').filter(Boolean);
  if (isTikTokUrl(value)) return /^\/@[\w.-]+$/i.test(path);
  if (isYouTubeUrl(value)) {
    return YOUTUBE_CHANNEL_PATH.test(path);
  }
  if (isXUrl(value)) {
    if (/\/status\/\d+(?:\/|$)/i.test(path) || /^\/(?:i|intent|search|explore|home|notifications|messages|settings|hashtag|compose)(?:\/|$)/i.test(path)) return false;
    return segments.length === 1 || (segments.length === 2 && /^(?:media|with_replies|highlights|likes)$/i.test(segments[1]));
  }
  if (isInstagramUrl(value)) {
    if (segments.length !== 1 || /^(?:p|reel|reels|tv|stories|share|explore|accounts|direct|about|developer)$/i.test(segments[0])) return false;
    return /^[\w.]+$/.test(segments[0]);
  }
  if (isFacebookUrl(value)) {
    if (url.hostname.toLowerCase() === 'fb.watch') return false;
    if (/^\/profile\.php$/i.test(path)) return Boolean(url.searchParams.get('id'));
    if (/^\/(?:watch|reel|reels|videos|video\.php|photo\.php|permalink\.php|story\.php|share|groups|events|marketplace)(?:\/|$)/i.test(path)) return false;
    if (/\/(?:videos|reel|reels|posts|photos|permalink|watch|story)\/\d+/i.test(path)) return false;
    return segments.length === 1 && /^[\w.-]+$/.test(segments[0]);
  }
  if (isPinterestUrl(value)) {
    if (/(^|\.)pin\.it$/i.test(url.hostname)) return false;
    return segments.length === 1 && !/^pin$/i.test(segments[0]);
  }
  return false;
}

function decodeHtmlEntities(value) {
  return String(value || '').replace(/&(#(?:x[\da-f]+|\d+)|amp|quot|apos|lt|gt|nbsp);/gi, (entity, token) => {
    const lower = token.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'nbsp') return ' ';
    try {
      const codePoint = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
    } catch {
      return entity;
    }
  });
}

function htmlAttribute(tag, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(tag || '').match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match ? decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '') : null;
}

function readMetaTags(html) {
  const values = new Map();
  for (const tag of String(html || '').match(/<meta\b[^>]*>/gi) || []) {
    const key = (htmlAttribute(tag, 'property') || htmlAttribute(tag, 'name') || htmlAttribute(tag, 'itemprop') || '').trim().toLowerCase();
    const content = htmlAttribute(tag, 'content');
    if (key && content && !values.has(key)) values.set(key, content.trim());
  }
  return values;
}

function metaValue(meta, names) {
  for (const name of names) {
    const value = meta.get(name.toLowerCase());
    if (value) return value;
  }
  return null;
}

function numberValue(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim().replace(/\s/g, '');
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
  }
  const compact = text.match(/^([\d.,]+)([KMB])?$/i);
  if (!compact) return null;
  let numeric = compact[1];
  if (numeric.includes(',') && numeric.includes('.')) {
    const lastComma = numeric.lastIndexOf(',');
    const lastDot = numeric.lastIndexOf('.');
    const decimalIndex = Math.max(lastComma, lastDot);
    const fractionLength = numeric.length - decimalIndex - 1;
    numeric = fractionLength === 3 ? numeric.replace(/[,.]/g, '') : `${numeric.slice(0, decimalIndex).replace(/[,.]/g, '')}.${numeric.slice(decimalIndex + 1)}`;
  } else if (/[,.]/.test(numeric)) {
    const separator = numeric.includes(',') ? ',' : '.';
    const chunks = numeric.split(separator);
    numeric = chunks.length > 2 || (chunks.at(-1).length === 3 && chunks[0].length <= 3)
      ? chunks.join('') : chunks.join('.');
  }
  const base = Number(numeric);
  if (!Number.isFinite(base)) return null;
  const multiplier = { k: 1e3, m: 1e6, b: 1e9 }[String(compact[2] || '').toLowerCase()] || 1;
  return Math.round(base * multiplier);
}

// Cifras como "1.2K subscribers", "12 mil suscriptores" o "3,4 M de vistas".
function countFromText(value) {
  const match = textFromValue(value).match(/(\d(?:[\d.,]|\s(?=\d{3}\b))*)\s*(mil\s+millones|mil\s+M\b|millones|millón|mil\b|[KMB]\b)?/i);
  if (!match) return null;
  const unit = String(match[2] || '').toLowerCase().replace(/\s+/g, ' ');
  const suffix = !unit ? '' : unit === 'mil' || unit === 'k' ? 'K'
    : unit === 'mil m' || unit === 'mil millones' || unit === 'b' ? 'B' : 'M';
  return numberValue(`${match[1].replace(/[.,]+$/, '')}${suffix}`);
}

// Cabecera nueva de YouTube: las cifras vienen como textos sueltos.
function findHeaderText(value, pattern) {
  if (!value || typeof value !== 'object') return null;
  for (const [key, nested] of Object.entries(value)) {
    if ((key === 'content' || key === 'simpleText') && typeof nested === 'string' && pattern.test(nested)) return nested;
    const found = findHeaderText(nested, pattern);
    if (found) return found;
  }
  return null;
}

function textFromValue(value) {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (!value || typeof value !== 'object') return '';
  if (typeof value.simpleText === 'string') return value.simpleText;
  if (typeof value.text === 'string') return value.text;
  if (Array.isArray(value.runs)) return value.runs.map((item) => item?.text || '').join('');
  if (Array.isArray(value)) return value.map(textFromValue).filter(Boolean).join(' ');
  return '';
}

function parseDuration(value) {
  if (typeof value === 'number' || /^\d+(?:\.\d+)?$/.test(String(value || ''))) return numberValue(value);
  const match = String(value || '').match(/^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!match) return null;
  return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
}

function dateToUnix(value) {
  if (!value) return null;
  const numeric = numberValue(value);
  if (numeric !== null && numeric > 1e9) return numeric > 1e12 ? Math.floor(numeric / 1000) : numeric;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

function flattenJson(value, output = []) {
  if (Array.isArray(value)) {
    for (const item of value) flattenJson(item, output);
  } else if (value && typeof value === 'object') {
    output.push(value);
    for (const [key, nested] of Object.entries(value)) {
      if (key !== '@context') flattenJson(nested, output);
    }
  }
  return output;
}

function parseJsonLd(html) {
  const values = [];
  const scripts = String(html || '').matchAll(/<script\b(?=[^>]*\btype\s*=\s*["']application\/ld\+json["'])[^>]*>([\s\S]*?)<\/script>/gi);
  for (const match of scripts) {
    try { flattenJson(JSON.parse(match[1].trim()), values); } catch {}
  }
  return values;
}

function schemaTypes(value) {
  const raw = value?.['@type'];
  return (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map((item) => String(item).split(/[\/#]/).pop().toLowerCase());
}

function findJsonBlock(html, variableName) {
  const pattern = new RegExp(`${variableName}\\s*(?:=|:)\\s*`, 'g');
  const source = String(html || '');
  let match;
  while ((match = pattern.exec(source))) {
    const start = source.indexOf('{', pattern.lastIndex);
    if (start < 0) return null;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let index = start; index < source.length; index += 1) {
      const char = source[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
        continue;
      }
      if (char === '"') quoted = true;
      else if (char === '{') depth += 1;
      else if (char === '}' && --depth === 0) {
        try { return JSON.parse(source.slice(start, index + 1)); } catch { break; }
      }
    }
    pattern.lastIndex = match.index + match[0].length;
  }
  return null;
}

function findFirstDeepValue(value, wantedKey) {
  const wanted = new Set(wantedKey.map((key) => key.toLowerCase()));
  const visited = new Set();
  const queue = [value];
  while (queue.length) {
    const current = queue.pop();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    for (const [key, nested] of Object.entries(current)) {
      if (wanted.has(key.toLowerCase()) && nested !== null && nested !== undefined) return nested;
      if (nested && typeof nested === 'object') queue.push(nested);
    }
  }
  return null;
}

function normalizeInteractionName(value) {
  const type = String(value?.['@type'] || value || '').toLowerCase();
  if (type.includes('watch') || type.includes('view')) return 'view_count';
  if (type.includes('like') || type.includes('love')) return 'like_count';
  if (type.includes('comment')) return 'comment_count';
  if (type.includes('share')) return 'share_count';
  if (type.includes('save') || type.includes('bookmark')) return 'save_count';
  return null;
}

function parsePublicPageMetadata(html, sourceUrl, profileLink = isProfileUrl(sourceUrl)) {
  const source = String(html || '');
  const meta = readMetaTags(source);
  const structured = parseJsonLd(source);
  const platform = platformForUrl(sourceUrl);
  const videoObject = structured.find((entry) => schemaTypes(entry).includes('videoobject')) || {};
  const profileObject = structured.find((entry) => schemaTypes(entry).some((type) => ['person', 'organization', 'profilepage'].includes(type))) || {};
  const authorObject = videoObject.author || profileObject.author || profileObject || {};
  const authorName = typeof authorObject === 'string' ? authorObject : textFromValue(authorObject.name || authorObject.alternateName);
  const authorUrl = typeof authorObject === 'object' ? (authorObject.url || authorObject.sameAs) : null;
  const usernameFromPath = profileLink ? new URL(sourceUrl).pathname.split('/').filter(Boolean).at(-1)?.replace(/^@/, '') : null;
  const username = metaValue(meta, ['profile:username', 'twitter:creator'])?.replace(/^@/, '')
    || (authorName.match(/@([\w.-]+)/)?.[1]) || usernameFromPath || null;
  const info = {
    extractor: platform,
    extractor_key: platform,
    _type: profileLink ? 'profile' : 'video',
    webpage_url: sourceUrl,
  };

  const title = profileLink
    ? (metaValue(meta, ['og:title', 'twitter:title']) || textFromValue(profileObject.name) || authorName || username)
    : (textFromValue(videoObject.name) || metaValue(meta, ['og:title', 'twitter:title', 'title'])
      || source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || null);
  if (title) info.title = decodeHtmlEntities(title).trim();
  const description = textFromValue(videoObject.description) || textFromValue(profileObject.description)
    || metaValue(meta, ['og:description', 'twitter:description', 'description', 'description']);
  if (description) {
    if (profileLink) info.channel_description = decodeHtmlEntities(description).trim();
    else info.description = decodeHtmlEntities(description).trim();
  }

  const thumbnail = textFromValue(videoObject.thumbnailUrl) || metaValue(meta, ['og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']);
  if (thumbnail) info.thumbnail = thumbnail;
  const duration = parseDuration(videoObject.duration) ?? parseDuration(metaValue(meta, ['video:duration', 'og:video:duration', 'twitter:player:duration']));
  if (duration !== null) info.duration = duration;
  const published = videoObject.uploadDate || videoObject.datePublished || metaValue(meta, ['article:published_time', 'og:video:release_date', 'date']);
  if (published) info.timestamp = dateToUnix(published);

  const creator = profileLink
    ? (textFromValue(profileObject.name) || authorName || metaValue(meta, ['author', 'article:author']) || title || username)
    : (authorName || metaValue(meta, ['author', 'article:author']));
  if (creator) {
    info.channel = decodeHtmlEntities(creator).trim();
    info.uploader = info.channel;
    info.creator = info.channel;
  }
  if (username) {
    info.username = username;
    info.uploader_id = username;
    info.channel_id = username;
  }
  const creatorProfileUrl = Array.isArray(authorUrl) ? authorUrl[0] : authorUrl;
  if (creatorProfileUrl && typeof creatorProfileUrl === 'string') {
    info.channel_url = creatorProfileUrl;
    info.uploader_url = creatorProfileUrl;
  } else if (profileLink) {
    info.channel_url = sourceUrl;
    info.uploader_url = sourceUrl;
  }

  for (const statistic of (Array.isArray(videoObject.interactionStatistic) ? videoObject.interactionStatistic : [videoObject.interactionStatistic])) {
    const metric = normalizeInteractionName(statistic?.interactionType);
    const count = numberValue(statistic?.userInteractionCount);
    if (metric && count !== null && info[metric] === undefined) info[metric] = count;
  }
  if (!profileLink) {
    const metricNames = {
      view_count: ['interactionCount', 'viewCount', 'playCount'],
      like_count: ['likeCount', 'diggCount'],
      comment_count: ['commentCount'],
      share_count: ['shareCount'],
      save_count: ['saveCount', 'bookmarkCount'],
    };
    for (const [metric, keys] of Object.entries(metricNames)) {
      const value = findFirstDeepValue(videoObject, keys);
      const count = numberValue(value);
      if (count !== null) info[metric] = count;
    }
  }

  for (const entry of structured) {
    for (const statistic of (Array.isArray(entry.interactionStatistic) ? entry.interactionStatistic : [entry.interactionStatistic])) {
      const metric = normalizeInteractionName(statistic?.interactionType);
      const count = numberValue(statistic?.userInteractionCount);
      if (metric && count !== null && info[metric] === undefined) info[metric] = count;
    }
  }

  const publicCountTags = profileLink ? {
    channel_follower_count: ['profile:followers', 'profile:follower_count', 'og:followers', 'twitter:followers_count'],
    channel_following_count: ['profile:following', 'profile:following_count'],
    channel_likes_count: ['profile:likes', 'profile:like_count'],
    channel_video_count: ['profile:videos', 'profile:video_count'],
  } : {
    view_count: ['video:view_count', 'og:video:view_count'],
    like_count: ['video:like_count'],
    comment_count: ['video:comment_count'],
  };
  for (const [field, keys] of Object.entries(publicCountTags)) {
    const count = numberValue(metaValue(meta, keys));
    if (count !== null) info[field] = count;
  }

  // Instagram publica sus cifras como texto: "10 Followers, 5 Following, 3 Posts".
  if (profileLink && platform === 'Instagram') {
    const summary = info.channel_description || '';
    const labels = {
      channel_follower_count: 'followers|seguidores',
      channel_following_count: 'following|seguidos',
      channel_video_count: 'posts|publicaciones',
    };
    for (const [field, label] of Object.entries(labels)) {
      const found = summary.match(new RegExp(`(\\d[\\d.,]*(?:\\s?(?:mil|mill?\\.?|[KMB]))?)\\s+(?:${label})\\b`, 'i'));
      const count = found ? countFromText(found[1]) : null;
      if (count !== null && info[field] === undefined) info[field] = count;
    }
  }

  if (profileLink) {
    const stats = {
      channel_follower_count: ['followerCount', 'followersCount', 'subscriberCount', 'subscribersCount'],
      channel_following_count: ['followingCount', 'followingsCount'],
      channel_likes_count: ['heartCount', 'likesCount', 'likeCount'],
      channel_video_count: ['videoCount', 'videosCount'],
      channel_view_count: ['viewCount', 'viewsCount'],
    };
    for (const [field, keys] of Object.entries(stats)) {
      const count = numberValue(findFirstDeepValue(profileObject, keys));
      if (count !== null && info[field] === undefined) info[field] = count;
    }
    const verified = findFirstDeepValue(profileObject, ['verified', 'isVerified']);
    if (typeof verified === 'boolean') info.channel_is_verified = verified;
  }

  const hasData = Object.entries(info).some(([key, value]) => key !== 'extractor' && key !== 'extractor_key' && key !== '_type' && key !== 'webpage_url'
    && value !== null && value !== undefined && value !== '');
  return hasData ? info : null;
}

function parseYouTubePageMetadata(html, sourceUrl, profileLink = isProfileUrl(sourceUrl)) {
  const player = findJsonBlock(html, 'ytInitialPlayerResponse');
  const initialData = findJsonBlock(html, 'ytInitialData');
  const info = {
    extractor: 'YouTube',
    extractor_key: 'YouTube',
    _type: profileLink ? 'profile' : 'video',
    webpage_url: sourceUrl,
  };
  const details = player?.videoDetails || {};
  const microformat = player?.microformat?.playerMicroformatRenderer || {};

  if (!profileLink && Object.keys(details).length) {
    info.id = details.videoId || new URL(sourceUrl).searchParams.get('v') || null;
    info.title = details.title || null;
    info.description = details.shortDescription || null;
    info.channel = details.author || null;
    info.uploader = details.author || null;
    info.channel_id = details.channelId || null;
    info.uploader_id = details.channelId || null;
    if (details.channelId) {
      info.channel_url = `https://www.youtube.com/channel/${encodeURIComponent(details.channelId)}`;
      info.uploader_url = info.channel_url;
    }
    info.view_count = numberValue(details.viewCount);
    info.duration = numberValue(details.lengthSeconds);
    const thumbnails = details.thumbnail?.thumbnails || [];
    if (thumbnails.length) info.thumbnail = thumbnails.at(-1).url;
    info.timestamp = dateToUnix(microformat.publishDate || microformat.uploadDate);
  }

  const metadata = findFirstDeepValue(initialData, ['channelMetadataRenderer']) || {};
  const channelName = textFromValue(metadata.title || findFirstDeepValue(initialData, ['ownerChannelName']));
  const channelUrl = metadata.vanityChannelUrl || metadata.canonicalBaseUrl
    || (metadata.externalId ? `/channel/${metadata.externalId}` : null);
  const canonicalChannelUrl = channelUrl ? new URL(channelUrl, 'https://www.youtube.com').href : (profileLink ? sourceUrl : null);
  // Solo cabecera y "Acerca de": el resto de la página repite estas claves
  // para videos, listas y canales recomendados.
  const header = initialData?.header;
  const about = findFirstDeepValue(initialData, ['aboutChannelViewModel', 'channelAboutFullMetadataRenderer']);
  const subscriberText = findFirstDeepValue(header, ['subscriberCountText'])
    || about?.subscriberCountText
    || findHeaderText(header, /\d.*(?:subscribers?|suscriptor(?:es)?)$/i)
    || (profileLink ? null : findFirstDeepValue(initialData, ['subscriberCountText']));
  const subscribers = countFromText(subscriberText);
  const videoCount = profileLink ? countFromText(about?.videoCountText
    || findFirstDeepValue(header, ['videosCountText', 'videoCountText'])
    || findHeaderText(header, /\d.*v[ií]deos?$/i)) : null;
  const channelViews = profileLink ? countFromText(about?.viewCountText
    || findFirstDeepValue(header, ['viewCountText'])) : null;
  const channelDescription = metadata.description || findFirstDeepValue(initialData, ['channelAboutFullMetadataRenderer'])?.description?.simpleText;

  if (profileLink || channelName || subscriberText) {
    if (channelName) {
      info.title = info.title || channelName;
      info.channel = channelName;
      info.uploader = channelName;
    }
    if (canonicalChannelUrl) {
      info.channel_url = canonicalChannelUrl;
      info.uploader_url = canonicalChannelUrl;
    }
    if (metadata.externalId) {
      info.channel_id = metadata.externalId;
      info.uploader_id = metadata.externalId;
    }
    if (subscribers !== null) info.channel_follower_count = subscribers;
    if (videoCount !== null) info.channel_video_count = videoCount;
    if (channelViews !== null) info.channel_view_count = channelViews;
    if (channelDescription) info.channel_description = channelDescription;
  }

  const hasData = Object.entries(info).some(([key, value]) => key !== 'extractor' && key !== 'extractor_key' && key !== '_type' && key !== 'webpage_url'
    && value !== null && value !== undefined && value !== '');
  return hasData ? info : null;
}

module.exports = {
  isTikTokUrl,
  isYouTubeUrl,
  isFacebookUrl,
  isXUrl,
  isInstagramUrl,
  isPinterestUrl,
  platformForUrl,
  isProfileUrl,
  youTubeChannelRoot,
  decodeHtmlEntities,
  parsePublicPageMetadata,
  parseYouTubePageMetadata,
  numberValue,
};
