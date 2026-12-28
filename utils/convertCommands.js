'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const { once } = require('events');
const { finished } = require('stream/promises');
const { filepathTemp, unwrapMessage } = require('./common');
const { downloadContentFromMessage } = require('./baileys');
const { resolveFfmpegPath } = require('./ffmpegBin');
const { execFfmpeg } = require('./ffmpegQueue');
const { MAX_VIDEO_DOWNLOAD_BYTES } = require('./videoDownloadLimits');
const DOWNLOAD_TIMEOUT_MS = 90 * 1000;

function quotedMedia(message) {
  const own = unwrapMessage(message?.message);
  const candidates = [own];
  for (const value of Object.values(own || {})) {
    if (value?.contextInfo?.quotedMessage) candidates.push(unwrapMessage(value.contextInfo.quotedMessage));
  }
  for (const m of candidates) {
    if (m?.videoMessage) return { content: m.videoMessage, type: 'video' };
    if (m?.audioMessage) return { content: m.audioMessage, type: 'audio' };
  }
  return null;
}

async function downloadMedia(content, type, target, options = {}) {
  const downloader = options.downloadContent || downloadContentFromMessage;
  const maxBytes = options.maxBytes ?? MAX_VIDEO_DOWNLOAD_BYTES;
  const timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  let stream;
  let output;
  let outputCreated = false;
  let timedOut = false;
  let rejectTimeout;
  const timeoutPromise = new Promise((_, reject) => { rejectTimeout = reject; });
  const timer = setTimeout(() => {
    timedOut = true;
    const error = Object.assign(new Error('La descarga tardó demasiado.'), { code: 'ETIMEDOUT' });
    stream?.destroy?.(error);
    rejectTimeout(error);
  }, timeoutMs);
  try {
    const downloadPromise = Promise.resolve().then(() => downloader(content, type)).then((result) => {
      if (timedOut) result?.destroy?.();
      return result;
    });
    stream = await Promise.race([downloadPromise, timeoutPromise]);
    output = fs.createWriteStream(target, { flags: 'wx', mode: 0o600 });
    output.once('open', () => { outputCreated = true; });
    const outputDone = finished(output);
    let totalBytes = 0;
    try {
      for await (const value of stream) {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          throw Object.assign(new Error(`El archivo supera el límite de ${Math.round(maxBytes / (1024 * 1024))} MiB.`), { code: 'EMAXSIZE' });
        }
        if (!output.write(chunk)) await once(output, 'drain');
      }
      output.end();
      await outputDone;
    } catch (error) {
      stream?.destroy?.();
      output.destroy();
      await outputDone.catch(() => {});
      throw error;
    }
  } catch (error) {
    if (outputCreated) await fsp.unlink(target).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFfmpeg(resolveFfmpegPath(), args, { timeout: 120000, maxBuffer: 1024 * 1024 }, (err, _out, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim().slice(-300)));
      resolve();
    });
  });
}

async function convertReplyToMp3(message, sock, reply) {
  const media = quotedMedia(message);
  if (!media) return reply('Responde a un video o audio con !tomp3.');
  const input = filepathTemp('tomp3_in', '.media');
  const output = filepathTemp('tomp3_out', '.mp3');
  try {
    await downloadMedia(media.content, media.type, input);
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3', output]);
    await sock.sendMessage(message.key.remoteJid, { audio: await fsp.readFile(output), mimetype: 'audio/mpeg', ptt: false }, { quoted: message });
  } catch (err) {
    return reply(`No se pudo extraer el audio: ${err.message}`);
  } finally {
    await fsp.unlink(input).catch(() => {});
    await fsp.unlink(output).catch(() => {});
  }
}

module.exports = { convertReplyToMp3, downloadMedia };
