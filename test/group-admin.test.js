'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isGroupAdmin, shouldDeleteLinkedMessage, handler, updateGroupPicture } = require('../plugins/extra');

const metadata = { participants: [
  { id: '50211111111@s.whatsapp.net', admin: 'admin' },
  { id: '50222222222@s.whatsapp.net', admin: null },
  { id: '77777@lid', admin: 'superadmin', phoneNumber: '50233333333@s.whatsapp.net' },
] };

test('identifica administradores por JID con/sin device id y por PN alternativo', () => {
  assert.equal(isGroupAdmin(metadata, { key: { participant: '50211111111:9@s.whatsapp.net' } }), true);
  assert.equal(isGroupAdmin(metadata, { key: { participantPn: '50233333333@s.whatsapp.net' } }), true);
});

test('no considera administrador a un miembro común ni a un remitente ausente', () => {
  assert.equal(isGroupAdmin(metadata, { key: { participant: '50222222222@s.whatsapp.net' } }), false);
  assert.equal(isGroupAdmin(metadata, { key: {} }), false);
  assert.equal(isGroupAdmin({ participants: [] }, { key: { participant: '50211111111@s.whatsapp.net' } }), false);
});

test('!antilink solo borra mensajes de miembros si el bot es administrador', () => {
  const botAdmin = { ...metadata, participants: [
    ...metadata.participants,
    { id: '99999999999@s.whatsapp.net', admin: 'admin' },
  ] };
  const sock = { user: { id: '99999999999:2@s.whatsapp.net' } };
  assert.equal(shouldDeleteLinkedMessage(botAdmin, { key: { participant: '50222222222@s.whatsapp.net' } }, sock), true);
  assert.equal(shouldDeleteLinkedMessage(botAdmin, { key: { participant: '50211111111@s.whatsapp.net' } }, sock), false);
  assert.equal(shouldDeleteLinkedMessage(metadata, { key: { participant: '50222222222@s.whatsapp.net' } }, sock), false);
  assert.equal(shouldDeleteLinkedMessage(botAdmin, { key: { participant: '50222222222@s.whatsapp.net', fromMe: true } }, sock), false);
});

test('el handler !tagall rechaza a miembros comunes y permite a un admin', async () => {
  const { handler } = require('../plugins/extra');
  const jid = 'audit-tagall-group@g.us';
  const admin = '50211111111@s.whatsapp.net';
  const member = '50222222222@s.whatsapp.net';
  const sendCalls = [];
  const replies = [];
  const sock = {
    async groupMetadata() { return { participants: [
      { id: admin, admin: 'admin' }, { id: member, admin: null },
    ] }; },
    async sendMessage(...args) { sendCalls.push(args); },
  };
  const reply = async (text) => { replies.push(text); };
  await handler({ key: { remoteJid: jid, participant: member } }, sock, reply, true, '!tagall');
  assert.equal(sendCalls.length, 0);
  assert.match(replies.at(-1), /administradores/);

  await handler({ key: { remoteJid: jid, participant: admin } }, sock, reply, true, '!tagall aviso');
  assert.equal(sendCalls.length, 1);
  assert.equal(sendCalls[0][1].mentions.length, 2);
});

test('!eliminar envía la solicitud de borrado para el mensaje citado solo si el bot es admin', async () => {
  const jid = 'audit-delete-group@g.us';
  const target = '50222222222@s.whatsapp.net';
  const calls = [];
  const replies = [];
  const sock = {
    user: { id: '99999999999:2@s.whatsapp.net' },
    async groupMetadata() { return { participants: [{ id: '99999999999@s.whatsapp.net', admin: 'admin' }] }; },
    async sendMessage(...args) { calls.push(args); },
  };
  const message = {
    key: { remoteJid: jid, participant: '99999999999@s.whatsapp.net' },
    message: { extendedTextMessage: { text: '!eliminar', contextInfo: {
      stanzaId: 'quoted-message-1', participant: target, quotedMessage: { conversation: 'mensaje a borrar' },
    } } },
  };
  await handler(message, sock, async (value) => replies.push(value), true, '!eliminar');
  assert.deepEqual(calls[0][1].delete, { remoteJid: jid, id: 'quoted-message-1', participant: target, fromMe: false });
  assert.match(replies.at(-1), /borrar el mensaje para todos/);
});

test('!eliminar no intenta borrar si falta la respuesta citada o el bot no es admin', async () => {
  const jid = 'audit-delete-denied-group@g.us';
  const calls = [];
  const replies = [];
  const sock = {
    user: { id: '99999999999@s.whatsapp.net' },
    async groupMetadata() { return { participants: [{ id: '99999999999@s.whatsapp.net', admin: null }] }; },
    async sendMessage(...args) { calls.push(args); },
  };
  await handler({ key: { remoteJid: jid }, message: {} }, sock, async (value) => replies.push(value), true, '!eliminar');
  assert.equal(calls.length, 0);
  assert.match(replies.at(-1), /bot debe ser administrador/);
});

test('!agregar valida el teléfono, comprueba resultado de WhatsApp y envía bienvenida al éxito', async () => {
  const jid = 'audit-add-group@g.us';
  const bot = '99999999999@s.whatsapp.net';
  const replies = [];
  const sent = [];
  let result = [{ status: '200', jid: '50212345678@s.whatsapp.net' }];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants: [{ id: bot, admin: 'admin' }, { id: '50212345678@s.whatsapp.net' }] }; },
    async groupParticipantsUpdate() { return result; },
    async onWhatsApp() { return []; },
    async profilePictureUrl() { throw new Error('sin foto pública'); },
    async sendMessage(...args) { sent.push(args); },
  };
  const message = { key: { remoteJid: jid, participant: bot } };
  const reply = async (value) => { replies.push(value); };

  await handler(message, sock, reply, true, '!agregar +50212345678');
  assert.match(replies.at(-1), /Número agregado y bienvenida enviada/);
  assert.ok(sent.some((call) => String(call[1].text || '').includes('¡Bienvenido')));

  result = [{ status: '403', jid: '50212345678@s.whatsapp.net' }];
  const before = sent.length;
  await handler(message, sock, reply, true, '!agregar +50212345678');
  assert.match(replies.at(-1), /WhatsApp no agregó/);
  assert.equal(sent.length, before);

  await handler(message, sock, reply, true, '!agregar ABC');
  assert.match(replies.at(-1), /Uso: !agregar/);
});

test('!fotogp extrae la imagen adjunta o citada y aplica un límite de 5 MB', async () => {
  const sock = { async updateProfilePicture(jid, buffer) { this.result = { jid, buffer }; } };
  const ownImage = { key: { remoteJid: 'audit-photo@g.us' }, message: { imageMessage: { mimetype: 'image/png' } } };
  const download = async () => require('node:stream').Readable.from([Buffer.from('image-bytes')]);
  await updateGroupPicture(sock, 'audit-photo@g.us', ownImage, download);
  assert.equal(sock.result.buffer.toString(), 'image-bytes');

  const quotedImage = { key: { remoteJid: 'audit-photo@g.us' }, message: { extendedTextMessage: { contextInfo: {
    quotedMessage: { imageMessage: { mimetype: 'image/jpeg' } },
  } } } };
  await updateGroupPicture(sock, 'audit-photo@g.us', quotedImage, download);
  assert.equal(sock.result.buffer.toString(), 'image-bytes');
  await assert.rejects(
    updateGroupPicture(sock, 'audit-photo@g.us', ownImage, async () => require('node:stream').Readable.from([Buffer.alloc(5 * 1024 * 1024 + 1)])),
    /supera el máximo permitido de 5 MB/,
  );
});
