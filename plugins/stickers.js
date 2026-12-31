'use strict';

const fs = require('fs').promises;
const { createWriteStream, existsSync } = require('fs');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const crypto = require('crypto');
const ffmpeg = require('fluent-ffmpeg');
const webp = require('node-webpmux');
const logger = require('../utils/logger');
const { getSetting } = require('../config/settings');
const { downloadContentFromMessage } = require('../utils/baileys');
const { sendReaction, getMessageContent, unwrapMessage, filepathTemp } = require('../utils/common');
const { sendSoundSticker } = require('../utils/soundSticker');
const { FfmpegBusyError, hasPriority, withQueueNotice, execFfmpeg } = require('../utils/ffmpegQueue');
const {
  findLink, parseLinkBody, downloadLink, buildLinkFilter, missingToolMsg, MISSING_MSG, IG_MISSING_MSG, SITES_TEXT,
} = require('../utils/linkMedia');
const {
  resolveAudioDuration, requestedAudioDuration, probeMediaInfo, MAX_STICKER_VIDEO_SECONDS,
} = require('../utils/stickerAudio');
const { MAX_VIDEO_DOWNLOAD_BYTES } = require('../utils/videoDownloadLimits');

const { resolveFfmpegPath } = require('../utils/ffmpegBin');

ffmpeg.setFfmpegPath(resolveFfmpegPath());

const MAX_STICKER_JOBS = 30;
const FFMPEG_TIMEOUT = 2 * 60 * 1000;
const DOWNLOAD_TIMEOUT = 2 * 60 * 1000;
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_STICKER_VIDEO_SIZE = MAX_VIDEO_DOWNLOAD_BYTES;
const AUDIO_FFMPEG_TIMEOUT = 5 * 60 * 1000;
const STICKER_SIZE = 512;
const TARGET_ANIMATED = (Number(process.env.STICKER_MAX_KB) || 1000) * 1024;
const TARGET_STATIC = 280 * 1024;
const WAVEFORM_BARS = 32;
const FONT_SIZE = 48;
const MAX_CHARS_PER_LINE = 13;
const PACK_NAME = 'OPglobalBOT';
const DEFAULT_PUBLISHER = 'ᴏɴᴇ ᴘɪᴇᴄᴇ ɢʟᴏʙᴀʟ ʙᴏᴛ';

const IMAGE_EXT = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png',
  'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp',
};
const VIDEO_EXT = {
  'video/mp4': 'mp4', 'video/mpeg': 'mpeg', 'video/quicktime': 'mov',
  'video/x-msvideo': 'avi', 'video/webm': 'webm', 'video/3gpp': '3gp',
};

const EXIF_HEADER = Buffer.from([
  0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
  0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
]);

const BASE_FILTER =
  `scale=w=${STICKER_SIZE}:h=${STICKER_SIZE}:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,` +
  `pad=width=${STICKER_SIZE}:height=${STICKER_SIZE}:x=(${STICKER_SIZE}-iw)/2:y=(${STICKER_SIZE}-ih)/2:color=0x00000000`;

const IMAGE_QUALITY = [80, 60, 40, 25];

const VIDEO_LEVELS = [
  { fps: 12, q: 85, ratio: 1 },
  { fps: 12, q: 75, ratio: 0.77 },
  { fps: 12, q: 50, ratio: 0.64 },
  { fps: 12, q: 40, ratio: 0.57 },
  { fps: 12, q: 25, ratio: 0.47 },
  { fps: 12, q: 15, ratio: 0.41 },
  { fps: 12, q: 8, ratio: 0.36 },
  { fps: 12, q: 4, ratio: 0.32 },
  { fps: 12, q: 1, ratio: 0.26 },
  { fps: 10, q: 1, ratio: 0.215 },
  { fps: 8, q: 1, ratio: 0.17 },
  { fps: 6, q: 1, ratio: 0.13 },
];
const VIDEO_COMPRESSION = 2;
const ESTIMATE_MARGIN = 0.95;
const SHORTER_SECONDS = [8, 5];

const FONT_FILE = [
  'C:/Windows/Fonts/arialbd.ttf',
  '/data/data/com.termux/files/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/usr/share/fonts/liberation/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/freefont/FreeSansBold.ttf',
  '/usr/share/fonts/gnu-free/FreeSansBold.ttf',
].find((f) => existsSync(f)) || null;

let activeJobs = 0;
const toldMissing = new Set();

function runFfmpeg(input, outputOptions, output, format, filter, timeout = FFMPEG_TIMEOUT) {
  return new Promise((resolve, reject) => {
    const cmd = ffmpeg(input).outputOptions(outputOptions);
    if (filter) cmd.videoFilters(filter);
    if (format) cmd.toFormat(format);
    let timer = null;
    const done = (fn) => (arg) => {
      clearTimeout(timer);
      fn(arg);
    };
    cmd.on('start', () => {
      timer = setTimeout(() => {
        logger.warn(`ffmpeg tardó más de ${timeout / 1000} s y se canceló.`);
        reject(new Error('ffmpeg timeout'));
        cmd.kill('SIGKILL');
      }, timeout);
    });
    cmd.on('end', done(resolve)).on('error', done(reject)).save(output);
  });
}

function imageOpts(level) {
  return [
    '-vcodec', 'libwebp', '-q:v', String(IMAGE_QUALITY[level]), '-compression_level', '6',
    '-preset', 'default', '-pix_fmt', 'yuva420p', '-an', '-threads', '0',
  ];
}

function videoOpts(level, seconds = MAX_STICKER_VIDEO_SECONDS) {
  return [
    '-vcodec', 'libwebp', '-lossless', '0', '-compression_level', String(VIDEO_COMPRESSION),
    '-qscale', String(VIDEO_LEVELS[level].q), '-loop', '0', '-an', '-fps_mode', 'passthrough',
    '-auto-alt-ref', '0', '-pix_fmt', 'yuva420p', '-t', String(seconds), '-threads', '0',
  ];
}

function wrapText(text) {
  const lines = [];
  let current = '';
  for (const word of text.split(/\s+/)) {
    const chars = Array.from(word);
    if (current && Array.from(`${current} ${word}`).length <= MAX_CHARS_PER_LINE) {
      current = `${current} ${word}`;
      continue;
    }
    if (current) lines.push(current);
    current = '';
    while (chars.length > MAX_CHARS_PER_LINE) lines.push(chars.splice(0, MAX_CHARS_PER_LINE).join(''));
    current = chars.join('');
  }
  if (current) lines.push(current);
  return lines;
}

const escapeFilter = (s) => s.replace(/[\\':[\]]/g, (c) => `\\${c}`);

function buildDrawtextFilter(text) {
  const escaped = wrapText(text.replace(/'/g, '’')).map(escapeFilter).join('\n');
  const fontPart = FONT_FILE ? `fontfile='${escapeFilter(FONT_FILE)}':` : '';
  return `drawtext=${fontPart}expansion=none:text='${escaped}':fontcolor=white:fontsize=${FONT_SIZE}:` +
    'bordercolor=black:borderw=3:x=(w-text_w)/2:y=h-th-25';
}

function parseOverlayText(body) {
  const command = '!(?:s|s\\+a)';
  const match = body.match(new RegExp(`^${command}\\s+["“”]([^"“”]+)["“”]`, 'iu'))
    || body.match(new RegExp(`^${command}\\s+(.+)`, 'iu'));
  return match?.[1]?.trim() || null;
}

function getQuotedMessage(m) {
  for (const v of Object.values(m || {})) {
    const quoted = v?.contextInfo?.quotedMessage;
    if (quoted) return unwrapMessage(quoted);
  }
  return null;
}

function getMedia(message) {
  const own = unwrapMessage(message.message);
  const m = own?.imageMessage || own?.videoMessage || own?.documentMessage ? own : getQuotedMessage(own);
  if (!m) return null;
  if (m.imageMessage) return { content: m.imageMessage, type: 'image', isVideo: false, ext: 'jpg' };
  if (m.videoMessage) return { content: m.videoMessage, type: 'video', isVideo: true, ext: 'mp4' };
  if (m.documentMessage) {
    const mime = (m.documentMessage.mimetype || '').split(';')[0].trim().toLowerCase();
    const ext = IMAGE_EXT[mime] || VIDEO_EXT[mime];
    if (!ext) return { unsupported: true };
    return { content: m.documentMessage, type: 'document', isVideo: !!VIDEO_EXT[mime], ext };
  }
  return { invalid: true };
}

async function downloadMedia(content, type, destination, maxBytes) {
  let stream = null;
  let output = null;
  let timedOut = false;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      logger.warn(`La descarga del archivo tardó más de ${DOWNLOAD_TIMEOUT / 1000} s y se canceló.`);
      stream?.destroy();
      output?.destroy();
      reject(new Error('download timeout'));
    }, DOWNLOAD_TIMEOUT);
  });
  const read = (async () => {
    stream = await downloadContentFromMessage(content, type);
    if (timedOut) return stream.destroy();
    let bytes = 0;
    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          const error = new Error('media file exceeds its size limit');
          error.code = 'EMEDIA_TOO_LARGE';
          error.actualBytes = bytes;
          return callback(error);
        }
        callback(null, chunk);
      },
    });
    output = createWriteStream(destination, { flags: 'w' });
    await pipeline(stream, limiter, output);
    return bytes;
  })();
  read.catch(() => {});
  try {
    return await Promise.race([read, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const MIDDLE_FPS = Math.max(...VIDEO_LEVELS.slice(1).map((l) => l.fps));

function firstVideoPass(input, filter, output, middle) {
  const args = [
    '-hide_banner', '-v', 'error', '-y', '-threads', '0', '-i', input,
    '-filter_complex', `[0:v]${filter},split=2[a][b];[a]fps=${VIDEO_LEVELS[0].fps}[w];[b]fps=${MIDDLE_FPS}[m]`,
    '-map', '[w]', ...videoOpts(0), '-f', 'webp', output,
    '-map', '[m]', '-c:v', 'ffv1', '-pix_fmt', 'yuva420p', '-an', '-threads', '0',
    '-t', String(MAX_STICKER_VIDEO_SECONDS), '-f', 'matroska', middle,
  ];
  return new Promise((resolve, reject) => {
    execFfmpeg(resolveFfmpegPath(), args, { timeout: FFMPEG_TIMEOUT, maxBuffer: 1024 * 1024 }, (err, _out, stderr) => {
      if (!err) return resolve();
      if (err.killed) {
        logger.warn(`ffmpeg tardó más de ${FFMPEG_TIMEOUT / 1000} s y se canceló.`);
        return reject(new Error('ffmpeg timeout'));
      }
      reject(new Error(`ffmpeg: ${String(stderr || err.message).trim().slice(-300)}`));
    });
  });
}

function nextVideoLevel(level, size, target) {
  const full = size / VIDEO_LEVELS[level].ratio;
  let next = level + 1;
  while (next < VIDEO_LEVELS.length - 1 && full * VIDEO_LEVELS[next].ratio > target * ESTIMATE_MARGIN) next++;
  return next;
}

async function convertToWebP(input, isVideo, overlayText, canShorten, preFilter = null) {
  const output = filepathTemp('stk_out', '.webp');
  const target = isVideo ? TARGET_ANIMATED : TARGET_STATIC;
  const levels = isVideo ? VIDEO_LEVELS.length : IMAGE_QUALITY.length;
  const textPart = overlayText ? `,${buildDrawtextFilter(overlayText)}` : '';
  const base = preFilter ? `${preFilter},${BASE_FILTER}` : BASE_FILTER;
  const middle = isVideo ? filepathTemp('stk_mid', '.mkv') : null;
  let best = null;

  try {
    const tried = new Set();
    let fit = null;
    let fitLevel = -1;
    const bestUntried = (from, to, size, level) => {
      const full = size / VIDEO_LEVELS[level].ratio;
      for (let i = from; i < to; i++) {
        if (!tried.has(i) && full * VIDEO_LEVELS[i].ratio <= target) return i;
      }
      return -1;
    };
    for (let level = 0; level < levels && !tried.has(level);) {
      tried.add(level);
      if (!isVideo) {
        await runFfmpeg(input, imageOpts(level), output, 'webp', `${base}${textPart}`);
      } else if (level === 0) {
        await firstVideoPass(input, `${base}${textPart}`, output, middle);
      } else {
        await runFfmpeg(middle, videoOpts(level), output, 'webp', `fps=${VIDEO_LEVELS[level].fps}`);
      }
      const result = await fs.readFile(output);
      if (result.length <= target) {
        if (!isVideo) return result;
        fit = result;
        fitLevel = level;
        const up = bestUntried(0, level, result.length, level);
        if (up < 0) return fit;
        level = up;
        continue;
      }
      if (fit) {
        const between = bestUntried(level + 1, fitLevel, result.length, level);
        if (between < 0) return fit;
        level = between;
        continue;
      }
      if (!best || result.length < best.length) best = result;
      level = isVideo ? nextVideoLevel(level, result.length, target) : level + 1;
    }
    if (isVideo && canShorten) {
      const last = VIDEO_LEVELS.length - 1;
      for (const seconds of SHORTER_SECONDS) {
        await runFfmpeg(middle, videoOpts(last, seconds), output, 'webp', `fps=${VIDEO_LEVELS[last].fps}`);
        const result = await fs.readFile(output);
        if (result.length <= target) return result;
        if (result.length < best.length) best = result;
      }
    }
    logger.warn(`Sticker quedó en ${(best.length / 1024).toFixed(0)}KB tras máxima compresión`);
    return best;
  } finally {
    await fs.unlink(output).catch(() => {});
    if (middle) await fs.unlink(middle).catch(() => {});
  }
}

function oggOpusDuration(buf) {
  try {
    const last = buf.lastIndexOf('OggS');
    const head = buf.indexOf('OpusHead');
    if (last < 0 || head < 0) return null;
    const granule = Number(buf.readBigUInt64LE(last + 6));
    return Math.max(0, granule - buf.readUInt16LE(head + 10)) / 48000;
  } catch {
    return null;
  }
}

async function audioWaveform(oggPath) {
  const pcmPath = filepathTemp('stk_pcm', '.pcm');
  try {
    await runFfmpeg(oggPath, ['-f', 's16le', '-ac', '1', '-ar', '8000'], pcmPath, undefined, undefined, AUDIO_FFMPEG_TIMEOUT);
    const pcm = await fs.readFile(pcmPath);
    const samples = pcm.length >> 1;
    if (!samples) return null;
    const per = Math.max(1, Math.floor(samples / WAVEFORM_BARS));
    const peaks = new Array(WAVEFORM_BARS).fill(0);
    for (let b = 0; b < WAVEFORM_BARS; b++) {
      const end = Math.min(samples, (b + 1) * per);
      for (let i = b * per; i < end; i++) {
        const v = Math.abs(pcm.readInt16LE(i * 2));
        if (v > peaks[b]) peaks[b] = v;
      }
    }
    const max = Math.max(...peaks) || 1;
    return Buffer.from(peaks.map((p) => Math.round((p / max) * 99)));
  } catch {
    return null;
  } finally {
    await fs.unlink(pcmPath).catch(() => {});
  }
}

async function extractAudio(input, hintedSeconds) {
  const output = filepathTemp('stk_aud', '.ogg');
  try {
    const { audioLead: lead } = await probeMediaInfo(input);
    const duration = requestedAudioDuration(hintedSeconds);
    const validLead = lead > 0.01 && lead < duration ? lead : 0;
    const trim = validLead ? `atrim=start=${validLead.toFixed(3)},asetpts=PTS-STARTPTS,` : '';
    const audioDuration = Math.max(0.1, duration - validLead);
    await runFfmpeg(input, [
      '-vn', '-map', '0:a:0', '-af', `${trim}aresample=48000:async=1:first_pts=0`,
      '-t', String(audioDuration), '-c:a', 'libopus', '-b:a', '48k',
      '-ac', '1', '-ar', '48000', '-application', 'audio', '-map_metadata', '-1',
    ], output, 'ogg', undefined, AUDIO_FFMPEG_TIMEOUT);
    const audio = await fs.readFile(output);
    const real = oggOpusDuration(audio);
    const encodedSeconds = real ?? (await probeMediaInfo(output)).duration;
    if (audio.length <= 1024 || (encodedSeconds > 0 && encodedSeconds < 0.3)) return null;
    const waveform = await audioWaveform(output);
    return { audio, seconds: Math.max(1, Math.round(resolveAudioDuration(encodedSeconds, duration))), waveform };
  } catch (e) {
    logger.warn(`[!s+a] No se pudo extraer el audio: ${e?.message || e}`);
    return null;
  } finally {
    await fs.unlink(output).catch(() => {});
  }
}

async function addExifMetadata(webpBuffer, creatorName, customName) {
  try {
    const json = Buffer.from(JSON.stringify({
      'sticker-pack-id': crypto.randomBytes(32).toString('hex'),
      'sticker-pack-name': customName || getSetting('packName') || PACK_NAME,
      'sticker-pack-publisher': getSetting('packAuthor') ?? (creatorName ? ` ${creatorName}` : DEFAULT_PUBLISHER),
      emojis: ['🎭'],
    }), 'utf8');
    const exif = Buffer.concat([EXIF_HEADER, json]);
    exif.writeUInt32LE(json.length, 14);
    const img = new webp.Image();
    await img.load(webpBuffer);
    img.exif = exif;
    return await img.save(null);
  } catch (e) {
    logger.error(`Error agregando EXIF: ${e.message}`);
    return webpBuffer;
  }
}

function getErrorMessage(error) {
  if (error.userMsg) return error.userMsg;
  const msg = error.message?.toLowerCase() || '';
  if (msg.includes('decode')) return 'No se pudo leer el archivo. Prueba con otra imagen, video o gif.';
  if (msg.includes('timeout')) return 'El proceso tardó demasiado.';
  if (msg.includes('ffmpeg')) return 'No se pudo convertir. Prueba con otra imagen o video.';
  return 'Error al procesar el sticker.';
}

async function makeAndSendSticker({ sock, message, reply, input, isVideo, overlayText, withSound, creatorName, seconds, preFilter, customName }) {
  const jid = message.key.remoteJid;
  const audioJob = withSound ? extractAudio(input, seconds) : null;
  const webpBuffer = await convertToWebP(
    input, isVideo, overlayText, !withSound, preFilter,
  ).finally(() => audioJob);
  const sound = await audioJob;
  if (withSound && !sound) {
    throw Object.assign(new Error('No se pudo extraer audio del video.'), {
      userMsg: '!s+a no pudo crear el sticker con audio. Verifica que el video tenga sonido y prueba otra vez.',
    });
  }
  const sticker = await addExifMetadata(webpBuffer, creatorName, customName);

  if (sound) {
    await sendSoundSticker(sock, jid, { sticker, ...sound }, { quoted: message });
    return sendReaction(sock, message, '✅');
  }
  await Promise.all([
    sock.sendMessage(jid, { sticker, secureMetaServiceLabel: true }, { quoted: message }),
    sendReaction(sock, message, '✅'),
  ]);
}

/** !s <link> [completo] ["texto"]: baja el video del link y lo vuelve sticker centrado. */
async function stickerFromLink({ message, sock, reply, fail, link, body, withSound, creatorName, customName }) {
  const sender = message.key.participant || message.key.remoteJid;
  const missing = missingToolMsg(link);
  if (missing) {
    if (toldMissing.has(`${sender}|${missing}`)) return sendReaction(sock, message, '❌');
    toldMissing.add(`${sender}|${missing}`);
    return fail(missing);
  }
  if (activeJobs >= MAX_STICKER_JOBS && !hasPriority()) return sendReaction(sock, message, '❌');
  activeJobs++;
  let input = null;
  try {
    const { body: cleanBody, full } = parseLinkBody(body);
    const downloaded = await downloadLink(link, { withSound });
    input = downloaded.file;
    if (downloaded.isVideo) {
      const { size } = await fs.stat(input);
      if (size > MAX_STICKER_VIDEO_SIZE) return await fail(sizeText(size, MAX_STICKER_VIDEO_SIZE));
    }
    if (withSound && !downloaded.isVideo) return await fail('!s+a es para videos con audio. Ese link es una imagen.');

    await withQueueNotice(queueReply(reply), async () => {
      const preFilter = await buildLinkFilter(input, full);
      await makeAndSendSticker({
        sock, message, reply, input, isVideo: downloaded.isVideo,
        overlayText: parseOverlayText(cleanBody), withSound, creatorName, preFilter, customName,
      });
    });
  } catch (error) {
    if (error instanceof FfmpegBusyError) return sendReaction(sock, message, '❌');
    logger.error(`Error en !s con link: ${error?.stack || error}`);
    if (error?.userMsg === MISSING_MSG || error?.userMsg === IG_MISSING_MSG) toldMissing.add(`${sender}|${error.userMsg}`);
    await fail(getErrorMessage(error));
  } finally {
    activeJobs--;
    if (input) await fs.unlink(input).catch(() => {});
  }
}

const queueReply = (reply) => (ahead) => reply(
  `Hay ${ahead} ${ahead === 1 ? 'archivo' : 'archivos'} antes que el tuyo. Tu sticker sale en un momento.`,
);

const sizeText = (bytes, maxBytes = MAX_FILE_SIZE) => `Pesa ${(bytes / 1048576).toFixed(1)}MB. Máximo ${maxBytes / 1048576}MB.`;

// Núcleo compartido: crea y envía un sticker a partir de un link, un medio
// adjunto o un medio citado. Lo usan !s/!s+a (customName null, usa el paquete
// configurado) y !s-name/!s+a-name (customName fijo, puesto por quien pide el comando).
async function handleStickerRequest({ message, sock, reply, body, withSound, customName }) {
  const jid = message.key.remoteJid;
  const senderId = (message.key.participant || jid).replace(/:\d+@/, '@');
  const creatorName = message.pushName || senderId.split('@')[0];

  const fail = async (text) => {
    await sendReaction(sock, message, '❌');
    return reply(text);
  };

  const media = getMedia(message);
  const link = !media || media.invalid ? findLink(body) : null;
  if (link) return stickerFromLink({ message, sock, reply, fail, link, body, withSound, creatorName, customName });
  if (!media) {
    return fail(withSound
      ? 'Responde a un video con "!s+a", o manda "!s+a <link>".'
      : `Responde a una imagen o video con "!s", o manda "!s <link>" de ${SITES_TEXT}.`);
  }
  if (media.invalid) return fail('Formato no compatible. Envía una imagen, un video o un gif.');
  if (media.unsupported) return fail('Formato no compatible. Envía JPG, PNG, GIF, WEBP, BMP, MP4, WEBM, MOV, AVI o 3GP.');
  if (withSound && !media.isVideo) return fail('!s+a es para videos con audio. Para imágenes usa !s.');

  const maxFileSize = media.isVideo ? MAX_STICKER_VIDEO_SIZE : MAX_FILE_SIZE;
  const declaredSize = Number(media.content.fileLength) || 0;
  if (declaredSize > maxFileSize) return fail(sizeText(declaredSize, maxFileSize));

  if (activeJobs >= MAX_STICKER_JOBS && !hasPriority()) return sendReaction(sock, message, '❌');
  activeJobs++;

  const input = filepathTemp('stk_in', `.${media.ext}`);
  try {
    await downloadMedia(media.content, media.type, input, maxFileSize);

    await withQueueNotice(queueReply(reply), () => makeAndSendSticker({
      sock, message, reply, input, isVideo: media.isVideo, overlayText: parseOverlayText(body),
      withSound, creatorName, seconds: media.content.seconds, customName,
    }));
  } catch (error) {
    if (error.code === 'EMEDIA_TOO_LARGE') return await fail(sizeText(error.actualBytes || maxFileSize + 1, maxFileSize));
    if (error instanceof FfmpegBusyError) return sendReaction(sock, message, '❌');
    logger.error(`Error en !s: ${error?.stack || error}`);
    await fail(getErrorMessage(error));
  } finally {
    activeJobs--;
    await fs.unlink(input).catch(() => {});
  }
}

const handler = async (message, sock, reply) => {
  const body = getMessageContent(message);
  const soundCommand = new Set(['!s+a']);
  const withSound = soundCommand.has(body.split(/\s+/, 1)[0].toLowerCase());
  return handleStickerRequest({ message, sock, reply, body, withSound, customName: null });
};

module.exports = {
  command: '!s',
  aliases: ['!s+a'],
  handler,
  wrapText,
  handleStickerRequest,
};
