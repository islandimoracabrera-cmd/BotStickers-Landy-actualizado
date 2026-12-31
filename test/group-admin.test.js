'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const extraPlugin = require('../plugins/extra');
const { isGroupAdmin, shouldDeleteLinkedMessage, handler, updateGroupPicture } = require('../plugins/extra');
const ownerPlugin = require('../plugins/owner');
const { getSetting, setSetting } = require('../config/settings');
const { consumeSuppressedGroupAction } = require('../utils/groupActionSuppression');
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

test('!eliminar borra al momento el mensaje citado, sin pedir confirmación', async () => {
  const jid = 'audit-delete-group@g.us';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const target = '50222222222@s.whatsapp.net';
  const calls = [];
  const replies = [];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants: [{ id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }] }; },
    async sendMessage(...args) { calls.push(args); },
  };
  const message = {
    key: { remoteJid: jid, participant: actor },
    message: { extendedTextMessage: { text: '!eliminar', contextInfo: {
      stanzaId: 'quoted-message-1', participant: target, quotedMessage: { conversation: 'mensaje a borrar' },
    } } },
  };
  await handler(message, sock, async (value) => replies.push(value), true, '!eliminar');
  assert.deepEqual(calls[0][1].delete, { remoteJid: jid, id: 'quoted-message-1', participant: target, fromMe: false });
  assert.deepEqual(replies, []);
});

test('!eliminar no prepara la operación si falta la cita o si falta un permiso administrativo', async () => {
  const jid = 'audit-delete-denied-group@g.us';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const calls = [];
  const replies = [];
  let participants = [{ id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants }; },
    async sendMessage(...args) { calls.push(args); },
  };
  const message = { key: { remoteJid: jid, participant: actor }, message: {} };
  await handler(message, sock, async (value) => replies.push(value), true, '!eliminar');
  assert.equal(calls.length, 0);
  assert.match(replies[0], /Responde al mensaje/);

  message.message = { extendedTextMessage: { contextInfo: {
    stanzaId: 'denied-message', participant: '50222222222@s.whatsapp.net', quotedMessage: { conversation: 'texto' },
  } } };
  participants = [{ id: actor, admin: 'admin' }, { id: bot, admin: null }];
  await handler(message, sock, async (value) => replies.push(value), true, '!eliminar');
  assert.equal(calls.length, 0);
  assert.match(replies.at(-1), /bot debe ser administrador/);

  participants = [{ id: actor, admin: null }, { id: bot, admin: 'admin' }];
  await handler(message, sock, async (value) => replies.push(value), true, '!eliminar');
  assert.equal(calls.length, 0);
  assert.match(replies.at(-1), /Solo un administrador/);
});

test('!ajustesgrupo resume los permisos actuales y solo funciona dentro de un grupo', async () => {
  const replies = [];
  let lookups = 0;
  const sock = {
    async groupMetadata(jid) {
      lookups += 1;
      assert.equal(jid, 'audit-settings-group@g.us');
      return { subject: 'Grupo de prueba', announce: true, restrict: false, memberAddMode: true, joinApprovalMode: false };
    },
  };
  const reply = async (text) => replies.push(text);
  await handler({ key: { remoteJid: 'audit-settings-group@g.us' } }, sock, reply, true, '!ajustesgrupo');
  assert.match(replies[0], /Solo administradores/);
  assert.match(replies[0], /Todos los miembros/);
  assert.match(replies[0], /Aprobación de solicitudes.*Desactivada/);
  await handler({ key: { remoteJid: 'audit-settings-private@s.whatsapp.net' } }, sock, reply, false, '!ajustesgrupo');
  assert.match(replies.at(-1), /solo funciona dentro de un grupo/);
  assert.equal(lookups, 1);
});

test('!cmgrup muestra la lista de comandos de administrador del grupo', async () => {
  const replies = [];
  const sock = {
    async groupMetadata() {
      return { subject: 'Grupo de prueba', participants: [] };
    },
  };
  const reply = async (text) => replies.push(text);
  await handler({ key: { remoteJid: 'audit-cmgrup@g.us' } }, sock, reply, true, '!cmgrup');
  assert.match(replies[0], /COMANDOS DE ADMINISTRADOR/);
  assert.match(replies[0], /!sacar/);
  assert.match(replies[0], /!agregar/);
  assert.match(replies[0], /!eliminar/);
  assert.match(replies[0], /!fotogp/);
  assert.match(replies[0], /!tagall/);
  assert.match(replies[0], /!reglas/);
});

test('!agregar ejecuta el alta al momento y comunica si WhatsApp rechaza la solicitud', async () => {
  const jid = 'audit-add-group@g.us';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const replies = [];
  const sent = [];
  const actions = [];
  let result = [{ status: '200', jid: '50212345678@s.whatsapp.net' }];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants: [{ id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }] }; },
    async groupParticipantsUpdate(...args) { actions.push(args); return result; },
    async onWhatsApp() { return []; },
    async profilePictureUrl() { throw new Error('sin foto pública'); },
    async sendMessage(...args) { sent.push(args); },
  };
  const message = { key: { remoteJid: jid, participant: actor } };
  const reply = async (value) => { replies.push(value); };

  await handler(message, sock, reply, true, '!agregar +50212345678');
  assert.deepEqual(actions, [[jid, ['50212345678@s.whatsapp.net'], 'add']]);
  assert.equal(replies.length, 0, 'la confirmación se envía mencionando al número, no por reply');
  assert.equal(sent.length, 1, 'debe confirmar el alta mencionando al número agregado');
  assert.match(sent[0][1].text, /Se añadió/);
  assert.deepEqual(sent[0][1].mentions, ['50212345678@s.whatsapp.net']);
  assert.equal(consumeSuppressedGroupAction(jid, '50212345678@s.whatsapp.net', 'add'), true);

  const failedTargetMessage = { key: { remoteJid: jid, participant: actor } };
  result = [{ status: '403', jid: '50212345678@s.whatsapp.net' }];
  await handler(failedTargetMessage, sock, reply, true, '!agregar +50287654321');
  assert.equal(actions.length, 2);
  assert.match(replies.at(-1), /no se pudo completar la operación/i);
  assert.equal(consumeSuppressedGroupAction(jid, '50287654321@s.whatsapp.net', 'add'), false);
  assert.equal(sent.length, 1, 'la solicitud rechazada no debe mandar ningún mensaje nuevo');

  await handler(message, sock, reply, true, '!agregar ABC');
  assert.match(replies.at(-1), /Uso: !agregar/);
});

test('!agregar admite hasta 10 números separados por coma, con resultados mixtos', async () => {
  const jid = 'audit-add-batch@g.us';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const ok1 = '50211100001@s.whatsapp.net';
  const ok2 = '50211100002@s.whatsapp.net';
  const blocked = '50211100003@s.whatsapp.net';
  const already = '50211100004@s.whatsapp.net';
  const replies = [];
  const sent = [];
  const actions = [];
  const sock = {
    user: { id: bot },
    async groupMetadata() {
      return { participants: [{ id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }, { id: already, admin: null }] };
    },
    async groupParticipantsUpdate(...args) {
      actions.push(args);
      return [
        { status: '200', jid: ok1 },
        { status: '200', jid: ok2 },
        { status: '403', jid: blocked },
      ];
    },
    async groupInviteCode() { return 'CODE123'; },
    async sendMessage(...args) { sent.push(args); },
  };
  const message = { key: { remoteJid: jid, participant: actor } };
  const reply = async (value) => { replies.push(value); };

  await handler(message, sock, reply, true, '!agregar +50211100001, +50211100002, +50211100003, +50211100004');
  assert.deepEqual(actions, [[jid, [ok1, ok2, blocked], 'add']]);
  assert.equal(replies.length, 0);
  assert.equal(sent.length, 2, 'una invitación privada al bloqueado y la confirmación en el grupo');
  assert.equal(sent[0][0], blocked);
  assert.equal(sent[1][0], jid);
  const summary = sent[1][1];
  assert.match(summary.text, new RegExp(`Añadidos al grupo:.*@${ok1.split('@')[0]}.*@${ok2.split('@')[0]}`));
  assert.match(summary.text, new RegExp(`invitación por privado:.*@${blocked.split('@')[0]}`));
  assert.deepEqual(new Set(summary.mentions), new Set([ok1, ok2, blocked]));

  const tooMany = Array.from({ length: 11 }, (_, i) => `+5021110${String(i).padStart(4, '0')}`).join(', ');
  await handler(message, sock, reply, true, `!agregar ${tooMany}`);
  assert.match(replies.at(-1), /hasta 10 números/);
});

test('!agregar rechaza resultados no correlacionados o malformados de WhatsApp', async () => {
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const cases = [
    ['not-array', () => ({ status: '200', jid: '50212345670@s.whatsapp.net' })],
    ['empty', () => []],
    ['sparse', () => Array(1)],
    ['non-200', (target) => [{ status: '403', jid: target }]],
    ['mixed', (target) => [{ status: '200', jid: target }, { status: '403', jid: target }]],
    ['wrong-jid', () => [{ status: '200', jid: '50287654321@s.whatsapp.net' }]],
    ['wrong-jid-first', (target) => [
      { status: '200', jid: '50287654321@s.whatsapp.net' },
      { status: '200', jid: target },
    ]],
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const [label, makeResult] = cases[index];
    const groupJid = `audit-add-malformed-${label}@g.us`;
    const targetNumber = String(50212345670 + index);
    const target = `${targetNumber}@s.whatsapp.net`;
    const replies = [];
    const actions = [];
    const sock = {
      user: { id: bot },
      async groupMetadata() { return { participants: [{ id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }] }; },
      async groupParticipantsUpdate(...args) { actions.push(args); return makeResult(target); },
    };
    const message = { key: { remoteJid: groupJid, participant: actor } };
    await handler(message, sock, async (value) => replies.push(value), true, `!agregar +${targetNumber}`);
    assert.deepEqual(actions, [[groupJid, [target], 'add']]);
    assert.match(replies.at(-1), /no se pudo completar la operación/i, `${label} no debe anunciar éxito`);
    assert.doesNotMatch(replies.at(-1), /Se añadió/);
    assert.equal(consumeSuppressedGroupAction(groupJid, target, 'add'), false, `${label} no debe dejar supresión pendiente`);
  }
});

test('!agregar registra la supresión antes de que llegue el evento de alta de WhatsApp', async () => {
  const jid = 'audit-add-event-race@g.us';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const target = '50212349876@s.whatsapp.net';
  const previousGroups = getSetting('groups');
  const previousWelcome = getSetting('newWelcomeGroups') || {};
  const sent = [];
  const replies = [];
  const actions = [];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants: [{ id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }] }; },
    async groupParticipantsUpdate(...args) {
      actions.push(args);
      await extraPlugin.onGroupParticipantsUpdate({ id: jid, action: 'add', participants: [target] }, sock);
      return [{ status: '200', jid: target }];
    },
    async onWhatsApp() { return []; },
    async profilePictureUrl() { throw new Error('sin foto pública'); },
    async sendMessage(...args) { sent.push(args); },
  };
  const message = { key: { remoteJid: jid, participant: actor } };
  try {
    setSetting('groups', true);
    setSetting('newWelcomeGroups', { ...previousWelcome, [jid]: true });
    await handler(message, sock, async (value) => replies.push(value), true, '!agregar +50212349876');
    assert.deepEqual(actions, [[jid, [target], 'add']]);
    assert.equal(sent.length, 1, 'debe enviar únicamente la confirmación de !agregar, no la bienvenida automática');
    assert.doesNotMatch(sent[0][1].text, /Bienvenido/);
    assert.equal(consumeSuppressedGroupAction(jid, target, 'add'), false, 'el evento consume la supresión provisional');
  } finally {
    setSetting('groups', previousGroups);
    setSetting('newWelcomeGroups', previousWelcome);
  }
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

test('!sacar expulsa al momento, sin confirmación', async () => {
  const jid = 'audit-remove-group@g.us';
  const target = '50233333333@s.whatsapp.net';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const actions = [];
  const messages = [];
  const replies = [];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants: [
      { id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }, { id: target, admin: null },
    ] }; },
    async groupParticipantsUpdate(...args) { actions.push(args); return [{ status: '200', jid: target }]; },
    async sendMessage(...args) { messages.push(args); },
  };
  const message = { key: { remoteJid: jid, participant: actor } };
  await ownerPlugin.handler(message, sock, async (value) => replies.push(value), true, '!sacar +50233333333');
  assert.deepEqual(actions, [[jid, [target], 'remove']]);
  assert.equal(replies.length, 0);
  assert.match(messages[0][1].text, /Integrante retirado/);
  assert.deepEqual(messages[0][1].mentions, [target]);
});

test('!sacar admite varias menciones a la vez (hasta 10), sin obligar a mencionar a más de uno', async () => {
  const jid = 'audit-remove-batch@g.us';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const ok1 = '50233300001@s.whatsapp.net';
  const ok2 = '50233300002@s.whatsapp.net';
  const rejected = '50233300003@s.whatsapp.net';
  const actions = [];
  const messages = [];
  const replies = [];
  const sock = {
    user: { id: bot },
    async groupMetadata() {
      return { participants: [
        { id: actor, admin: 'admin' }, { id: bot, admin: 'admin' },
        { id: ok1, admin: null }, { id: ok2, admin: null }, { id: rejected, admin: null },
      ] };
    },
    async groupParticipantsUpdate(...args) {
      actions.push(args);
      return [
        { status: '200', jid: ok1 },
        { status: '200', jid: ok2 },
        { status: '403', jid: rejected },
      ];
    },
    async sendMessage(...args) { messages.push(args); },
  };
  const message = {
    key: { remoteJid: jid, participant: actor },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: [ok1, ok2, rejected] } } },
  };
  await ownerPlugin.handler(message, sock, async (value) => replies.push(value), true, '!sacar');
  assert.deepEqual(actions, [[jid, [ok1, ok2, rejected], 'remove']]);
  assert.equal(replies.length, 0);
  assert.match(messages[0][1].text, /Integrantes retirados del grupo:.*@50233300001.*@50233300002/);
  assert.match(messages[0][1].text, /WhatsApp rechazó retirar a:.*@50233300003/);
  assert.deepEqual(new Set(messages[0][1].mentions), new Set([ok1, ok2, rejected]));

  const tooMany = Array.from({ length: 11 }, (_, i) => `5023330${String(i).padStart(4, '0')}@s.whatsapp.net`);
  const bigMessage = {
    key: { remoteJid: jid, participant: actor },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: tooMany } } },
  };
  await ownerPlugin.handler(bigMessage, sock, async (value) => replies.push(value), true, '!sacar');
  assert.match(replies.at(-1), /hasta 10 integrantes/);
});

test('!sacar registra la supresión antes de que llegue el evento de salida de WhatsApp', async () => {
  const jid = 'audit-remove-event-race@g.us';
  const target = '50233333335@s.whatsapp.net';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const previousGroups = getSetting('groups');
  const previousAllowed = getSetting('allowedGroups');
  const sent = [];
  const replies = [];
  const actions = [];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants: [
      { id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }, { id: target, admin: null },
    ] }; },
    async groupParticipantsUpdate(...args) {
      actions.push(args);
      await extraPlugin.onGroupParticipantsUpdate({ id: jid, action: 'remove', participants: [target] }, sock);
      return [{ status: '200', jid: target }];
    },
    async sendMessage(...args) { sent.push(args); },
  };
  const message = { key: { remoteJid: jid, participant: actor } };
  try {
    setSetting('groups', true);
    setSetting('allowedGroups', [...new Set([...(previousAllowed || []), jid])]);
    await extraPlugin.handler(message, sock, async () => undefined, true, '!despedida on');
    await ownerPlugin.handler(message, sock, async (value) => replies.push(value), true, '!sacar +50233333335');
    assert.deepEqual(actions, [[jid, [target], 'remove']]);
    assert.equal(sent.length, 1, 'solo el resultado, sin despedida automática');
    assert.match(sent[0][1].text, /Integrante retirado/);
    assert.equal(consumeSuppressedGroupAction(jid, target, 'remove'), false, 'el evento consume la supresión provisional');
  } finally {
    await extraPlugin.handler(message, sock, async () => undefined, true, '!despedida off');
    setSetting('groups', previousGroups);
    setSetting('allowedGroups', previousAllowed);
  }
});

test('!sacar limpia la supresión si WhatsApp lanza un error al retirar al integrante', async () => {
  const jid = 'audit-remove-failed-group@g.us';
  const target = '50233333334@s.whatsapp.net';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const replies = [];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants: [
      { id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }, { id: target, admin: null },
    ] }; },
    async groupParticipantsUpdate() { throw new Error('fallo de red'); },
  };
  const message = { key: { remoteJid: jid, participant: actor } };
  await ownerPlugin.handler(message, sock, async (value) => replies.push(value), true, '!sacar +50233333334');
  assert.match(replies.at(-1), /no se pudo completar la operación/i);
  assert.equal(consumeSuppressedGroupAction(jid, target, 'remove'), false, 'un error no debe dejar una supresión pendiente');
});

test('!sacar, !promover y !degradar rechazan resultados de WhatsApp malformados', async () => {
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const target = '50233333336@s.whatsapp.net';
  const malformedResponses = [
    ['not-array', () => ({ status: '200' })],
    ['empty', () => []],
    ['sparse', () => Array(1)],
    ['sparse-middle', () => [{ status: '200' }, , { status: '200' }]],
    ['non-200', () => [{ status: '403' }]],
    ['mixed', () => [{ status: '200' }, { status: '403' }]],
    ['missing-jid', () => [{ status: '200' }]],
    ['wrong-jid', () => [{ status: '200', jid: '50287654321@s.whatsapp.net' }]],
  ];
  for (const cmd of ['!sacar', '!promover', '!degradar']) {
    for (const [label, makeResults] of malformedResponses) {
      const jid = `audit-malformed-${cmd.slice(1)}-${label}@g.us`;
      const replies = [];
      const actions = [];
      const targetAdmin = cmd === '!degradar';
      const sock = {
        user: { id: bot },
        async groupMetadata() { return { participants: [
          { id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }, { id: target, admin: targetAdmin ? 'admin' : null },
        ] }; },
        async groupParticipantsUpdate(...args) { actions.push(args); return makeResults(); },
      };
      const message = { key: { remoteJid: jid, participant: actor } };
      await ownerPlugin.handler(message, sock, async (value) => replies.push(value), true, `${cmd} +50233333336`);
      assert.equal(actions.length, 1, `${cmd} debe invocar una sola vez groupParticipantsUpdate`);
      if (cmd === '!promover' || cmd === '!degradar') {
        assert.equal(actions[0][2], cmd === '!promover' ? 'promote' : 'demote');
      }
      assert.match(replies.at(-1), /no se pudo completar la operación/i, `${cmd} debe rechazar ${label}`);
      assert.doesNotMatch(replies.at(-1), /(?:Integrante retirado|Administrador (?:añadido|retirado)):/);
      if (cmd === '!sacar') {
        assert.equal(consumeSuppressedGroupAction(jid, target, 'remove'), false, 'el fallo no debe dejar una supresión pendiente');
      }
    }
  }
});

test('!promover y !degradar anuncian éxito al recibir estados 200 completos', async () => {
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const target = '50233333337@s.whatsapp.net';
  for (const cmd of ['!promover', '!degradar']) {
    const jid = `audit-role-success-${cmd.slice(1)}@g.us`;
    const replies = [];
    const targetAdmin = cmd === '!degradar';
    const sock = {
      user: { id: bot },
      async groupMetadata() { return { participants: [
        { id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }, { id: target, admin: targetAdmin ? 'admin' : null },
      ] }; },
      async groupParticipantsUpdate() { return [{ status: '200', jid: target }]; },
      async sendMessage(_jid, content) { replies.push(content); },
    };
    const message = { key: { remoteJid: jid, participant: actor } };
    await ownerPlugin.handler(message, sock, async (value) => replies.push(value), true, `${cmd} +50233333337`);
    assert.equal(replies.length, 1, 'un solo mensaje, sin pedir confirmación');
    assert.match(replies[0].text, cmd === '!promover' ? /@50233333337 ahora es administrador/ : /@50233333337 ya no es administrador/);
    assert.deepEqual(replies[0].mentions, [target]);
  }
});

test('!bh pregunta por grupos y cuentas, y no cierra ni borra el bot principal', async () => {
  const ownerJid = '50211111111@s.whatsapp.net';
  const cleared = [];
  const left = [];
  const replies = [];
  let preparedForPurge = false;
  const sock = {
    user: { id: '50299999999@s.whatsapp.net' },
    async prepareForDataPurge() { preparedForPurge = true; },
    async groupFetchAllParticipating() {
      return {
        '120000000000001@g.us': { id: '120000000000001@g.us', subject: 'Grupo A' },
        '120000000000002@g.us': { id: '120000000000002@g.us', subject: 'Grupo B' },
      };
    },
    async chatModify(...args) { cleared.push(args); },
    async groupLeave(jid) { left.push(jid); },
    async sendMessage() {},
  };
  const reply = async (text) => replies.push(text);
  const message = (id) => ({ key: { remoteJid: ownerJid, id } });
  await ownerPlugin.handler(message('bh-prepare'), sock, reply, false, '!bh');
  assert.match(replies.at(-1), /!bh grupos si/);
  assert.match(replies.at(-1), /!bh cuentas todas/);
  assert.equal(cleared.length, 0);
  await ownerPlugin.handler(message('bh-groups'), sock, reply, false, '!bh grupos si');
  await ownerPlugin.handler(message('bh-accounts'), sock, reply, false, '!bh cuentas no');
  await ownerPlugin.handler(message('bh-execute'), sock, reply, false, '!bh ejecutar');
  assert.equal(cleared.length, 2);
  assert.deepEqual(left, ['120000000000001@g.us', '120000000000002@g.us']);
  assert.equal(preparedForPurge, false);
  assert.match(replies.at(-1), /bot principal seguirá conectado y funcionando/);
});

test('!bh permite conservar grupos y cancela si no se confirman ambas opciones', async () => {
  const ownerJid = '50211111113@s.whatsapp.net';
  const cleared = [];
  const left = [];
  const replies = [];
  const sock = {
    async groupFetchAllParticipating() { return { '120000000000005@g.us': { id: '120000000000005@g.us' } }; },
    async chatModify(...args) { cleared.push(args); },
    async groupLeave(jid) { left.push(jid); },
  };
  const message = (id) => ({ key: { remoteJid: ownerJid, id } });
  const reply = async (text) => replies.push(text);
  await ownerPlugin.handler(message('bh-start'), sock, reply, false, '!bh');
  await ownerPlugin.handler(message('bh-no-groups'), sock, reply, false, '!bh grupos no');
  await ownerPlugin.handler(message('bh-incomplete'), sock, reply, false, '!bh ejecutar');
  assert.match(replies.at(-1), /Falta elegir ambas opciones/);
  await ownerPlugin.handler(message('bh-no-accounts'), sock, reply, false, '!bh cuentas no');
  await ownerPlugin.handler(message('bh-run'), sock, reply, false, '!bh ejecutar');
  assert.equal(cleared.length, 0);
  assert.equal(left.length, 0);
  assert.match(replies.at(-1), /no se modificaron/);
  await ownerPlugin.handler(message('bh-restart'), sock, reply, false, '!bh');
  await ownerPlugin.handler(message('bh-cancel'), sock, reply, false, '!bh no');
  assert.match(replies.at(-1), /Operación cancelada/);
});

test('!bh bloquea la preparación desde un grupo', async () => {
  let groupLookups = 0;
  const replies = [];
  const sock = { async groupFetchAllParticipating() { groupLookups++; return {}; } };
  await ownerPlugin.handler({ key: { remoteJid: 'audit-bh-group@g.us', participant: '50211111111@s.whatsapp.net' } }, sock,
    async (text) => replies.push(text), true, '!bh');
  assert.equal(groupLookups, 0);
  assert.match(replies[0], /chat privado/);
});
