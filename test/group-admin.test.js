'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isGroupAdmin, shouldDeleteLinkedMessage } = require('../plugins/extra');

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
