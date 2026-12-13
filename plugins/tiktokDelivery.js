'use strict';

const path = require('path');
const { OWNERS, isOwner } = require('../config/owner');
const { getMessageContent, unwrapMessage } = require('../utils/common');
const { downloadDcg, removeDownloaded } = require('../utils/downloadCommands');
const {
  MAX_VIDEO_BYTES,
  MAX_CAPTION_LENGTH,
  captionLength,
  scheduledOwnerVideoService,
} = require('../utils/scheduledOwnerVideo');

const USAGE = [
  'Uso (solo dueño):',
  '• Responde a un video o adjunta uno: `!subir tiktok #free fire 17:45`',
  '• O escribe un link descargable: `!subir tiktok <link> #free fire 17:45`',
  'También acepta `!tiktoksubir` en vez de `!subir tiktok`.',
  'La hora usa el horario local de Termux. Si ya pasó hoy, se programa para mañana.',
  'A esa hora el bot te enviará el video y la descripción juntos por privado; tú lo publicarás manualmente en TikTok.',
].join('\n');

function parseRequest(body) {
  const text = String(body || '').trim();
  const command = text.match(/^!subir\s+tiktok(?:\s+|$)([\s\S]*)$/i)
    || text.match(/^!tiktoksubir(?:\s+|$)([\s\S]*)$/i);
  if (!command) return null;
  const rest = command[1] || '';
  const timeMatch = rest.match(/(?:^|\s)(\d{1,2}:\d{2})\s*$/);
  if (!timeMatch) return { error: 'Falta la hora en formato 12:00 o 4:25.\n\n' + USAGE };
  const [hour, minute] = timeMatch[1].split(':').map(Number);
  if (hour > 23 || minute > 59) return { error: 'La hora no es válida. Usa formato de 24 horas, por ejemplo 12:00 o 17:45.\n\n' + USAGE };

  const beforeTime = rest.slice(0, timeMatch.index).trim();
  const linkMatch = beforeTime.match(/^(https?:\/\/\S+)(?:\s+|$)/i);
  const url = linkMatch ? linkMatch[1].replace(/[),.;]+$/, '') : null;
  const caption = (linkMatch ? beforeTime.slice(linkMatch[0].length) : beforeTime).trim();
  if (captionLength(caption) > MAX_CAPTION_LENGTH) {
    return { error: `La descripción supera el máximo de ${MAX_CAPTION_LENGTH} caracteres.` };
  }
  return { url, caption, hour, minute, time: timeMatch[1] };
}

function nextLocalOccurrence(hour, minute, now = new Date()) {
  const date = new Date(now);
  date.setSeconds(0, 0);
  date.setHours(hour, minute, 0, 0);
  if (date.getTime() <= now.getTime()) date.setDate(date.getDate() + 1);
  if (date.getHours() !== hour || date.getMinutes() !== minute) {
    throw new Error('Esa hora local no existe por un cambio de horario. Elige otra hora.');
  }
  return date;
}

function pickVideo(message) {
  const content = unwrapMessage(message);
  if (!content) return null;
  if (content.videoMessage) return { media: content.videoMessage, type: 'video' };
  if (content.documentMessage?.mimetype?.startsWith('video/')) return { media: content.documentMessage, type: 'document' };
  return null;
}

function getVideoSource(message) {
  const content = unwrapMessage(message?.message);
  if (!content) return null;
  const attached = pickVideo(content);
  if (attached) return attached;
  const context = content.extendedTextMessage?.contextInfo
    || content.imageMessage?.contextInfo
    || content.videoMessage?.contextInfo
    || content.documentMessage?.contextInfo;
  return context?.quotedMessage ? pickVideo(context.quotedMessage) : null;
}

function resolveOwnerJid(message) {
  const key = message?.key || {};
  const candidates = [key.remoteJid, key.participant, key.participantAlt, key.participantPn, key.remoteJidAlt, key.remoteJidPn];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.endsWith('@s.whatsapp.net') && isOwner(candidate)) return candidate;
  }
  if (OWNERS.length) return `${OWNERS[0]}@s.whatsapp.net`;
  throw new Error('No pude identificar el número privado del dueño. Revisa OWNER_NUMBERS o la lista de dueños del bot.');
}

function createPlugin(dependencies = {}) {
  const service = dependencies.service || scheduledOwnerVideoService;
  const linkDownloader = dependencies.downloadDcg || downloadDcg;
  const deleteDownloaded = dependencies.removeDownloaded || removeDownloaded;
  const ownerResolver = dependencies.resolveOwnerJid || resolveOwnerJid;
  return {
    command: '!subir',
    aliases: ['!tiktoksubir'],
    ownerOnly: true,
    handler: async (message, sock, reply, _isGroup, suppliedBody) => {
      const body = suppliedBody || getMessageContent(message);
      const request = parseRequest(body);
      if (!request) return reply(USAGE);
      if (request.error) return reply(request.error);

      let scheduledAt;
      try { scheduledAt = nextLocalOccurrence(request.hour, request.minute); }
      catch (error) { return reply(error.message); }

      let downloaded = null;
      try {
        service.setSocket(sock);
        const ownerJid = ownerResolver(message);
        let job;
        if (request.url) {
          downloaded = await linkDownloader(request.url, null, MAX_VIDEO_BYTES);
          if (!downloaded?.isVideo) throw new Error('El link no contiene un video descargable.');
          const ext = path.extname(downloaded.file).slice(1).toLowerCase();
          if (!['mp4', 'm4v', 'mov', 'webm'].includes(ext)) {
            throw new Error('El link descargó un formato que WhatsApp no admite aquí. Usa MP4, MOV o WebM.');
          }
          job = await service.scheduleLocalFile({
            sourceFile: downloaded.file,
            ownerJid,
            caption: request.caption,
            scheduledAt: scheduledAt.toISOString(),
          });
        } else {
          const source = getVideoSource(message);
          if (!source) return reply(USAGE);
          job = await service.scheduleMessageVideo({
            media: source.media,
            type: source.type,
            ownerJid,
            caption: request.caption,
            scheduledAt: scheduledAt.toISOString(),
          });
        }
        const display = scheduledAt.toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' });
        return reply(`Listo. Guardé el video y la descripción para enviártelos al privado el ${display} (hora local de Termux). No se publicará en TikTok; tendrás que subirlo manualmente.`);
      } catch (error) {
        return reply(error?.message || 'No pude guardar el video programado.');
      } finally {
        if (downloaded) await deleteDownloaded(downloaded);
      }
    },
  };
}

const plugin = createPlugin();
module.exports = { ...plugin, createPlugin, parseRequest, nextLocalOccurrence, getVideoSource, resolveOwnerJid, USAGE };
