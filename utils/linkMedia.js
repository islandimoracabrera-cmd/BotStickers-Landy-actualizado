'use strict';

// Descarga videos e imágenes con yt-dlp; usa Instaloader para links de sticker de Instagram.
// Los links de descarga de Instagram prueban yt-dlp primero y conservan Instaloader como respaldo.

const { execFile } = require('child_process');
const { lookup } = require('node:dns/promises');
const { existsSync, createWriteStream } = require('fs');
const fsp = require('fs/promises');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const os = require('os');
const path = require('path');
const { isIP } = require('node:net');
const { filepathTemp } = require('./common');
const { resolveFfmpegPath, resolveFfprobePath } = require('./ffmpegBin');
const { execFfmpeg } = require('./ffmpegQueue');
const { MAX_STICKER_VIDEO_SECONDS } = require('./stickerAudio');
const { MAX_VIDEO_DOWNLOAD_BYTES, MAX_VIDEO_DOWNLOAD_SECONDS } = require('./videoDownloadLimits');

const URL_RE = /https?:\/\/[^\s<>"“”]+/i;
const DOWNLOAD_TIMEOUT_MS = 90 * 1000;
const COMMAND_DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const CROPDETECT_TIMEOUT_MS = 30 * 1000;
const BORDER_MIN_PX = 8; // menos que esto no cuenta como borde
const TOP_BIAS = 0.2; // 0 = pegado arriba, 0.5 = centro exacto
const ALLOWED_HOSTS = [
  'tiktok.com',
  'facebook.com', 'fb.com', 'fb.watch',
  'x.com', 'twitter.com',
];
const INSTAGRAM_HOSTS = ['instagram.com', 'instagr.am'];
// Mismos dominios que acepta yt-dlp para Pinterest, más pin.it (links cortos).
const PINTEREST_HOSTS = [
  'com', 'fr', 'de', 'ch', 'jp', 'cl', 'ca', 'it', 'co.uk', 'nz', 'ru', 'com.au', 'at', 'pt', 'co.kr', 'es',
  'com.mx', 'dk', 'ph', 'th', 'com.uy', 'co', 'nl', 'info', 'kr', 'ie', 'vn', 'com.vn', 'ec', 'mx', 'in',
  'pe', 'co.at', 'hu', 'co.in', 'co.nz', 'id', 'com.ec', 'com.py', 'tw', 'be', 'uk', 'com.bo', 'com.pe',
].map((tld) => `pinterest.${tld}`);
const PIN_PATH_RE = /\/pin\/(?:[\w-]+--)?\d+/;
const YOUTUBE_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];
// Un video suelto: watch?v=, /shorts/, /live/, /embed/ o youtu.be/<id>. Canales y listas no.
const YT_ID_RE = /^[\w-]{11}$/;
const SITES_TEXT = 'TikTok, Facebook, X, YouTube, Instagram o Pinterest';
const DCG_SITES_TEXT = 'YouTube, TikTok, Pinterest y otros sitios públicos compatibles con yt-dlp';
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const MAX_YTDLP_SOURCE_BYTES = 512 * 1024 * 1024;
const MAX_YTDLP_TEMP_BYTES = 768 * 1024 * 1024;
const MAX_SOUND_STICKER_TEMP_BYTES = 160 * 1024 * 1024;
const MAX_AUDIO_TEMP_BYTES = 100 * 1024 * 1024;
const MAX_DCG_TEMP_BYTES = 2 * 1024 * 1024 * 1024;
const IG_SHORTCODE_RE = /\/(?:p|reels?|tv)\/([A-Za-z0-9_-]{5,})/;
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp']);
const MISSING_MSG = `Falta yt-dlp. Instálalo con: ${process.env.PREFIX?.includes('com.termux') ? 'pkg install -y yt-dlp' : 'python3 -m pip install --user yt-dlp'}`;
const IG_MISSING_MSG = `Falta instaloader. Instálalo con: ${process.env.PREFIX?.includes('com.termux') ? 'pkg install -y python && python -m pip install instaloader' : 'python3 -m pip install --user instaloader'}`;
let ytDlpMissing = false;
let instaloaderMissing = false;

/** Mensaje si falta el programa que baja ese link, o null si está instalado. */
function missingToolMsg(url) {
  if (isInstagramLink(url)) return instaloaderMissing ? IG_MISSING_MSG : null;
  return ytDlpMissing ? MISSING_MSG : null;
}

/** Ruta de yt-dlp: YTDLP_PATH, bin/yt-dlp del proyecto o el del sistema. */
function ytDlpPath() {
  if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH;
  const local = path.join(__dirname, '..', 'bin', 'yt-dlp');
  const user = path.join(os.homedir(), '.local', 'bin', 'yt-dlp');
  return existsSync(local) ? local : existsSync(user) ? user : 'yt-dlp';
}

/** Ruta de instaloader: INSTALOADER_PATH, bin/instaloader del proyecto o el del sistema. */
function instaloaderPath() {
  if (process.env.INSTALOADER_PATH) return process.env.INSTALOADER_PATH;
  const local = path.join(__dirname, '..', 'bin', 'instaloader');
  const user = path.join(os.homedir(), '.local', 'bin', 'instaloader');
  return existsSync(local) ? local : existsSync(user) ? user : 'instaloader';
}

execFile(ytDlpPath(), ['--version'], { timeout: 30 * 1000 }, (err) => {
  if (err?.code === 'ENOENT') ytDlpMissing = true;
});
execFile(instaloaderPath(), ['--version'], { timeout: 30 * 1000 }, (err) => {
  if (err?.code === 'ENOENT') instaloaderMissing = true;
});

function hostMatches(url, hosts) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hosts.some((d) => host === d || host.endsWith(`.${d}`));
}

function isInstagramLink(url) {
  return hostMatches(url, INSTAGRAM_HOSTS);
}

function isPinterestLink(url) {
  return hostMatches(url, PINTEREST_HOSTS);
}

function isAllowedLink(url) {
  return hostMatches(url, ALLOWED_HOSTS) || hostMatches(url, YOUTUBE_HOSTS)
    || isInstagramLink(url) || isPinterestLink(url) || hostMatches(url, ['pin.it']);
}

function isPublicIpAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const octets = address.split('.').map(Number);
    const [a, b, c] = octets;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 168)) return false;
    if (a === 192 && b === 88 && c === 99) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (version === 6) {
    const words = address.toLowerCase().split(':');
    const first = Number.parseInt(words[0] || '0', 16);
    const second = Number.parseInt(words[1] || '0', 16);
    // Global unicast 2000::/3 only; exclude documentation, reserved and 6to4 ranges.
    return first >= 0x2000 && first <= 0x3fff
      && !(first === 0x2001 && (second <= 0x01ff || second === 0x0db8))
      && first !== 0x2002 && first !== 0x3fff;
  }
  return false;
}

async function validatePublicDownloadUrl(value) {
  let url;
  try { url = new URL(value); } catch {
    throw Object.assign(new Error('Ese link no es válido.'), { userMsg: 'Ese link no es válido.' });
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw Object.assign(new Error('URL no permitida'), { userMsg: 'Usa un enlace público HTTP o HTTPS, sin usuario ni contraseña.' });
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw Object.assign(new Error('host local no permitido'), { userMsg: 'Por seguridad solo se admiten enlaces a sitios públicos.' });
  }
  const literalVersion = isIP(hostname);
  let addresses;
  try {
    addresses = literalVersion
      ? [{ address: hostname }]
      : await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw Object.assign(new Error('no se pudo resolver el host'), { userMsg: 'No pude encontrar ese sitio. Revisa el enlace y prueba otra vez.' });
  }
  if (!addresses.length || addresses.some(({ address }) => !isPublicIpAddress(address))) {
    throw Object.assign(new Error('host privado o reservado no permitido'), { userMsg: 'Por seguridad solo se admiten enlaces a sitios públicos.' });
  }
}

function isYouTubeVideoLink(url) {
  const u = new URL(url);
  if (hostMatches(url, ['youtu.be'])) return YT_ID_RE.test(u.pathname.split('/')[1] || '');
  if (u.pathname === '/watch') return YT_ID_RE.test(u.searchParams.get('v') || '');
  const m = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/?#]+)/);
  return !!m && YT_ID_RE.test(m[1]);
}

/** Primer link http(s) del texto, o null. */
function findLink(text) {
  const m = String(text || '').match(URL_RE);
  return m ? m[0] : null;
}

/**
 * Quita el link y la palabra "completo" del mensaje.
 * @returns {{ body: string, full: boolean }} body limpio (sigue empezando por el comando) y si pidió el video completo
 */
function parseLinkBody(text) {
  const noLink = String(text || '').replace(URL_RE, ' ');
  const full = /(^|\s)completo(\s|$)/i.test(noLink);
  const body = noLink.replace(/(^|\s)completo(?=\s|$)/gi, ' ').replace(/\s+/g, ' ').trim();
  return { body, full };
}

function run(runner, bin, args, timeout) {
  return new Promise((resolve, reject) => {
    runner(bin, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || '');
        err.stdout = String(stdout || '');
        return reject(err);
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function runWithDirectorySizeLimit(runner, bin, args, timeout, dir, maxBytes, pollMs = 100, filePrefix = '') {
  return new Promise((resolve, reject) => {
    let child;
    let monitor;
    let killTimer;
    let exceeded = false;
    let checking = false;
    const checkSize = async () => {
      if (checking || exceeded) return;
      checking = true;
      try {
        const names = await fsp.readdir(dir);
        let totalBytes = 0;
        for (const name of names) {
          if (filePrefix && !name.startsWith(filePrefix)) continue;
          const stat = await fsp.stat(path.join(dir, name)).catch(() => null);
          if (stat?.isFile()) totalBytes += stat.size;
          if (totalBytes > maxBytes) {
            exceeded = true;
            child?.kill('SIGTERM');
            killTimer = setTimeout(() => child?.kill('SIGKILL'), 1500);
            break;
          }
        }
      } catch {}
      finally { checking = false; }
    };

    try {
      child = runner(bin, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (monitor) clearInterval(monitor);
        if (killTimer) clearTimeout(killTimer);
        if (exceeded) {
          const error = new Error('archivo superó el máximo temporal durante la descarga');
          error.tooBig = true;
          error.stderr = String(stderr || '');
          return reject(error);
        }
        if (err) {
          err.stderr = String(stderr || '');
          err.stdout = String(stdout || '');
          return reject(err);
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
      monitor = setInterval(() => { void checkSize(); }, pollMs);
      void checkSize();
    } catch (error) {
      if (monitor) clearInterval(monitor);
      if (killTimer) clearTimeout(killTimer);
      reject(error);
    }
  });
}

/** yt-dlp toma --ffmpeg-location como ruta; si es solo "ffmpeg" (del PATH) lo busca él mismo. */
function ffmpegLocationArgs() {
  const bin = resolveFfmpegPath();
  return path.isAbsolute(bin) || bin.includes('/') || bin.includes('\\') ? ['--ffmpeg-location', bin] : [];
}

function videoFormatSelector(withSound, forDownload) {
  return withSound && !forDownload ? 'b/bv+ba' : 'b/bv*+ba/bv*';
}

function stickerDownloadArgs(withSound, forDownload) {
  if (forDownload) return ['--max-filesize', '512M', '--download-sections', `*0-${MAX_VIDEO_DOWNLOAD_SECONDS}`, '--break-match-filters', '!is_live'];
  if (withSound) return ['--max-filesize', '80M', '--break-match-filters', '!is_live'];
  return ['--max-filesize', '512M', '--download-sections', `*0-${MAX_STICKER_VIDEO_SECONDS}`, '--break-match-filters', '!is_live'];
}

function originalVideoArgs(durationSeconds = null) {
  if (durationSeconds !== null && (!Number.isSafeInteger(durationSeconds) || durationSeconds < 1)) {
    throw new RangeError('La duración de descarga debe ser un entero positivo en segundos.');
  }
  return [
    '--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '-f', 'bv*+ba/b', '--merge-output-format', 'mp4',
    ...(durationSeconds === null ? [] : ['--download-sections', `*0-${durationSeconds}`]),
    '--break-match-filters', '!is_live',
  ];
}

function isDcgCompatibleMediaInfo(info, file) {
  const formatNames = String(info?.format?.format_name || '').split(',');
  const streams = Array.isArray(info?.streams) ? info.streams : [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  return path.extname(file).toLowerCase() === '.mp4'
    && formatNames.includes('mp4')
    && video?.codec_name === 'h264'
    && video?.pix_fmt === 'yuv420p'
    && (!audio || (audio.codec_name === 'aac' && (!audio.profile || audio.profile === 'LC')));
}

async function ensureDcgCompatibleVideo(file, base) {
  let info;
  try {
    const probed = await run(execFile, resolveFfprobePath(), [
      '-v', 'error', '-show_entries', 'format=format_name:stream=codec_type,codec_name,pix_fmt,profile',
      '-of', 'json', '--', file,
    ], 30 * 1000);
    info = JSON.parse(probed.stdout);
  } catch (error) {
    const message = error.code === 'ENOENT'
      ? 'No encontré ffprobe. Reinstala ffmpeg en Termux y vuelve a probar.'
      : 'No pude comprobar los códecs del video descargado.';
    throw Object.assign(new Error(`ffprobe: ${error.message || error}`), { userMsg: message });
  }
  if (isDcgCompatibleMediaInfo(info, file)) return { file, isVideo: true };

  const sourceSize = (await fsp.stat(file)).size;
  const maxOutputBytes = MAX_DCG_TEMP_BYTES - sourceSize;
  if (maxOutputBytes <= 0) {
    throw Object.assign(new Error('No queda espacio temporal para normalizar el video.'), {
      userMsg: 'El archivo original ya alcanzó el límite temporal de 2 GiB; no hay espacio para crear la versión compatible.',
    });
  }
  if (!info?.streams?.some((stream) => stream.codec_type === 'video')) {
    throw Object.assign(new Error('El archivo descargado no contiene una pista de video.'), {
      userMsg: 'El enlace no produjo un video que se pueda convertir.',
    });
  }

  const compatibleFile = `${base}.compatible.mp4`;
  try {
    await runWithDirectorySizeLimit(
      execFfmpeg,
      resolveFfmpegPath(),
      [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', file,
        '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '0', '-map_chapters', '0',
        '-c:v', 'libx264', '-preset', 'fast', '-crf', '16', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '256k',
        '-movflags', '+faststart', '-sn', '-dn', compatibleFile,
      ],
      COMMAND_DOWNLOAD_TIMEOUT_MS,
      path.dirname(compatibleFile),
      maxOutputBytes,
      100,
      path.basename(compatibleFile),
    );
    return { file: compatibleFile, isVideo: true };
  } catch (error) {
    await fsp.unlink(compatibleFile).catch(() => {});
    const userMsg = error.tooBig
      ? 'La conversión compatible superó el límite temporal de 2 GiB. Prueba con un video más corto.'
      : error.killed
        ? 'La conversión a MP4 compatible tardó demasiado y se canceló.'
        : 'No pude convertir el video a MP4 compatible. Revisa que ffmpeg esté instalado y prueba otra vez.';
    throw Object.assign(new Error(`ffmpeg compatibility conversion: ${error.stderr || error.message || error}`), { userMsg });
  }
}

function downloadError(err, { withSound = false, original = false } = {}) {
  const msg = String(err.stderr || '').toLowerCase();
  const e = new Error(`yt-dlp: ${(err.stderr || err.message || '').trim().slice(-300)}`);
  if (err.code === 'ENOENT') {
    ytDlpMissing = true;
    e.userMsg = MISSING_MSG;
  }
  else if (err.code === 101) e.userMsg = 'No se pueden crear stickers desde transmisiones en vivo.';
  else if (err.killed) e.userMsg = 'El link tardó demasiado en bajar. Prueba con otro.';
  else if (err.tooBig) e.userMsg = original
    ? 'La descarga superó el límite temporal de 2 GiB y se detuvo para proteger el espacio del dispositivo.'
    : `La descarga superó el límite temporal de ${withSound ? 160 : 768} MiB y se detuvo para proteger el espacio del dispositivo.`;
  else if (msg.includes('max-filesize') || msg.includes('larger than max')) e.userMsg = withSound
    ? 'El video supera el límite de fuente de 80 MiB para !s+a. Prueba con un video más ligero.'
    : 'La fuente supera el límite temporal seguro de 512 MiB. Prueba con una versión más ligera del video.';
  else if (msg.includes('http error 429') || msg.includes('http error 403')) e.userMsg = 'El sitio está limitando las descargas. Prueba otra vez en unos minutos.';
  else if (msg.includes('private') || msg.includes('login') || msg.includes('cookies')) e.userMsg = 'Ese video es privado o pide iniciar sesión.';
  else if (msg.includes('unsupported url')) e.userMsg = `No reconozco ese link. Prueba con ${original ? DCG_SITES_TEXT : SITES_TEXT}.`;
  else e.userMsg = withSound
    ? 'No pude descargar una pista de audio para !s+a. Prueba con otro video o enlace.'
    : 'No pude bajar ese link. Revisa que sea público y prueba otra vez.';
  return e;
}

/**
 * Descarga el link a un archivo temporal.
 * @returns {Promise<{ file: string, isVideo: boolean }>}
 */
async function downloadLink(url, { withSound = false, forDownload = false, original = false, durationSeconds = null, maxTempBytes = null } = {}) {
  if (!/^https?:\/\//i.test(url)) throw Object.assign(new Error('link inválido'), { userMsg: 'Ese link no es válido.' });
  if (original) await validatePublicDownloadUrl(url);
  else if (!isAllowedLink(url)) {
    throw Object.assign(new Error(`sitio no permitido: ${url}`), { userMsg: `Ese sitio no está permitido. Usa ${SITES_TEXT}.` });
  }
  if (isInstagramLink(url) && !forDownload) {
    return downloadInstagram(url, MAX_VIDEO_DOWNLOAD_BYTES, COMMAND_DOWNLOAD_TIMEOUT_MS);
  }
  if (hostMatches(url, ['pin.it'])) {
    url = await resolvePinShortLink(url);
    if (original) await validatePublicDownloadUrl(url);
  }
  if (hostMatches(url, YOUTUBE_HOSTS) && !isYouTubeVideoLink(url)) {
    throw Object.assign(new Error(`youtube sin video: ${url}`), { userMsg: 'Ese link de YouTube no es de un video. Usa el link de un video o short.' });
  }
  if (isPinterestLink(url) && !PIN_PATH_RE.test(new URL(url).pathname)) {
    throw Object.assign(new Error(`pinterest sin pin: ${url}`), { userMsg: 'Ese link de Pinterest no es de un pin.' });
  }
  const originalTempLimit = Number.isSafeInteger(maxTempBytes) && maxTempBytes > 0
    ? Math.min(maxTempBytes, MAX_DCG_TEMP_BYTES)
    : MAX_DCG_TEMP_BYTES;
  const base = filepathTemp('stk_link', '');
  const args = [
    '--no-playlist', '--no-warnings', '--no-progress',
    ...(original
      ? originalVideoArgs(durationSeconds)
      : ['-f', videoFormatSelector(withSound, forDownload), '-S', forDownload || withSound ? 'res:360' : 'res:540', '--merge-output-format', 'mp4']),
    '-N', '4',
    ...(!original ? stickerDownloadArgs(withSound, forDownload) : []),
    ...ffmpegLocationArgs(),
    '-o', `${base}.%(ext)s`,
    ...(isPinterestLink(url) ? ['--ignore-no-formats-error', '--print', '%(thumbnails.-1.url)s'] : []),
    '--print', 'after_move:filepath', '--no-simulate',
    '--', url,
  ];
  let result = null;
  try {
    let out;
    try {
      out = await runWithDirectorySizeLimit(
        execFile, ytDlpPath(), args, COMMAND_DOWNLOAD_TIMEOUT_MS,
        path.dirname(base), original ? originalTempLimit : withSound ? MAX_SOUND_STICKER_TEMP_BYTES : MAX_YTDLP_TEMP_BYTES,
        100, `${path.basename(base)}.`,
      );
    } catch (err) {
      if (isInstagramLink(url) && forDownload && !original && !err.killed) {
        return await downloadInstagram(url, MAX_YTDLP_SOURCE_BYTES, COMMAND_DOWNLOAD_TIMEOUT_MS);
      }
      if (isPinterestLink(url) && /no video formats/i.test(err.stderr || '')) {
        const printed = (err.stdout || '').trim().split('\n').pop()?.trim();
        result = await downloadPinterestImage(url, base, printed);
        return result;
      }
      throw downloadError(err, { withSound, original });
    }
    const file = out.stdout.trim().split('\n').pop()?.trim();
    if (!file) {
      if (isInstagramLink(url) && forDownload && !original) return await downloadInstagram(url, MAX_YTDLP_SOURCE_BYTES, COMMAND_DOWNLOAD_TIMEOUT_MS);
      throw Object.assign(new Error('yt-dlp no bajó el archivo'), {
        userMsg: 'No pude descargar ese video. Prueba con otro enlace.',
      });
    }
    if (!existsSync(file)) {
      if (isInstagramLink(url) && forDownload && !original) return await downloadInstagram(url, MAX_YTDLP_SOURCE_BYTES, COMMAND_DOWNLOAD_TIMEOUT_MS);
      throw Object.assign(new Error('yt-dlp no dejó archivo'), { userMsg: 'No pude bajar ese link.' });
    }
    const ext = path.extname(file).slice(1).toLowerCase();
    result = { file, isVideo: !IMAGE_EXTS.has(ext) };
    if (original && result.isVideo) result = await ensureDcgCompatibleVideo(file, base);
    return result;
  } finally {
    await removeLeftovers(base, result?.file);
  }
}

/** Borra lo que yt-dlp dejó con ese nombre base (partes sin unir, .part), menos el archivo final. */
async function removeLeftovers(base, keep) {
  const dir = path.dirname(base);
  const prefix = `${path.basename(base)}.`;
  const names = await fsp.readdir(dir).catch(() => []);
  await Promise.all(names
    .filter((n) => n.startsWith(prefix) && path.join(dir, n) !== keep)
    .map((n) => fsp.unlink(path.join(dir, n)).catch(() => {})));
}

/** Sigue un link pin.it hasta el pin de Pinterest. */
async function resolvePinShortLink(url) {
  let finalUrl = null;
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(15 * 1000) });
    finalUrl = res.url;
  } catch {}
  if (!finalUrl || !isPinterestLink(finalUrl) || !PIN_PATH_RE.test(new URL(finalUrl).pathname)) {
    throw Object.assign(new Error(`pin.it no lleva a un pin: ${url} -> ${finalUrl}`), { userMsg: 'Ese link de Pinterest no es de un pin.' });
  }
  return finalUrl;
}

/** Los pines de imagen no tienen video: se baja la imagen original. */
async function downloadPinterestImage(url, base, imageUrl) {
  if (!imageUrl) {
    try {
      const out = await run(execFile, ytDlpPath(), [
        '--no-playlist', '--no-warnings', '--ignore-no-formats-error',
        '--print', '%(thumbnails.-1.url)s', '--', url,
      ], DOWNLOAD_TIMEOUT_MS);
      imageUrl = out.stdout.trim().split('\n').pop()?.trim();
    } catch (err) {
      throw downloadError(err);
    }
  }
  if (!imageUrl || !hostMatches(imageUrl, ['pinimg.com'])) {
    throw Object.assign(new Error(`pinterest sin imagen: ${imageUrl}`), { userMsg: 'No pude bajar ese pin de Pinterest.' });
  }
  let ext = path.extname(new URL(imageUrl).pathname).slice(1).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) ext = 'jpg';
  const file = `${base}.${ext}`;
  try {
    const res = await fetch(imageUrl, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (Number(res.headers.get('content-length')) > MAX_DOWNLOAD_BYTES) throw Object.assign(new Error('muy grande'), { tooBig: true });
    await saveResponseBodyLimited(res.body, file, MAX_DOWNLOAD_BYTES, DOWNLOAD_TIMEOUT_MS);
  } catch (err) {
    throw Object.assign(new Error(`pinterest imagen: ${err.message}`), {
      userMsg: err.tooBig ? 'Esa imagen pesa más de 50MB.' : 'No pude bajar ese pin de Pinterest.',
    });
  }
  return { file, isVideo: ext === 'gif' };
}

async function saveResponseBodyLimited(body, file, maxBytes, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
  if (!body) throw new Error('La respuesta no contiene un archivo.');
  let bytes = 0;
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxBytes) return callback(Object.assign(new Error('muy grande'), { tooBig: true }));
      callback(null, chunk);
    },
  });
  const output = createWriteStream(file, { flags: 'wx', mode: 0o600 });
  let outputCreated = false;
  output.once('open', () => { outputCreated = true; });
  try {
    await pipeline(
      Readable.fromWeb(body),
      limiter,
      output,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    return bytes;
  } catch (error) {
    if (outputCreated) await fsp.unlink(file).catch(() => {});
    throw error;
  }
}

/** Código del post (/p/, /reel/, /tv/). Los links /share/ se siguen hasta el post. */
async function instagramShortcode(url) {
  const { pathname } = new URL(url);
  let m = pathname.match(IG_SHORTCODE_RE);
  if (!m && pathname.startsWith('/share/')) {
    try {
      const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(15 * 1000) });
      m = new URL(res.url).pathname.match(IG_SHORTCODE_RE);
    } catch {}
  }
  return m ? m[1] : null;
}

function instaloaderError(err) {
  const msg = String(err.stderr || '').toLowerCase();
  const e = new Error(`instaloader: ${(err.stderr || err.message || '').trim().slice(-300)}`);
  if (err.code === 'ENOENT') {
    instaloaderMissing = true;
    e.userMsg = IG_MISSING_MSG;
  }
  else if (err.killed) e.userMsg = 'El link tardó demasiado en bajar. Prueba con otro.';
  else if (msg.includes('429') || msg.includes('please wait')) e.userMsg = 'Instagram está limitando las descargas. Prueba otra vez en unos minutos.';
  else if (msg.includes('login') || msg.includes('private') || msg.includes('401') || msg.includes('403')) e.userMsg = 'Ese post es privado o pide iniciar sesión.';
  else e.userMsg = 'No pude bajar ese link de Instagram. Revisa que sea público y prueba otra vez.';
  return e;
}

/** Baja un post o reel público de Instagram con instaloader (de un carrusel, solo el primero). */
async function downloadInstagram(url, maxBytes = MAX_DOWNLOAD_BYTES, timeout = DOWNLOAD_TIMEOUT_MS) {
  if (/\/stories\//i.test(new URL(url).pathname)) {
    throw Object.assign(new Error('historia de instagram'), { userMsg: 'Las historias de Instagram piden iniciar sesión. Usa un post o reel.' });
  }
  const shortcode = await instagramShortcode(url);
  if (!shortcode) {
    throw Object.assign(new Error(`link de instagram sin post: ${url}`), { userMsg: 'Ese link de Instagram no es de un post o reel.' });
  }
  const dir = filepathTemp('stk_ig', '');
  try {
    try {
      await runWithDirectorySizeLimit(execFile, instaloaderPath(), [
        '--quiet', '--no-metadata-json', '--no-captions', '--no-video-thumbnails', '--no-compress-json',
        '--slide', '1', '--max-connection-attempts', '2', '--request-timeout', '30',
        '--dirname-pattern', dir, '--filename-pattern', 'post',
        '--', `-${shortcode}`,
      ], timeout, dir, maxBytes);
    } catch (err) {
      if (err.tooBig) {
        throw Object.assign(new Error('instagram: archivo muy grande'), {
          userMsg: `Ese video pesa más de ${Math.round(maxBytes / (1024 * 1024))}MB.`,
        });
      }
      throw instaloaderError(err);
    }
    const names = await fsp.readdir(dir).catch(() => []);
    const name = names.find((n) => n.toLowerCase().endsWith('.mp4'))
      || names.find((n) => IMAGE_EXTS.has(path.extname(n).slice(1).toLowerCase()));
    if (!name) throw Object.assign(new Error('instaloader no dejó archivo'), { userMsg: 'No pude bajar ese link de Instagram.' });
    const ext = path.extname(name).slice(1).toLowerCase();
    const file = `${dir}.${ext}`;
    await fsp.rename(path.join(dir, name), file);
    if ((await fsp.stat(file)).size > maxBytes) {
      await fsp.unlink(file).catch(() => {});
      throw Object.assign(new Error('instagram: archivo muy grande'), { userMsg: `Ese video pesa más de ${Math.round(maxBytes / (1024 * 1024))}MB.` });
    }
    return { file, isVideo: !IMAGE_EXTS.has(ext) };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Detecta bordes negros/barras con cropdetect sobre los primeros segundos.
 * @returns {Promise<string|null>} filtro "crop=w:h:x:y" o null si no hay bordes
 */
async function detectBorders(file) {
  try {
    const { stderr } = await run(execFfmpeg, resolveFfmpegPath(), [
      '-hide_banner', '-t', '4', '-i', file, '-vf', 'cropdetect=limit=24:round=2:reset=0', '-an', '-f', 'null', '-',
    ], CROPDETECT_TIMEOUT_MS);
    const all = [...stderr.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
    if (!all.length) return null;
    const [, w, h, x, y] = all[all.length - 1].map(Number);
    if (w < 32 || h < 32) return null; // video casi todo negro: mejor no recortar
    const src = stderr.match(/Video:.*?(\d{2,5})x(\d{2,5})/);
    if (src && Number(src[1]) - w <= BORDER_MIN_PX && Number(src[2]) - h <= BORDER_MIN_PX) return null; // sin bordes reales
    return `crop=${w}:${h}:${x}:${y}`;
  } catch {
    return null;
  }
}

/**
 * Filtro previo al escalado del sticker: quita bordes y, salvo que pidan "completo",
 * recorta un cuadrado. En videos horizontales queda centrado; en verticales se carga
 * hacia arriba (TOP_BIAS) porque ahí suelen ir las caras.
 */
async function buildLinkFilter(file, full) {
  const parts = [];
  const borders = await detectBorders(file);
  if (borders) parts.push(borders);
  if (!full) parts.push(`crop='min(iw,ih)':'min(iw,ih)':'(iw-ow)/2':'(ih-oh)*${TOP_BIAS}'`);
  return parts.join(',') || null;
}

module.exports = {
  findLink, isAllowedLink, parseLinkBody, downloadLink, buildLinkFilter, missingToolMsg, MISSING_MSG, IG_MISSING_MSG,
  ytDlpPath,
  runWithDirectorySizeLimit, saveResponseBodyLimited, originalVideoArgs, isPublicIpAddress, validatePublicDownloadUrl,
  isDcgCompatibleMediaInfo, ensureDcgCompatibleVideo,
  SITES_TEXT, videoFormatSelector, stickerDownloadArgs, MAX_YTDLP_SOURCE_BYTES,
  MAX_YTDLP_TEMP_BYTES, MAX_SOUND_STICKER_TEMP_BYTES, MAX_AUDIO_TEMP_BYTES, MAX_DCG_TEMP_BYTES,
};
