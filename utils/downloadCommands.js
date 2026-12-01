'use strict';

const fs = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { existsSync } = require('fs');
const os = require('os');
const { filepathTemp } = require('./common');
const { resolveFfmpegPath } = require('./ffmpegBin');
const { downloadLink } = require('./linkMedia');

const MAX_BYTES = 50 * 1024 * 1024;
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

function run(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: TIMEOUT, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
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
    '--max-filesize', '50M',
    ...(audio
      ? ['-x', '--audio-format', 'mp3', '--audio-quality', '128K']
      : ['-f', 'bv*+ba/b', '--merge-output-format', 'mp4']),
    '--ffmpeg-location', resolveFfmpegPath(),
    '-o', `${base}.%(ext)s`,
    '--print', 'after_move:filepath',
    '--', url,
  ];
  try {
    const output = await run(ytDlpPath(), args);
    const file = output.trim().split('\n').pop()?.trim();
    if (!file || !existsSync(file)) throw new Error('yt-dlp no dejó el archivo descargado.');
    const stat = await fs.stat(file);
    if (stat.size > MAX_BYTES) throw new Error('El archivo pesa más de 50MB.');
    return { file, isVideo: !audio, isAudio: audio };
  } catch (err) {
    await removeTempOutputs(base);
    if (err.code === 'ENOENT') throw new Error(`Falta yt-dlp. Instálalo con: ${YTDLP_INSTALL}`);
    if (err.killed) throw new Error('La descarga tardó demasiado.');
    const detail = String(err.stderr || err.message || '').toLowerCase();
    if (detail.includes('http error 429') || detail.includes('too many requests')) {
      throw new Error('YouTube está limitando temporalmente las descargas (HTTP 429). Espera unos minutos y prueba con otro video público.');
    }
    if (detail.includes('http error 403') || detail.includes('forbidden')) {
      throw new Error('YouTube rechazó esta descarga (HTTP 403). Prueba con otro video público o espera unos minutos.');
    }
    if (detail.includes('failed to extract any player response') || detail.includes('no supported javascript runtime')) {
      throw new Error('YouTube no entregó los datos del video. Actualiza yt-dlp con "pkg upgrade -y yt-dlp" y prueba con otro video público.');
    }
    throw new Error(`No se pudo descargar el enlace: ${String(err.stderr || err.message).trim().slice(-220)}`);
  }
}

async function downloadSocial(url) {
  try {
    return await downloadLink(url);
  } catch (err) {
    throw new Error(err.userMsg || err.message || 'No se pudo descargar el enlace.');
  }
}

async function downloadForCommand(url, command) {
  if (!/^https?:\/\//i.test(url)) throw new Error(`Uso: ${command} <link>`);
  if (command === '!ytmp3') return downloadYoutube(url, true);
  if (command === '!ytmp4') return downloadYoutube(url, false);
  return downloadSocial(url);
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
