'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const extraPlugin = require('../plugins/extra');
const { isGroupAdmin, shouldDeleteLinkedMessage, handler, updateGroupPicture } = require('../plugins/extra');
const ownerPlugin = require('../plugins/owner');
const { getSetting, setSetting } = require('../config/settings');
const { consumeSuppressedGroupAction } = require('../utils/groupActionSuppression');
const { multiAccountManager } = require('../utils/multiAccountManager');
const { botDataPurger } = require('../utils/botDataPurge');

async function withSafeBhPurges(run) {
  const originalClearAllAccounts = multiAccountManager.clearAllAccounts;
  const originalClearLocalData = botDataPurger.clearLocalData;
  const calls = { accounts: 0, local: 0 };
  multiAccountManager.clearAllAccounts = async () => {
    calls.accounts++;
    return { ok: true, accounts: 0 };
  };
  botDataPurger.clearLocalData = () => {
    calls.local++;
    return { ok: true, errors: [] };
  };
  try {
    return await run(calls);
  } finally {
    multiAccountManager.clearAllAccounts = originalClearAllAccounts;
    botDataPurger.clearLocalData = originalClearLocalData;
  }
}

function confirmationCode(text) {
  const match = String(text).match(/!confirmar ([A-F0-9]{6})/);
  assert.ok(match, `se esperaba un código de confirmación en: ${text}`);
  return match[1];
}

async function confirmGroupOperation(message, sock, replies) {
  const prompt = [...replies].reverse().find((text) => /!confirmar [A-F0-9]{6}/.test(String(text)));
  const code = confirmationCode(prompt);
  await handler(message, sock, async (value) => replies.push(value), true, `!confirmar ${code}`);
}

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

test('!eliminar espera confirmación y revalida administradores antes de borrar el mensaje citado', async () => {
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
  assert.equal(calls.length, 0, 'la acción no debe ejecutarse antes de confirmar');
  assert.match(replies[0], /Acción preparada/);
  await confirmGroupOperation(message, sock, replies);
  assert.deepEqual(calls[0][1].delete, { remoteJid: jid, id: 'quoted-message-1', participant: target, fromMe: false });
  assert.match(replies[1], /Mensaje eliminado/);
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

test('!eliminar cancela la confirmación si quien la inició perdió el rol de admin', async () => {
  const jid = 'audit-delete-demoted-group@g.us';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const calls = [];
  const replies = [];
  let currentParticipants = [{ id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants: currentParticipants }; },
    async sendMessage(...args) { calls.push(args); },
  };
  const message = {
    key: { remoteJid: jid, participant: actor },
    message: { extendedTextMessage: { contextInfo: {
      stanzaId: 'demoted-message', participant: '50222222222@s.whatsapp.net', quotedMessage: { conversation: 'texto' },
    } } },
  };
  await handler(message, sock, async (value) => replies.push(value), true, '!eliminar');
  currentParticipants = [{ id: actor, admin: null }, { id: bot, admin: 'admin' }];
  await confirmGroupOperation(message, sock, replies);
  assert.equal(calls.length, 0, 'no debe ejecutarse tras perder el rol administrativo');
  assert.match(replies.at(-1), /no se pudo completar la operación/i);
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

test('!agregar solo ejecuta el alta tras confirmar y comunica si WhatsApp rechaza la solicitud', async () => {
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
  assert.equal(actions.length, 0, 'no debe añadir antes de confirmar');
  assert.match(replies[0], /Acción preparada/);
  await confirmGroupOperation(message, sock, replies);
  assert.deepEqual(actions, [[jid, ['50212345678@s.whatsapp.net'], 'add']]);
  assert.match(replies[1], /Se solicitó añadir/);
  assert.equal(consumeSuppressedGroupAction(jid, '50212345678@s.whatsapp.net', 'add'), true);
  assert.equal(sent.length, 0, 'el comando no debe mandar bienvenida directa');

  const failedTargetMessage = { key: { remoteJid: jid, participant: actor } };
  result = [{ status: '403', jid: '50212345678@s.whatsapp.net' }];
  await handler(failedTargetMessage, sock, reply, true, '!agregar +50287654321');
  await confirmGroupOperation(failedTargetMessage, sock, replies);
  assert.equal(actions.length, 2);
  assert.match(replies.at(-1), /no se pudo completar la operación/i);
  assert.equal(consumeSuppressedGroupAction(jid, '50287654321@s.whatsapp.net', 'add'), false);
  assert.equal(sent.length, 0);

  await handler(message, sock, reply, true, '!agregar ABC');
  assert.match(replies.at(-1), /Uso: !agregar/);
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
    assert.match(replies[0], /Acción preparada/, `${label} debe pasar por confirmación`);
    await confirmGroupOperation(message, sock, replies);
    assert.deepEqual(actions, [[groupJid, [target], 'add']]);
    assert.match(replies.at(-1), /no se pudo completar la operación/i, `${label} no debe anunciar éxito`);
    assert.doesNotMatch(replies.at(-1), /Se solicitó añadir/);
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
    await confirmGroupOperation(message, sock, replies);
    assert.deepEqual(actions, [[jid, [target], 'add']]);
    assert.equal(sent.length, 0, 'el evento temprano no debe enviar la bienvenida automática');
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

test('!sacar prepara la expulsión y solo la ejecuta después de confirmar', async () => {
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
  assert.equal(actions.length, 0);
  assert.match(replies[0], /Acción preparada/);
  await confirmGroupOperation(message, sock, replies);
  assert.deepEqual(actions, [[jid, [target], 'remove']]);
  assert.equal(messages.length, 0);
  assert.match(replies[1], /Integrante retirado/);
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
    await confirmGroupOperation(message, sock, replies);
    assert.deepEqual(actions, [[jid, [target], 'remove']]);
    assert.equal(sent.length, 0, 'el evento temprano no debe enviar la despedida automática');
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
  await confirmGroupOperation(message, sock, replies);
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
      await confirmGroupOperation(message, sock, replies);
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
    };
    const message = { key: { remoteJid: jid, participant: actor } };
    await ownerPlugin.handler(message, sock, async (value) => replies.push(value), true, `${cmd} +50233333337`);
    await confirmGroupOperation(message, sock, replies);
    assert.match(replies.at(-1), cmd === '!promover' ? /Administrador añadido/ : /Administrador retirado/);
  }
});

test('!bh prepara sin borrar y purga datos al confirmar con !bh si', async () => {
  const ownerJid = '50211111111@s.whatsapp.net';
  const cleared = [];
  const left = [];
  const reactions = [];
  const replies = [];
  let preparedForPurge = false;
  const sock = {
    user: { id: '50299999999@s.whatsapp.net' },
    async prepareForDataPurge() { preparedForPurge = true; },
    async groupFetchAllParticipating() {
      return {
        '120000000000001@g.us': { id: '120000000000001@g.us', subject: 'Grupo A' },
        '120000000000002@g.us': { id: '120000000000002@g.us', subject: 'Grupo B' },
        'status@broadcast': { id: 'status@broadcast' },
      };
    },
    async chatModify(...args) { cleared.push(args); },
    async groupLeave(jid) { left.push(jid); },
    async sendMessage(jid, content) { reactions.push({ jid, content }); },
  };
  const reply = async (text) => replies.push(text);
  await ownerPlugin.handler({ key: { remoteJid: ownerJid, id: 'bh-prepare' } }, sock, reply, false, '!bh');
  assert.equal(cleared.length, 0, 'la primera orden no debe borrar nada');
  assert.match(replies[0], /2 grupos/);
  assert.match(replies[0], /!bh si/);
  assert.match(replies[0], /!bh no/);
  assert.match(replies[0], /no borra mensajes de los teléfonos de los demás integrantes/i);
  assert.match(replies[0], /número del dueño, ajustes y licencia locales/);
  assert.match(replies[0], /no ofrece un listado completo de chats privados/i);

  await withSafeBhPurges(async (purges) => {
    await ownerPlugin.handler({ key: { remoteJid: ownerJid, id: 'bh-confirm' } }, sock, reply, false, '!bh si');
    assert.deepEqual(cleared, [
      [{ clear: true, lastMessages: [] }, '120000000000001@g.us'],
      [{ clear: true, lastMessages: [] }, '120000000000002@g.us'],
    ]);
    assert.deepEqual(left, ['120000000000001@g.us', '120000000000002@g.us']);
    assert.equal(purges.accounts, 1);
    assert.equal(purges.local, 1);
    assert.match(replies.at(-1), /se intentó borrar los datos, credenciales, ajustes, licencia/);
  });
  assert.equal(preparedForPurge, true);
  assert.deepEqual(reactions.map((item) => item.content.react.text), ['😀']);
});

test('!bh no cancela la operación y !bh si después de cancelar no borra nada', async () => {
  const ownerJid = '50211111113@s.whatsapp.net';
  const cleared = [];
  const left = [];
  const replies = [];
  const sock = {
    async groupFetchAllParticipating() {
      return { '120000000000005@g.us': { id: '120000000000005@g.us' } };
    },
    async chatModify(...args) { cleared.push(args); },
    async groupLeave(jid) { left.push(jid); },
  };
  const reply = async (text) => replies.push(text);

  await ownerPlugin.handler({ key: { remoteJid: ownerJid, id: 'bh-prepare-cancel' } }, sock, reply, false, '!bh');
  await ownerPlugin.handler({ key: { remoteJid: ownerJid, id: 'bh-cancel' } }, sock, reply, false, '!bh no');
  assert.equal(cleared.length, 0);
  assert.match(replies[1], /Operación cancelada/);

  await ownerPlugin.handler({ key: { remoteJid: ownerJid, id: 'bh-confirm-after-cancel' } }, sock, reply, false, '!bh si');
  assert.equal(cleared.length, 0);
  assert.equal(left.length, 0);
  assert.match(replies[2], /No hay una confirmación vigente/);
});

test('!bh reacciona 😔 si falla al vaciar cualquier historial', async () => {
  const ownerJid = '50211111112@s.whatsapp.net';
  const reactions = [];
  const sock = {
    async groupFetchAllParticipating() {
      return {
        '120000000000003@g.us': { id: '120000000000003@g.us' },
        '120000000000004@g.us': { id: '120000000000004@g.us' },
      };
    },
    async chatModify(_mod, jid) {
      if (jid === '120000000000004@g.us') throw new Error('ack de WhatsApp rechazado');
    },
    async groupLeave() {},
    async sendMessage(jid, content) { reactions.push({ jid, content }); },
  };
  const reply = async () => {};
  await ownerPlugin.handler({ key: { remoteJid: ownerJid, id: 'bh-prepare-fail' } }, sock, reply, false, '!bh');
  await withSafeBhPurges(async (purges) => {
    await ownerPlugin.handler({ key: { remoteJid: ownerJid, id: 'bh-confirm-fail' } }, sock, reply, false, '!bh si');
    assert.equal(purges.accounts, 1);
    assert.equal(purges.local, 1);
  });
  assert.deepEqual(reactions.map((item) => item.content.react.text), ['😔']);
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
