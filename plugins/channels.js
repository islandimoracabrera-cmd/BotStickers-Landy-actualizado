'use strict';

const path = require('node:path');
const { downloadContentFromMessage } = require('../utils/baileys');
const { getMessageContent, unwrapMessage } = require('../utils/common');
const { isOwnerMessage } = require('../config/owner');
const { hasPriority } = require('../utils/ffmpegQueue');
const { createWhatsAppChannelStore, COOLDOWN_MS } = require('../utils/whatsappChannelStore');

const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const store = createWhatsAppChannelStore();
const inFlightSenders = new Set();
const MEDIA_TYPES = [
  ['imageMessage', 'image', 'image'],
  ['videoMessage', 'video', 'video'],
  ['audioMessage', 'audio', 'audio'],
  ['documentMessage', 'document', 'document'],
  ['stickerMessage', 'sticker', 'sticker'],
];

function isPrivateChat(jid) {
  return typeof jid === 'string' && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'));
}

function isMainAccount() {
  return !String(process.env.BOT_MANAGED_ACCOUNT_ID || '').trim();
}

function ownerInPrivate(message) {
  const remoteJid = String(message?.key?.remoteJid || '');
  const sender = message?.key?.participant || message?.key?.participantAlt || remoteJid;
  return isPrivateChat(remoteJid) && isOwnerMessage(message?.key, sender);
}

function parseChannelInput(input) {
  const value = String(input || '').trim();
  if (!value) return null;
  if (/^\d{3,}@newsletter$/.test(value)) return { type: 'jid', key: value, invite: '' };
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || !['whatsapp.com', 'www.whatsapp.com'].includes(url.hostname.toLowerCase())) return null;
  const match = url.pathname.match(/^\/channel\/([A-Za-z0-9_-]{6,120})\/?$/);
  return match ? { type: 'invite', key: match[1], invite: value.slice(0, 300) } : null;
}

function channelRole(metadata) {
  const candidates = [
    metadata?.viewer_metadata?.role,
    metadata?.viewerMetadata?.role,
    metadata?.viewer_role,
    metadata?.viewerRole,
    metadata?.role,
  ];
  return candidates.map((role) => String(role || '').toUpperCase()).find(Boolean) || '';
}

function canPublish(metadata) {
  return ['ADMIN', 'OWNER'].includes(channelRole(metadata));
}

function channelJidFromMetadata(metadata) {
  const candidates = [metadata?.id, metadata?.jid, metadata?.newsletterJid];
  return candidates.find((jid) => typeof jid === 'string' && /^\d{3,}@newsletter$/.test(jid)) || '';
}

async function lookupMetadata(sock, type, key) {
  if (typeof sock?.newsletterMetadata !== 'function') throw new Error('Esta versión de Baileys no permite consultar los permisos del canal.');
  return sock.newsletterMetadata(type, key);
}

function quotedMessage(message) {
  const own = unwrapMessage(message?.message);
  for (const item of Object.values(own || {})) {
    const quoted = item?.contextInfo?.quotedMessage;
    if (quoted) return { message: unwrapMessage(quoted), context: item.contextInfo };
  }
  return null;
}

function payloadFromMessage(rawMessage) {
  const content = unwrapMessage(rawMessage);
  if (!content || typeof content !== 'object') return null;
  for (const [field, type, downloadType] of MEDIA_TYPES) {
    if (content[field]) return { kind: 'media', type, downloadType, content: content[field] };
  }
  if (content.contactMessage) {
    const contact = content.contactMessage;
    return { kind: 'simple', type: 'contact', payload: { contacts: { displayName: contact.displayName || 'Contacto', contacts: [{ vcard: contact.vcard || '' }] } } };
  }
  if (content.contactsArrayMessage) {
    const contacts = content.contactsArrayMessage;
    return { kind: 'simple', type: 'contacts', payload: { contacts: { displayName: contacts.displayName || 'Contactos', contacts: contacts.contacts || [] } } };
  }
  if (content.locationMessage) {
    const location = content.locationMessage;
    return {
      kind: 'simple',
      type: 'location',
      payload: { location: {
        degreesLatitude: location.degreesLatitude,
        degreesLongitude: location.degreesLongitude,
        name: location.name || '',
        address: location.address || '',
      } },
    };
  }
  const text = content.conversation || content.extendedTextMessage?.text || '';
  return text ? { kind: 'text', type: 'text', text: String(text) } : null;
}

function filenameExtension(media) {
  const name = String(media?.fileName || '');
  const byName = path.extname(name).toLowerCase();
  if (/^\.[a-z0-9]{1,8}$/.test(byName)) return byName;
  const mime = String(media?.mimetype || '').toLowerCase();
  const map = {
    'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
    'video/mp4': '.mp4', 'video/3gpp': '.3gp', 'audio/ogg': '.ogg', 'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a', 'application/pdf': '.pdf', 'application/zip': '.zip',
  };
  return map[mime] || '.bin';
}

async function downloadMedia(media) {
  const chunks = [];
  let size = 0;
  const stream = await downloadContentFromMessage(media.content, media.downloadType);
  for await (const part of stream) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += chunk.length;
    if (size > MAX_MEDIA_BYTES) {
      stream.destroy?.();
      throw new Error(`El archivo supera el máximo local de ${Math.round(MAX_MEDIA_BYTES / (1024 * 1024))} MiB para archivo y publicación.`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function contentForMedia(media, buffer, caption) {
  const mime = String(media.content?.mimetype || 'application/octet-stream');
  if (media.type === 'image') return { image: buffer, mimetype: mime, ...(caption ? { caption } : {}) };
  if (media.type === 'video') return { video: buffer, mimetype: mime, ...(caption ? { caption } : {}) };
  if (media.type === 'document') return {
    document: buffer,
    mimetype: mime,
    fileName: String(media.content?.fileName || 'archivo'),
    ...(caption ? { caption } : {}),
  };
  if (media.type === 'audio') return { audio: buffer, mimetype: mime, ptt: !!media.content?.ptt };
  return { sticker: buffer };
}

function getTextAfterCommand(body) {
  return String(body || '').trim().replace(/^!cn(?:\s+|$)/i, '').trim();
}

function publicationSource(message, body) {
  const own = payloadFromMessage(message?.message);
  const text = getTextAfterCommand(body);
  if (own?.kind === 'media') return { source: own, text, quoted: false };
  if (own?.kind === 'simple' && !text) return { source: own, text: '', quoted: false };
  const quoted = quotedMessage(message);
  const quotedPayload = quoted ? payloadFromMessage(quoted.message) : null;
  if (quotedPayload?.kind === 'media') {
    const originalCaption = String(quotedPayload.content?.caption || '').trim();
    return { source: quotedPayload, text: [originalCaption, text].filter(Boolean).join('\n'), quoted: true };
  }
  if (quotedPayload?.kind === 'simple') return { source: quotedPayload, text, quoted: true };
  if (quotedPayload?.kind === 'text') return { source: { ...quotedPayload, text: [quotedPayload.text, text].filter(Boolean).join('\n') }, text, quoted: true };
  if (text) return { source: { kind: 'text', type: 'text', text }, text, quoted: false };
  if (own?.kind === 'text' && own.text && !/^!cn$/i.test(own.text.trim())) {
    return { source: { kind: 'text', type: 'text', text: own.text }, text: own.text, quoted: false };
  }
  return null;
}

function ownerCommandsHelp() {
  return [
    'Canales de WhatsApp (cuenta principal; el canal debe mostrar rol ADMIN u OWNER):',
    '!registrarcanal <enlace o JID> — registrar y verificar un canal.',
    '!cns — ver los canales registrados y su estado.',
    '!activarcanal <número> — seleccionar el destino global de !cn.',
    '!desactivarcanal — quitar el destino activo.',
    '!cn <texto> — publicar texto; también acepta responder o adjuntar texto, imagen, video, audio, documento o sticker.',
    'Cada remitente puede publicar como máximo una vez cada 24 horas. La publicación se archiva localmente; detén el bot y elimina manualmente los archivos de data/whatsapp-channels/ para borrarla.',
  ].join('\n');
}

function createChannelsPlugin(options = {}) {
  const channelStore = options.store || store;
  const mediaDownloader = options.downloadMedia || downloadMedia;
  const now = options.now || (() => Date.now());
  const metadataLookup = options.lookupMetadata || lookupMetadata;
  let lastListedChannelJids = [];

  async function requireMain(reply) {
    if (isMainAccount()) return true;
    await reply('La gestión y publicación en canales solo está habilitada desde la cuenta principal.');
    return false;
  }

  async function verifiedChannels(sock) {
    const registered = channelStore.list();
    const verified = [];
    for (let index = 0; index < registered.length; index++) {
      const channel = registered[index];
      try {
        const metadata = await metadataLookup(sock, 'jid', channel.jid);
        if (canPublish(metadata)) verified.push({ channel, metadata });
      } catch {}
    }
    return verified;
  }

  async function listChannels(sock, reply) {
    const verified = await verifiedChannels(sock);
    lastListedChannelJids = verified.map(({ channel }) => channel.jid);
    if (!verified.length) return reply('No hay canales registrados con permiso ADMIN/OWNER vigente. El bot no puede enumerar todos los canales; registra uno con !registrarcanal <enlace o JID> desde el privado del dueño.');
    const active = channelStore.active()?.jid;
    const rows = verified.map(({ channel, metadata }, index) => {
      const name = String(metadata?.name || metadata?.thread_metadata?.name || channel.name || channel.jid);
      return `${index + 1}. ${name}${active === channel.jid ? ' [ACTIVO]' : ''} — ${channelRole(metadata)}`;
    });
    return reply(`Canales registrados y verificados (el bot no puede enumerar automáticamente los demás):\n${rows.join('\n')}\n\nActiva un canal con !activarcanal <número>.`);
  }

  async function registerChannel(sock, reply, body) {
    const input = String(body || '').trim().replace(/^!registrarcanal\s*/i, '').trim();
    const parsed = parseChannelInput(input);
    if (!parsed) return reply('Uso: !registrarcanal <enlace https://whatsapp.com/channel/... o JID terminado en @newsletter>.');
    let metadata;
    try { metadata = await metadataLookup(sock, parsed.type, parsed.key); }
    catch (error) { return reply(`No pude consultar el canal: ${String(error?.message || error).slice(0, 220)}`); }
    const jid = parsed.type === 'jid' ? parsed.key : channelJidFromMetadata(metadata);
    if (!jid) return reply('WhatsApp no devolvió un JID válido para ese enlace. No registré ningún canal.');
    if (!canPublish(metadata)) return reply(`No registré el canal: la cuenta principal no tiene permiso de publicación ADMIN/OWNER verificado (rol recibido: ${channelRole(metadata) || 'desconocido'}).`);
    try {
      const channel = channelStore.register({
        jid,
        name: metadata?.name || metadata?.thread_metadata?.name || '',
        role: channelRole(metadata),
        invite: parsed.invite,
      });
      return reply(`Canal verificado y registrado: ${channel.name || channel.jid} (${channel.role}). Usa !cns y luego !activarcanal <número>.`);
    } catch (error) {
      return reply(`No pude guardar el canal: ${String(error?.message || error).slice(0, 220)}`);
    }
  }

  async function activateChannel(sock, reply, body) {
    const match = String(body || '').trim().match(/^!activarcanal\s+(\d+)\s*$/i);
    if (!match) return reply('Uso: !activarcanal <número>. Revisa el listado con !cns.');
    const index = Number(match[1]);
    if (!Number.isSafeInteger(index) || index < 1) return reply('Escribe un número de canal válido. Usa !cns para ver la lista.');
    const jid = lastListedChannelJids[index - 1];
    if (!jid) return reply('No hay un canal con ese número en el último listado. Usa !cns y vuelve a intentarlo.');
    let metadata;
    try { metadata = await metadataLookup(sock, 'jid', jid); }
    catch (error) { return reply(`No pude volver a verificar ese canal; no cambié el destino activo. ${String(error?.message || error).slice(0, 180)}`); }
    if (!canPublish(metadata)) return reply('No activé ese canal: el permiso ADMIN/OWNER no se pudo verificar ahora. Ejecuta !cns y vuelve a intentarlo.');
    const channel = channelStore.list().find((entry) => entry.jid === jid);
    if (!channel) return reply('Ese canal ya no está registrado. Usa !cns para ver la lista actual.');
    const result = channelStore.activateJid(channel.jid);
    if (!result.ok) return reply(result.message);
    return reply(`Canal activo para !cn: ${metadata?.name || metadata?.thread_metadata?.name || result.channel.name || result.channel.jid}.`);
  }

  async function postToChannel(message, sock, reply, body, isGroup) {
    const chat = String(message?.key?.remoteJid || '');
    if (!isGroup && !(isPrivateChat(chat) && ownerInPrivate(message))) {
      return reply('!cn solo se acepta en grupos o en el chat privado del dueño; no funciona en privados de otras personas.');
    }
    const source = publicationSource(message, body);
    if (!source) return reply('Uso: !cn <texto>, o responde con !cn a un mensaje/adjunto que WhatsApp permita reenviar al canal.');
    const channel = channelStore.active();
    if (!channel) return reply('No hay un canal activo. El dueño debe registrar uno con !registrarcanal y seleccionarlo con !activarcanal <número>.');
    const sender = String(message?.key?.participantPn || message?.key?.participantAlt || message?.key?.participant || chat).replace(/:\d+@/, '@');
    const remaining = channelStore.remainingMs(sender, now());
    if (remaining > 0 && !hasPriority()) {
      const hours = Math.ceil(remaining / (60 * 60 * 1000));
      return reply(`Ya publicaste durante las últimas 24 horas. Podrás volver a usar !cn en aproximadamente ${hours} hora(s).`);
    }
    if (inFlightSenders.has(sender) && !hasPriority()) return reply('Ya hay una publicación tuya en curso. Espera a que termine.');
    inFlightSenders.add(sender);
    let archived;
    try {
      let metadata;
      try { metadata = await metadataLookup(sock, 'jid', channel.jid); }
      catch (error) { return reply(`No pude volver a verificar el canal. No se publicó: ${String(error?.message || error).slice(0, 180)}`); }
      if (!canPublish(metadata)) return reply('No se publicó: el bot ya no aparece con rol ADMIN/OWNER en el canal activo.');

      let mediaBuffer = null;
      let mediaExt = '';
      const payloads = [];
      if (source.source.kind === 'media') {
        mediaBuffer = await mediaDownloader(source.source);
        mediaExt = filenameExtension(source.source.content);
        const caption = ['image', 'video', 'document'].includes(source.source.type) ? source.text : '';
        payloads.push(contentForMedia(source.source, mediaBuffer, caption));
        if (source.text && !caption) payloads.push({ text: source.text });
      } else if (source.source.kind === 'simple') {
        payloads.push(source.source.payload);
        if (source.text) payloads.push({ text: source.text });
      } else {
        const text = String(source.source.text || '').trim();
        if (!text) return reply('No encontré texto, multimedia ni contenido reenviable.');
        payloads.push({ text });
      }

      archived = channelStore.savePublication({
        channelJid: channel.jid,
        sender,
        chatJid: chat,
        text: source.text || (source.source.kind === 'text' ? source.source.text : ''),
        mediaType: source.source.type,
        mediaBuffer,
        mediaExt,
      });
      const reservation = hasPriority() ? { ok: true } : channelStore.reserveSender(sender, now());
      if (!reservation.ok) {
        channelStore.finishPublication(archived.id, { ok: false, error: 'El remitente ya alcanzó el límite de 24 horas.' });
        const hours = Math.ceil(reservation.remainingMs / (60 * 60 * 1000));
        return reply(`Ya publicaste durante las últimas 24 horas. Podrás volver a usar !cn en aproximadamente ${hours} hora(s).`);
      }
      const sentIds = [];
      for (const payload of payloads) {
        const result = await sock.sendMessage(channel.jid, payload);
        const id = result?.key?.id || result?.messageId;
        if (id) sentIds.push(String(id));
      }
      channelStore.finishPublication(archived.id, { ok: true, messageId: sentIds.join(',') });
      return reply(`Publicado en ${metadata?.name || metadata?.thread_metadata?.name || channel.name || channel.jid}. El contenido quedó archivado localmente; límite de una publicación por remitente cada 24 horas.`);
    } catch (error) {
      if (archived) {
        try { channelStore.finishPublication(archived.id, { ok: false, error: error?.message || error }); }
        catch {}
      }
      return reply(`No se pudo confirmar la publicación: ${String(error?.message || error).slice(0, 250)}. Por seguridad, el intento queda registrado y no se permitirá otro durante 24 horas por si WhatsApp alcanzó a recibirlo.`);
    } finally {
      inFlightSenders.delete(sender);
    }
  }

  async function handler(message, sock, reply, isGroup, body) {
    if (!isMainAccount()) {
      return reply('Los comandos de canales se administran solo desde la cuenta principal.');
    }
    const command = String(body || '').trim().split(/\s+/, 1)[0].toLowerCase();
    if (command === '!cn') return postToChannel(message, sock, reply, body, isGroup);
    if (!ownerInPrivate(message)) return reply('Este comando de administración de canales solo funciona en el chat privado del dueño.');
    if (command === '!registrarcanal') return registerChannel(sock, reply, body);
    if (command === '!cns') return listChannels(sock, reply);
    if (command === '!activarcanal') return activateChannel(sock, reply, body);
    if (command === '!desactivarcanal') {
      if (!/^!desactivarcanal\s*$/i.test(String(body || '').trim())) return reply('Uso: !desactivarcanal.');
      channelStore.deactivate();
      return reply('Canal desactivado. !cn no publicará hasta seleccionar otro con !activarcanal.');
    }
    return reply(ownerCommandsHelp());
  }

  return {
    command: '!cn',
    aliases: ['!cns', '!registrarcanal', '!activarcanal', '!desactivarcanal'],
    ownerOnly: false,
    handler,
  };
}

module.exports = {
  ...createChannelsPlugin(),
  createChannelsPlugin,
  parseChannelInput,
  channelRole,
  canPublish,
  payloadFromMessage,
  publicationSource,
  downloadMedia,
  COOLDOWN_MS,
  MAX_MEDIA_BYTES,
};
