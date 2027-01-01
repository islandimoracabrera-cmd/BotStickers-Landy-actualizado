'use strict';

const { getMessageContent } = require('../utils/common');
const { findLink } = require('../utils/linkMedia');
const { extractPublicMetadata, formatVideoInfo, formatProfileInfo, isProfileUrl } = require('../utils/publicVideoInfo');
const { parseReminderRequest, reminderService } = require('../utils/reminders');
const { fetchProfile, parseUsername } = require('../utils/tiktokLive');

const VIDEO_USAGE = 'Uso: !videoinfo <link del video> (también: !video info <link>).';
const PROFILE_USAGE = 'Uso: !perfilinfo @usuario (TikTok) o <link del perfil o de un video público>.';
const TIKTOK_PROFILE_URL = /^https?:\/\/(?:www\.|m\.)?tiktok\.com\/@[\w.]+/i;
const POLL_USAGE = 'Uso: !encuesta <pregunta> | <opción 1> | <opción 2> [| más opciones]. Ejemplo: !encuesta ¿Qué jugamos? | Fútbol | Free Fire';

function senderJid(message) {
  return String(message?.key?.participant || message?.key?.participantPn || message?.key?.remoteJid || '')
    .replace(/:\d+@/, '@');
}

// Perfil de TikTok leído de su página oficial. Devuelve null si TikTok no lo
// entrega, para seguir con la consulta general.
async function officialTikTokProfile(fetcher, username) {
  const page = await fetcher(username).catch(() => null);
  if (!page) return null;
  const count = (value) => (value === undefined || value === null ? undefined : Number(value));
  const url = `https://www.tiktok.com/@${username}`;
  return formatProfileInfo({
    _type: 'profile',
    extractor_key: 'TikTok',
    webpage_url: url,
    channel: page.nickname,
    uploader_id: page.username || username,
    channel_follower_count: count(page.followers),
    channel_following_count: count(page.following),
    channel_likes_count: count(page.likes),
    channel_video_count: count(page.videos),
    channel_is_verified: page.verified,
    channel_description: page.bio || 'Sin descripción',
  }, url, true);
}

function tidyUrl(url) {
  return String(url || '').replace(/[),.;!?\]]+$/, '');
}

function parsePollRequest(body) {
  const match = String(body || '').trim().match(/^!encuesta\s+([\s\S]+)$/i);
  if (!match) return { error: POLL_USAGE };
  const fields = match[1].split('|').map((value) => value.trim());
  const question = fields.shift();
  const values = fields.filter(Boolean);
  if (!question || question.length > 100) return { error: 'La pregunta debe tener entre 1 y 100 caracteres.' };
  if (values.length < 2 || values.length > 12) return { error: 'La encuesta debe tener entre 2 y 12 opciones.' };
  if (values.some((option) => option.length > 100)) return { error: 'Cada opción debe tener como máximo 100 caracteres.' };
  if (new Set(values.map((option) => option.toLocaleLowerCase())).size !== values.length) {
    return { error: 'No repitas opciones en la encuesta.' };
  }
  return { question, values };
}

function formatReminderList(reminders, now = Date.now()) {
  if (!reminders.length) return 'No tienes recordatorios pendientes en este chat.';
  const lines = reminders.slice(0, 10).map((item) => {
    const due = new Date(item.dueAt).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' });
    return `• ${item.id.slice(0, 8)} — ${due} — ${item.text}`;
  });
  const overflow = reminders.length > lines.length ? `\nHay ${reminders.length - lines.length} recordatorios más.` : '';
  return `Tus recordatorios pendientes:\n${lines.join('\n')}${overflow}`;
}

function createPlugin(dependencies = {}) {
  const metadataFetcher = dependencies.extractPublicMetadata || extractPublicMetadata;
  const reminders = dependencies.reminderService || reminderService;
  const profileFetcher = dependencies.fetchTikTokProfile || fetchProfile;
  const now = dependencies.now || Date.now;

  return {
    command: '!videoinfo',
    aliases: ['!video', '!vídeoinfo', '!perfilinfo', '!recordatorio', '!recordatorios', '!cancelarrecordatorio', '!encuesta'],
    handler: async (message, sock, reply, isGroup, suppliedBody) => {
      const body = String(suppliedBody || getMessageContent(message) || '').trim();
      let command = body.split(/\s+/, 1)[0].toLowerCase();
      if (command === '!vídeoinfo') command = '!videoinfo';
      const chatJid = message?.key?.remoteJid;

      if (command === '!videoinfo' || command === '!video') {
        const isVideoInfoCommand = command === '!videoinfo' || /^!video\s+info(?:\s|$)/i.test(body);
        if (!isVideoInfoCommand) return reply(VIDEO_USAGE);
        const url = tidyUrl(findLink(body.replace(/^!videoinfo\b|^!video\s+info\b/i, '')));
        if (!url) return reply(VIDEO_USAGE);
        try {
          const result = await metadataFetcher(url);
          if (result.profileLink) return reply('Ese enlace parece ser un perfil, no un video. Usa !perfilinfo <link>.');
          return reply(formatVideoInfo(result.info, result.sourceUrl || url));
        } catch (error) {
          return reply(error?.message || 'No pude consultar los datos públicos de ese video.');
        }
      }

      if (command === '!perfilinfo') {
        const input = body.replace(/^!perfilinfo\b/i, '').trim();
        const url = input.startsWith('@')
          ? parseUsername(input) && `https://www.tiktok.com/@${parseUsername(input)}`
          : tidyUrl(findLink(input));
        if (!url) return reply(PROFILE_USAGE);
        if (TIKTOK_PROFILE_URL.test(url)) {
          const official = await officialTikTokProfile(profileFetcher, parseUsername(url));
          if (official) return reply(official);
        }
        try {
          const result = await metadataFetcher(url);
          // Enlaces cortos o de videos: ya resueltos, se consulta al creador.
          if (TIKTOK_PROFILE_URL.test(result.sourceUrl || '')) {
            const official = await officialTikTokProfile(profileFetcher, parseUsername(result.sourceUrl));
            if (official) return reply(official);
          }
          return reply(formatProfileInfo(result.info, result.sourceUrl || url, result.profileLink || isProfileUrl(url)));
        } catch (error) {
          return reply(error?.message || 'No pude consultar los datos públicos de ese perfil.');
        }
      }

      if (command === '!recordatorio') {
        const request = parseReminderRequest(body, now());
        if (request.error) return reply(request.error);
        try {
          const reminder = reminders.add({
            chatJid,
            userJid: senderJid(message),
            text: request.text,
            dueAt: request.dueAt,
          });
          const due = new Date(reminder.dueAt).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' });
          return reply(`Recordatorio guardado (${reminder.id.slice(0, 8)}). Te avisaré aquí el ${due}. Si el bot se desconecta, lo enviaré al reconectarse.`);
        } catch (error) {
          return reply(error?.message || 'No pude guardar el recordatorio.');
        }
      }

      if (command === '!recordatorios') {
        return reply(formatReminderList(reminders.list({ chatJid, userJid: senderJid(message) }), now()));
      }

      if (command === '!cancelarrecordatorio') {
        const id = body.replace(/^!cancelarrecordatorio\b/i, '').trim();
        if (!id) return reply('Uso: !cancelarrecordatorio <id>. Consulta tus avisos con !recordatorios.');
        try {
          const cancelled = reminders.cancel({ id, chatJid, userJid: senderJid(message) });
          return reply(cancelled ? `Cancelé el recordatorio ${id.slice(0, 8)}.` : 'No encontré un recordatorio tuyo con ese ID en este chat.');
        } catch (error) {
          return reply(error?.message || 'No pude cancelar el recordatorio.');
        }
      }

      if (command === '!encuesta') {
        if (!isGroup || !String(chatJid || '').endsWith('@g.us')) return reply('Usa !encuesta dentro de un grupo.');
        const request = parsePollRequest(body);
        if (request.error) return reply(request.error);
        try {
          await sock.sendMessage(chatJid, { poll: { name: request.question, values: request.values, selectableCount: 1 } });
        } catch (error) {
          return reply(`No pude crear la encuesta: ${error?.message || 'WhatsApp rechazó el mensaje.'}`);
        }
      }
    },
    setSocket(sock) { reminders.setSocket(sock); },
  };
}

const plugin = createPlugin();

module.exports = {
  ...plugin,
  createPlugin,
  parsePollRequest,
  formatReminderList,
  senderJid,
  VIDEO_USAGE,
  PROFILE_USAGE,
  POLL_USAGE,
};
