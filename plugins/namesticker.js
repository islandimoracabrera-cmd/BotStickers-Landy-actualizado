const { downloadContentFromMessage } = require('../utils/baileys');
const webpmux = require('node-webpmux');
const { getMessageContent, unwrapMessage } = require('../utils/common');
const logger = require('../utils/logger');
const { sendSoundSticker, findSoundStickerAudio } = require('../utils/soundSticker');
const { handleStickerRequest } = require('./stickers');
const zlib = require('zlib');
const MAX_STICKER_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_SOUND_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_WAS_METADATA_BYTES = 1024 * 1024;

async function collectLimited(stream, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error(`El archivo supera el límite de ${maxBytes} bytes.`);
      error.code = 'EMEDIA_TOO_LARGE';
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function modifyWasMetadata(originalBuf, newName, newPublisher) {
  const buf = Buffer.from(originalBuf);

  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
  }
  if (eocdOffset < 0) throw new Error('EOCD no encontrado — no es un ZIP válido');

  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const cdSize   = buf.readUInt32LE(eocdOffset + 12);
  const cdCount  = buf.readUInt16LE(eocdOffset + 8);

  const cdEntries = [];
  let cdPos = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(cdPos) !== 0x02014b50) throw new Error('CD entry inválida en ' + cdPos);
    const fnLen      = buf.readUInt16LE(cdPos + 28);
    const extraLen   = buf.readUInt16LE(cdPos + 30);
    const commentLen = buf.readUInt16LE(cdPos + 32);
    const filename   = buf.slice(cdPos + 46, cdPos + 46 + fnLen).toString('utf8');
    cdEntries.push({
      filename,
      compMethod:  buf.readUInt16LE(cdPos + 10),
      crc:         buf.readUInt32LE(cdPos + 16),
      compSize:    buf.readUInt32LE(cdPos + 20),
      uncompSize:  buf.readUInt32LE(cdPos + 24),
      localOffset: buf.readUInt32LE(cdPos + 42),
      cdPos,
      cdEntrySize: 46 + fnLen + extraLen + commentLen,
    });
    cdPos += 46 + fnLen + extraLen + commentLen;
  }

  const target = cdEntries.find(e => e.filename.includes('overridden_metadata'));
  if (!target) throw new Error('overridden_metadata no encontrado en el ZIP');

  const lhOffset   = target.localOffset;
  const lhFlags    = buf.readUInt16LE(lhOffset + 6);
  const hasDD      = !!(lhFlags & 0x0008);
  const lhFnLen    = buf.readUInt16LE(lhOffset + 26);
  const lhExtraLen = buf.readUInt16LE(lhOffset + 28);
  const dataStart  = lhOffset + 30 + lhFnLen + lhExtraLen;

  if (target.uncompSize > MAX_WAS_METADATA_BYTES) {
    throw new Error(`La metadata del sticker supera el límite de ${MAX_WAS_METADATA_BYTES} bytes.`);
  }
  const origCompData = buf.slice(dataStart, dataStart + target.compSize);
  let origRaw;
  if (target.compMethod === 0) origRaw = origCompData;
  else if (target.compMethod === 8) {
    origRaw = zlib.inflateRawSync(origCompData, { maxOutputLength: MAX_WAS_METADATA_BYTES });
  } else throw new Error('Método de compresión ZIP no admitido en la metadata.');
  if (origRaw.length > MAX_WAS_METADATA_BYTES || origRaw.length !== target.uncompSize) {
    throw new Error('El tamaño de la metadata ZIP no coincide con su descriptor.');
  }
  const origMeta     = JSON.parse(origRaw.toString());

  const newMeta    = { ...origMeta, 'sticker-pack-name': newName, 'sticker-pack-publisher': newPublisher };
  const newMetaBuf = Buffer.from(JSON.stringify(newMeta), 'utf8');
  const newComp    = target.compMethod === 0
    ? newMetaBuf
    : zlib.deflateRawSync(newMetaBuf, { level: 6 });
  const newCrc    = crc32(newMetaBuf);
  const sizeDelta = newComp.length - target.compSize;

  const prefix = Buffer.from(buf.slice(0, dataStart));
  if (!hasDD) {
    prefix.writeUInt32LE(newCrc,              lhOffset + 14);
    prefix.writeUInt32LE(newComp.length,      lhOffset + 18);
    prefix.writeUInt32LE(newMetaBuf.length,   lhOffset + 22);
  }

  let middle;
  if (hasDD) {
    const descriptorOffset = dataStart + target.compSize;
    if (descriptorOffset + 12 > cdOffset) throw new Error('ZIP data descriptor truncado');
    const hasSignature = descriptorOffset + 16 <= cdOffset
      && buf.readUInt32LE(descriptorOffset) === 0x08074b50
      && buf.readUInt32LE(descriptorOffset + 4) === target.crc
      && buf.readUInt32LE(descriptorOffset + 8) === target.compSize
      && buf.readUInt32LE(descriptorOffset + 12) === target.uncompSize;
    const descriptorLength = hasSignature ? 16 : 12;
    const valueOffset = hasSignature ? 4 : 0;
    if (buf.readUInt32LE(descriptorOffset + valueOffset) !== target.crc
      || buf.readUInt32LE(descriptorOffset + valueOffset + 4) !== target.compSize
      || buf.readUInt32LE(descriptorOffset + valueOffset + 8) !== target.uncompSize) {
      throw new Error('ZIP data descriptor inválido');
    }
    const nextEntry = descriptorOffset + descriptorLength;
    const newDD = Buffer.alloc(descriptorLength);
    if (hasSignature) newDD.writeUInt32LE(0x08074b50, 0);
    newDD.writeUInt32LE(newCrc, valueOffset);
    newDD.writeUInt32LE(newComp.length, valueOffset + 4);
    newDD.writeUInt32LE(newMetaBuf.length, valueOffset + 8);
    middle = Buffer.concat([newDD, buf.slice(nextEntry, cdOffset)]);
  } else {
    middle = buf.slice(dataStart + target.compSize, cdOffset);
  }

  const newCdBuf = Buffer.from(buf.slice(cdOffset, cdOffset + cdSize));
  for (const e of cdEntries) {
    const pos = e.cdPos - cdOffset;
    if (e.filename === target.filename) {
      newCdBuf.writeUInt32LE(newCrc,             pos + 16);
      newCdBuf.writeUInt32LE(newComp.length,     pos + 20);
      newCdBuf.writeUInt32LE(newMetaBuf.length,  pos + 24);
    } else if (e.localOffset > target.localOffset) {
      newCdBuf.writeUInt32LE(e.localOffset + sizeDelta, pos + 42);
    }
  }

  const newEocd = Buffer.from(buf.slice(eocdOffset));
  newEocd.writeUInt32LE(cdOffset + sizeDelta, 16);

  return Buffer.concat([prefix, newComp, middle, newCdBuf, newEocd]);
}

const EXIF_HEADER = Buffer.from([
  0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
  0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
]);

function buildExif(data) {
  const json = Buffer.from(JSON.stringify(data), 'utf8');
  const exif = Buffer.concat([EXIF_HEADER, json]);
  exif.writeUInt32LE(json.length, 14);
  return exif;
}

function readExifJson(exif) {
  if (!exif) return {};
  const start = exif.indexOf('{');
  const end = exif.lastIndexOf('}');
  if (start < 0 || end < start) return {};
  try {
    const data = JSON.parse(exif.slice(start, end + 1).toString('utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function downloadSticker(stickerMsgObj) {
  if (Number(stickerMsgObj?.fileLength) > MAX_STICKER_INPUT_BYTES) throw new Error('El sticker supera el límite de tamaño admitido.');
  const stream = await downloadContentFromMessage(stickerMsgObj, 'sticker');
  return { buf: await collectLimited(stream, MAX_STICKER_INPUT_BYTES), meta: stickerMsgObj };
}

async function downloadAudio(audioMsg) {
  try {
    if (Number(audioMsg?.fileLength) > MAX_SOUND_INPUT_BYTES) throw new Error('El audio supera el límite de tamaño admitido.');
    const stream = await downloadContentFromMessage(audioMsg, 'audio');
    const buf = await collectLimited(stream, MAX_SOUND_INPUT_BYTES);
    return buf.length ? buf : null;
  } catch (e) {
    if (e.code === 'EMEDIA_TOO_LARGE') throw e;
    logger.warn(`[s-name] No se pudo bajar el audio del sticker: ${e.message}`);
    return null;
  }
}

function quotedContext(message) {
  const m = unwrapMessage(message?.message);
  return (
    m?.extendedTextMessage?.contextInfo ||
    m?.imageMessage?.contextInfo ||
    m?.videoMessage?.contextInfo ||
    m?.documentMessage?.contextInfo ||
    m?.audioMessage?.contextInfo
  );
}

function resolveQuotedSticker(message) {
  const q = unwrapMessage(quotedContext(message)?.quotedMessage);
  if (!q) return null;

  return (
    q.stickerMessage ||
    q.viewOnceMessage?.message?.stickerMessage ||
    q.ephemeralMessage?.message?.stickerMessage ||
    q.documentWithCaptionMessage?.message?.stickerMessage ||
    null
  );
}

// !s-name <link o responde/adjunta imagen o video> "nombre": crea un sticker nuevo con
// ese nombre de paquete. !s+a-name hace lo mismo pero con audio (solo video).
// Si en cambio se responde a un sticker ya existente, !s-name sigue funcionando como
// antes: renombra ese sticker (modo "!s-name "paquete" ["autor"]").
const CREATE_NAME_RE = /^!s(?:\+a)?-name\s*[\s\S]*?["“”]([^"“”]+)["“”]\s*$/i;

const handler = async (message, sock, reply) => {
  const body    = getMessageContent(message).trim();
  const chat    = message.key.remoteJid;
  const cmdWord = body.split(/\s+/, 1)[0].toLowerCase();
  const withSound = cmdWord === '!s+a-name';

  const stickerMsg = withSound ? null : resolveQuotedSticker(message);
  if (!stickerMsg) {
    const createMatch = body.match(CREATE_NAME_RE);
    if (!createMatch) {
      return reply(withSound
        ? 'Uso: !s+a-name <link o responde/adjunta un video con audio> "nombre del sticker"'
        : 'Uso: !s-name <link o responde/adjunta una imagen o video> "nombre del sticker"\nPara renombrar un sticker ya hecho, respóndele con !s-name "paquete" "autor".');
    }
    const customName = createMatch[1].trim();
    if (!customName) return reply('El nombre del sticker no puede estar vacío.');
    return handleStickerRequest({ message, sock, reply, body, withSound, customName });
  }

  const match = body.match(/^!s-name\s+[“"]([^“”"]+)[”"](?:\s+[“"]([^“”"]+)[”"])?/i);
  if (!match) {
    return reply('Uso: !s-name "paquete" "autor"\nEjemplo: !s-name "mis stickers" "mi nombre"\nSin autor: !s-name "mis stickers"');
  }

  const newName      = match[1];
  const newPublisher = match[2] || '';

  try {
    const { buf, meta: origMeta } = await downloadSticker(stickerMsg);
    if (!buf || !buf.length) return reply('No se pudo descargar el sticker.');

    let resultBuf;
    let sendMimetype;
    let webpAnimated = false;

    const isZip = buf[0] === 0x50 && buf[1] === 0x4B && buf[2] === 0x03 && buf[3] === 0x04;

    if (isZip) {
      resultBuf    = modifyWasMetadata(buf, newName, newPublisher);
      sendMimetype = 'application/was';
    } else if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) {
      const img     = new webpmux.Image();
      await img.load(buf);
      img.exif     = buildExif({ ...readExifJson(img.exif), 'sticker-pack-name': newName, 'sticker-pack-publisher': newPublisher });
      resultBuf    = await img.save(null);
      sendMimetype = 'image/webp';
      webpAnimated = !!img.hasAnim;
    } else {
      return reply('Formato de sticker no reconocido.');
    }

    const height     = origMeta?.height || 512;
    const width      = origMeta?.width  || 512;
    const isAnimated = sendMimetype === 'application/was' || webpAnimated;

    const audioMsg = sendMimetype === 'image/webp'
      ? stickerMsg.audioMessage || findSoundStickerAudio(quotedContext(message)?.stanzaId)
      : null;
    if (audioMsg?.mediaKey) {
      const audio = await downloadAudio(audioMsg);
      if (audio) {
        await sendSoundSticker(sock, chat, {
          sticker: resultBuf, audio, seconds: audioMsg.seconds, waveform: audioMsg.waveform,
        }, { quoted: message });
        return;
      }
    }

    await sock.sendMessage(chat, {
      sticker:     resultBuf,
      mimetype:    sendMimetype,
      isAnimated,
      height,
      width,
    }, { quoted: message });

  } catch (e) {
    logger.error(`[s-name] ${e.stack || e.message}`);
    reply('Error al renombrar el sticker.');
  }
};

module.exports = {
  command: '!s-name',
  aliases: ['!s+a-name'],
  handler,
  modifyWasMetadata,
  MAX_WAS_METADATA_BYTES,
  collectLimited,
  quotedContext,
  resolveQuotedSticker,
};
