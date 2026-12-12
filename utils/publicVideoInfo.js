'use strict';

const { execFile } = require('node:child_process');
const { isAllowedLink, validatePublicDownloadUrl, ytDlpPath } = require('./linkMedia');
const { startSafeEgressProxy, safeDownloaderArgs, proxyRunner } = require('./safeEgressProxy');

const METADATA_TIMEOUT_MS = 45 * 1000;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;

function isProfileUrl(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  const path = url.pathname.replace(/\/+$/, '');
  if (/tiktok\.com$/i.test(url.hostname)) return /^\/@[\w.-]+$/i.test(path);
  if (/(^|\.)youtube\.com$/i.test(url.hostname)) {
    return /^\/@[\w.-]+$/i.test(path) || /^\/(?:channel|c|user)\/[^/]+$/i.test(path);
  }
  return false;
}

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

async function extractPublicMetadata(value, options = {}) {
  let url;
  try { url = new URL(String(value)); } catch {
    throw new Error('Escribe un enlace público válido.');
  }
  const normalizedUrl = url.href;
  const allowed = (options.isAllowedLink || isAllowedLink)(normalizedUrl);
  if (!allowed) throw new Error('Ese sitio no está dentro de las plataformas públicas admitidas por el bot.');
  await (options.validateUrl || validatePublicDownloadUrl)(normalizedUrl);

  const profileLink = isProfileUrl(normalizedUrl);
  const args = [
    '--ignore-config', '--no-cookies', '--no-warnings', '--no-progress',
    '--socket-timeout', '15', '--dump-single-json', '--skip-download', '--ignore-no-formats-error',
    ...(profileLink ? ['--flat-playlist', '--playlist-end', '1'] : ['--no-playlist']),
    '--', normalizedUrl,
  ];
  let stdout;
  let proxy;
  try {
    proxy = await startSafeEgressProxy();
    stdout = await runMetadataCommand(
      proxyRunner(options.runner || execFile, proxy.url),
      options.ytDlpPath || ytDlpPath,
      safeDownloaderArgs(args, proxy.url),
      options.timeoutMs || METADATA_TIMEOUT_MS,
    );
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('No encuentro yt-dlp. Instálalo con el comando de instalación del bot.');
    if (error.killed || error.code === 'ETIMEDOUT') throw new Error('La plataforma tardó demasiado en responder; inténtalo más tarde.');
    throw new Error('No pude leer ese enlace. Confirma que el contenido sea público y que no pida iniciar sesión.');
  } finally {
    await proxy?.close().catch(() => {});
  }
  try {
    const info = JSON.parse(stdout);
    if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('metadata inválida');
    return { info, profileLink, sourceUrl: normalizedUrl };
  } catch {
    throw new Error('La plataforma no devolvió información pública legible para ese enlace.');
  }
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
    `Perfil: ${displayValue(firstValue(video, ['channel_url', 'uploader_url', 'creator_url']))}`,
    `Duración: ${displayDuration(video.duration)}`,
    `Vistas: ${displayValue(firstValue(video, ['view_count']))}`,
    `Likes: ${displayValue(firstValue(video, ['like_count']))}`,
    `Comentarios: ${displayValue(firstValue(video, ['comment_count']))}`,
    `Compartidos: ${displayValue(firstValue(video, ['share_count']))}`,
    `Reposts: ${displayValue(firstValue(video, ['repost_count']))}`,
    `Seguidores/suscriptores del creador: ${displayValue(firstValue(video, ['channel_follower_count', 'uploader_follower_count', 'follower_count', 'subscriber_count']))}`,
    `Likes acumulados del creador: ${displayValue(firstValue(video, ['channel_likes_count', 'uploader_likes_count', 'likes_count']))}`,
  ];
  if (collaborators.length) lines.push(`Colaboradores declarados por la plataforma: ${collaborators.join(', ').slice(0, 250)}`);
  const mentions = firstValue(video, ['video_mention_list']);
  if (Array.isArray(mentions) && mentions.length) {
    lines.push(`Cuentas mencionadas (no confirma colaboración): ${mentions.map(displayValue).join(', ').slice(0, 250)}`);
  }
  lines.push(`Enlace: ${displayValue(video.webpage_url || sourceUrl)}`);
  return lines.join('\n');
}

function formatProfileInfo(info, sourceUrl, profileLink) {
  const profile = metadataRoot(info);
  const isDirectProfile = profileLink || info._type === 'playlist' || Array.isArray(info.entries);
  const creator = firstValue(profile, ['channel', 'uploader', 'creator', 'artist', 'title']);
  const lines = [
    '*[BOT]* Información pública del perfil',
    `Plataforma: ${platformName(profile)}`,
    `Creador: ${displayValue(creator)}`,
    `Usuario: ${displayValue(firstValue(profile, ['channel_id', 'uploader_id', 'user_id', 'id']))}`,
    `Perfil: ${displayValue(firstValue(profile, ['channel_url', 'uploader_url', 'creator_url']) || (isDirectProfile ? sourceUrl : null))}`,
    `Seguidores/suscriptores: ${displayValue(firstValue(profile, ['channel_follower_count', 'uploader_follower_count', 'follower_count', 'subscriber_count']))}`,
    `Likes acumulados del creador: ${displayValue(firstValue(profile, ['channel_likes_count', 'uploader_likes_count', 'likes_count']))}`,
    `Vistas acumuladas del canal: ${displayValue(firstValue(profile, ['channel_view_count', 'uploader_view_count']))}`,
    `Videos publicados: ${displayValue(firstValue(profile, ['channel_video_count', 'uploader_video_count', 'video_count', 'playlist_count']))}`,
    `Verificado: ${typeof profile.channel_is_verified === 'boolean' || typeof profile.is_verified === 'boolean' ? (profile.channel_is_verified ?? profile.is_verified ? 'Sí' : 'No') : 'No disponible'}`,
  ];
  const description = firstValue(profile, ['channel_description', 'uploader_description', 'bio', 'bio_description']);
  if (description) lines.push(`Descripción: ${displayValue(description)}`);
  if (!isDirectProfile) lines.push(`Video consultado: ${displayValue(profile.title)}`);
  return lines.join('\n');
}

module.exports = {
  extractPublicMetadata,
  formatVideoInfo,
  formatProfileInfo,
  displayValue,
  displayDuration,
  isProfileUrl,
  METADATA_TIMEOUT_MS,
};
