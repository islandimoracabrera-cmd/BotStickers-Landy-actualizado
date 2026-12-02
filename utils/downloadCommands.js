'use strict';

const fs = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { existsSync } = require('fs');
const os = require('os');
const { filepathTemp } = require('./common');
const { resolveFfmpegPath } = require('./ffmpegBin');
const { execFfmpeg } = require('./ffmpegQueue');
const {
  downloadLink, runWithDirectorySizeLimit, MAX_YTDLP_SOURCE_BYTES,
  MAX_YTDLP_TEMP_BYTES, MAX_AUDIO_TEMP_BYTES,
} = require('./linkMedia');
const { probeMediaInfo } = require('./stickerAudio');
const {
  MAX_VIDEO_DOWNLOAD_BYTES, MAX_VIDEO_DOWNLOAD_SECONDS, shouldNormalizeVideo,
} = require('./videoDownloadLimits');

const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
const TIMEOUT = 120 * 1000;
const VIDEO_TIMEOUT = 15 * 60 * 1000;
const VIDEO_PROCESS_TIMEOUT = 15 * 60 * 1000;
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

function runFfmpeg(args, timeout = VIDEO_PROCESS_TIMEOUT) {
  return new Promise((resolve, reject) => {
    execFfmpeg(resolveFfmpegPath(), args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || '');
        reject(err);
      } else resolve(String(stdout || ''));
    });
  });
}

async function removeTempOutputs(base) {
  const dir = path.dirname(base);
  const prefix = `${path.basename(base)}.`;
  const names = await fs.readdir(dir).catch(() => []);
  await Promise.all(names
    .filter((name) => name.startsWith(prefix))
    .map((name) => fs.unlink(path.join(dir, name)).catch(() => {})));
}

async function downloadYoutube(url, audio = false) {
  const base = filepathTemp(audio ? 'download_audio' : 'download_video', '');
  const args = [
    '--no-playlist', '--no-warnings', '--no-progress',
    '--js-runtimes', 'node', '--remote-components', 'ejs:github',
    ...(audio
      ? ['--max-filesize', '50M', '-x', '--audio-format', 'mp3', '--audio-quality', '128K']
      : ['--max-filesize', `${Math.floor(MAX_YTDLP_SOURCE_BYTES / (1024 * 1024))}M`, '--download-sections', `*0-${MAX_VIDEO_DOWNLOAD_SECONDS}`, '-S', 'res:360', '-f', 'bv*+ba/b', '--merge-output-format', 'mp4']),
    '--ffmpeg-location', resolveFfmpegPath(),
    '-o', `${base}.%(ext)s`,
    '--print', 'after_move:filepath',
    '--', url,
  ];
  try {
    const { stdout } = await runWithDirectorySizeLimit(
      execFile, ytDlpPath(), args, audio ? TIMEOUT : VIDEO_TIMEOUT,
      path.dirname(base), audio ? MAX_AUDIO_TEMP_BYTES : MAX_YTDLP_TEMP_BYTES,
      100, `${path.basename(base)}.`,
    );
    const file = stdout.trim().split('\n').pop()?.trim();
    if (!file || !existsSync(file)) throw new Error('yt-dlp no dejó el archivo descargado.');
    const stat = await fs.stat(file);
    if (audio && stat.size > MAX_AUDIO_BYTES) throw new Error('El archivo de audio pesa más de 50MB.');
    return { file, isVideo: !audio, isAudio: audio };
  } catch (err) {
    await removeTempOutputs(base);
    if (err.code === 'ENOENT') throw new Error(`Falta yt-dlp. Instálalo con: ${YTDLP_INSTALL}`);
    if (err.tooBig) throw new Error(`La descarga superó el límite de archivos temporales de ${audio ? 100 : 768} MiB y se detuvo para proteger el espacio del dispositivo.`);
    if (err.killed) throw new Error('La descarga tardó demasiado.');
    const detail = String(err.stderr || err.message || '').toLowerCase();
    if (detail.includes('http error 429') || detail.includes('too many requests')) {
      throw new Error('YouTube está limitando temporalmente las descargas (HTTP 429). Espera unos minutos y prueba con otro video público.');
    }
    if (detail.includes('http error 403') || detail.includes('forbidden')) {
      throw new Error('YouTube rechazó esta descarga (HTTP 403). Prueba con otro video público o espera unos minutos.');
    }
    if (detail.includes('max-filesize') || detail.includes('larger than max')) {
      throw new Error(audio
        ? 'La fuente de audio supera el límite temporal seguro de 50 MiB. Prueba con otra fuente.'
        : 'La fuente supera el límite temporal seguro de 512 MiB. Prueba con una versión más ligera del video.');
    }
    if (detail.includes('failed to extract any player response') || detail.includes('no supported javascript runtime')) {
      throw new Error('YouTube no entregó los datos del video. Actualiza yt-dlp con "pkg upgrade -y yt-dlp" y prueba con otro video público.');
    }
    throw new Error(`No se pudo descargar el enlace: ${String(err.stderr || err.message).trim().slice(-220)}`);
  }
}

async function downloadSocial(url) {
  try {
    return await downloadLink(url, { forDownload: true });
  } catch (err) {
    throw new Error(err.userMsg || err.message || 'No se pudo descargar el enlace.');
  }
}

async function fitVideoWithinLimits(result) {
  if (!result?.isVideo || result.isAudio || IMAGE_EXTS.has(path.extname(result.file).slice(1).toLowerCase())) return result;
  const { size } = await fs.stat(result.file);
  const { duration } = await probeMediaInfo(result.file);
  if (!shouldNormalizeVideo(size, duration)) return result;

  const output = filepathTemp('download_video_limited', '.mp4');
  try {
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y', '-i', result.file,
      '-t', String(MAX_VIDEO_DOWNLOAD_SECONDS), '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', "scale=w='min(640,iw)':h='min(640,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2',
      '-b:v', '750k', '-maxrate', '850k', '-bufsize', '1700k',
      '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', output,
    ], VIDEO_PROCESS_TIMEOUT);
    const encoded = await fs.stat(output);
    const encodedInfo = await probeMediaInfo(output);
    if (encoded.size > MAX_VIDEO_DOWNLOAD_BYTES || !Number.isFinite(encodedInfo.duration) ||
      encodedInfo.duration <= 0 || encodedInfo.duration > MAX_VIDEO_DOWNLOAD_SECONDS + 0.5) {
      throw new Error('No se pudo ajustar el video a los máximos de 80 MB y 10 minutos. Prueba con otro enlace.');
    }
    await fs.unlink(result.file).catch(() => {});
    return { ...result, file: output };
  } catch (error) {
    await fs.unlink(output).catch(() => {});
    if (error.message?.startsWith('No se pudo ajustar el video')) throw error;
    if (error.killed) throw new Error('La conversión de video tardó demasiado. Prueba con un enlace o video más corto.');
    throw new Error('No se pudo convertir el video para ajustarlo al límite. Comprueba FFmpeg en Termux e inténtalo de nuevo.');
  }
}

async function downloadForCommand(url, command) {
  if (!/^https?:\/\//i.test(url)) throw new Error(`Uso: ${command} <link>`);
  if (command === '!ytmp3') return downloadYoutube(url, true);
  let result = null;
  try {
    result = command === '!ytmp4' ? await downloadYoutube(url, false) : await downloadSocial(url);
    return await fitVideoWithinLimits(result);
  } catch (error) {
    if (result?.file) await fs.unlink(result.file).catch(() => {});
    throw error;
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

async function removeDownloaded(result) {
  if (result?.file) await fs.unlink(result.file).catch(() => {});
}

module.exports = { downloadForCommand, sendDownloaded, removeDownloaded };
