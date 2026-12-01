'use strict';

const fs = require('fs/promises');
const { execFile } = require('child_process');
const { filepathTemp, unwrapMessage } = require('./common');
const { downloadContentFromMessage } = require('./baileys');
const { resolveFfmpegPath } = require('./ffmpegBin');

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

async function downloadMedia(content, type, target) {
  const stream = await downloadContentFromMessage(content, type);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  await fs.writeFile(target, Buffer.concat(chunks));
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(resolveFfmpegPath(), args, { timeout: 120000, maxBuffer: 1024 * 1024 }, (err, _out, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim().slice(-300)));
      resolve();
    });
  });
}

async function convertReplyToMp3(message, sock, reply) {
  const media = quotedMedia(message);
  if (!media) return reply('Responde a un video o audio con !tomp3 o !toaudio.');
  const input = filepathTemp('tomp3_in', '.media');
  const output = filepathTemp('tomp3_out', '.mp3');
  try {
    await downloadMedia(media.content, media.type, input);
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3', output]);
    await sock.sendMessage(message.key.remoteJid, { audio: await fs.readFile(output), mimetype: 'audio/mpeg', ptt: false }, { quoted: message });
  } catch (err) {
    return reply(`No se pudo extraer el audio: ${err.message}`);
  } finally {
    await fs.unlink(input).catch(() => {});
    await fs.unlink(output).catch(() => {});
  }
}

module.exports = { convertReplyToMp3 };
