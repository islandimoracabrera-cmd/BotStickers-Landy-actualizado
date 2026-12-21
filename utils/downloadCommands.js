'use strict';

const fs = require('fs/promises');
const { createReadStream } = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { existsSync } = require('fs');
const os = require('os');
const { filepathTemp } = require('./common');
const { downloadLink, runWithDirectorySizeLimit, MAX_AUDIO_TEMP_BYTES, isAllowedLink, validatePublicDownloadUrl } = require('./linkMedia');
const { startSafeEgressProxy, safeDownloaderArgs, proxyRunner } = require('./safeEgressProxy');
const { MAX_VIDEO_DOWNLOAD_BYTES } = require('./videoDownloadLimits');

const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
const TIMEOUT = 120 * 1000;
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp']);
const YTDLP_INSTALL = process.env.PREFIX?.includes('com.termux')
  ? 'pkg install -y yt-dlp'
  : 'python3 -m pip install --user yt-dlp';

function ytDlpPath() {
  if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH;
  const local = path.join(__dirname, '..', 'bin', 'yt-dlp');
  const user = path.join(os.homedir(), '.local', 'bin', 'yt-dlp');
  return existsSync(local) ? local : existsSync(user) ? user : 'yt-dlp';
}

async function removeTempOutputs(base) {
  const dir = path.dirname(base);
  const prefix = `${path.basename(base)}.`;
  const names = await fs.readdir(dir).catch(() => []);
  await Promise.all(names
    .filter((name) => name.startsWith(prefix))
    .map((name) => fs.unlink(path.join(dir, name)).catch(() => {})));
}

async function downloadYoutubeAudio(url) {
  if (!isAllowedLink(url)) throw new Error('Ese sitio no está admitido para descargar audio. Usa un enlace público de TikTok, Facebook, X, YouTube, Instagram o Pinterest.');
  await validatePublicDownloadUrl(url);
  const base = filepathTemp('download_audio', '');
  const args = [
    '--no-playlist', '--no-warnings', '--no-progress',
    '--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '--max-filesize', '50M', '-x', '--audio-format', 'mp3', '--audio-quality', '128K',
    '-o', `${base}.%(ext)s`,
    '--print', 'after_move:filepath',
    '--', url,
  ];
  let proxy;
  try {
    proxy = await startSafeEgressProxy();
    const { stdout } = await runWithDirectorySizeLimit(
      proxyRunner(execFile, proxy.url), ytDlpPath(), safeDownloaderArgs(args, proxy.url), TIMEOUT,
      path.dirname(base), MAX_AUDIO_TEMP_BYTES,
      100, `${path.basename(base)}.`,
    );
    const file = stdout.trim().split('\n').pop()?.trim();
    if (!file || !existsSync(file)) throw new Error('yt-dlp no dejó el archivo descargado.');
    const stat = await fs.stat(file);
    if (stat.size > MAX_AUDIO_BYTES) throw new Error('El archivo de audio pesa más de 50MB.');
    return { file, isVideo: false, isAudio: true };
  } catch (err) {
    await removeTempOutputs(base);
    if (err.code === 'ENOENT') throw new Error(`Falta yt-dlp. Instálalo con: ${YTDLP_INSTALL}`);
    if (err.tooBig) throw new Error('La descarga superó el límite temporal seguro de 100 MiB y se detuvo para proteger el espacio del dispositivo.');
    if (err.killed) throw new Error('La descarga tardó demasiado.');
    const detail = String(err.stderr || err.message || '').toLowerCase();
    if (detail.includes('http error 429') || detail.includes('too many requests')) {
      throw new Error('YouTube está limitando temporalmente las descargas (HTTP 429). Espera unos minutos y prueba con otro video público.');
    }
    if (detail.includes('http error 403') || detail.includes('forbidden')) {
      throw new Error('YouTube rechazó esta descarga (HTTP 403). Prueba con otro video público o espera unos minutos.');
    }
    if (detail.includes('max-filesize') || detail.includes('larger than max')) {
      throw new Error('La fuente de audio supera el límite temporal seguro de 50 MiB. Prueba con otra fuente.');
    }
    if (detail.includes('failed to extract any player response') || detail.includes('no supported javascript runtime')) {
      throw new Error('YouTube no entregó los datos del video. Actualiza yt-dlp con "pkg upgrade -y yt-dlp" y prueba con otro video público.');
    }
    throw new Error(`No se pudo descargar el enlace: ${String(err.stderr || err.message).trim().slice(-220)}`);
  } finally {
    await proxy?.close().catch(() => {});
  }
}

async function downloadForCommand(url, command) {
  if (command !== '!ytmp3') throw new Error('Las descargas de video se hacen con !dcg.');
  if (!/^https?:\/\//i.test(url)) throw new Error('Uso: !ytmp3 <link>');
  return downloadYoutubeAudio(url);
}

async function downloadDcg(url, durationSeconds, maxBytes = MAX_VIDEO_DOWNLOAD_BYTES) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Uso: !dcg <link> [duración]. Sin duración se descarga el video completo.');
  let result;
  try {
    result = await downloadLink(url, {
      forDownload: true,
      original: true,
      durationSeconds: durationSeconds ?? null,
    });
    if (!result.isVideo || IMAGE_EXTS.has(path.extname(result.file).slice(1).toLowerCase())) {
      throw new Error('Ese enlace no contiene un video descargable.');
    }
    if (Number.isSafeInteger(maxBytes) && maxBytes > 0 && (await fs.stat(result.file)).size > maxBytes) {
      throw new Error(`El video descargado supera el límite de ${Math.floor(maxBytes / (1024 * 1024))} MB.`);
    }
    return result;
  } catch (error) {
    if (result?.file) await fs.unlink(result.file).catch(() => {});
    throw new Error(error.userMsg || error.message || 'No se pudo descargar el video.');
  }
}

async function sendDownloaded(sock, jid, result, quoted) {
  const buffer = await fs.readFile(result.file);
  const ext = path.extname(result.file).slice(1).toLowerCase();
  if (result.isAudio) {
    return sock.sendMessage(jid, { audio: buffer, mimetype: 'audio/mpeg', ptt: false }, { quoted });
  }
  if (!result.isVideo || IMAGE_EXTS.has(ext)) {
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return sock.sendMessage(jid, { image: buffer, mimetype: mime }, { quoted });
  }
  return sock.sendMessage(jid, { video: buffer, mimetype: ext === 'webm' ? 'video/webm' : 'video/mp4' }, { quoted });
}

async function sendDcgStream(sock, jid, result, quoted) {
  const ext = path.extname(result.file).slice(1).toLowerCase();
  const stream = createReadStream(result.file);
  try {
    return await sock.sendMessage(jid, {
      video: { stream },
      mimetype: ext === 'webm' ? 'video/webm' : 'video/mp4',
    }, { quoted });
  } catch (error) {
    stream.destroy();
    throw error;
  }
}

async function removeDownloaded(result) {
  if (result?.file) await fs.unlink(result.file).catch(() => {});
}

module.exports = { downloadForCommand, downloadDcg, sendDownloaded, sendDcgStream, removeDownloaded };
