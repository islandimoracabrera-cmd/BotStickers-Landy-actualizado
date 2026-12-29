'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  REACTION_ONLY_COMMANDS,
  isReactionOnlyCommand,
  acknowledgeReactionOnlyCommand,
} = require('../utils/reactionOnlyCommands');
const {
  suppressGroupAction,
  clearSuppressedGroupAction,
  consumeSuppressedGroupAction,
} = require('../utils/groupActionSuppression');

test('los comandos configurados usan exclusivamente reacción', () => {
  assert.deepEqual([...REACTION_ONLY_COMMANDS].sort(), ['!abrirchat', '!agregar', '!cerrarchat', '!degradar', '!eliminar', '!fotogp', '!nombregp', '!promover', '!sacar']);
  for (const command of REACTION_ONLY_COMMANDS) assert.equal(isReactionOnlyCommand(command), true);
  assert.equal(isReactionOnlyCommand('!grupo'), false);
  assert.equal(isReactionOnlyCommand('!bh'), false, '!bh solo reacciona después de completar la operación');
});

test('la reacción de reconocimiento es 😀 y se envía una sola vez', async () => {
  const calls = [];
  const sock = { async sendMessage(...args) { calls.push(args); } };
  const message = { key: { remoteJid: 'reaction-test@g.us', id: 'command-1' } };
  assert.equal(await acknowledgeReactionOnlyCommand(sock, message, '!fotogp'), true);
  assert.deepEqual(calls, [[message.key.remoteJid, { react: { text: '😀', key: message.key } }]]);
  assert.equal(await acknowledgeReactionOnlyCommand(sock, message, '!grupo'), false);
  assert.equal(calls.length, 1);
});

test('los eventos de entrada/salida provocados por comandos se suprimen una sola vez', () => {
  const jid = 'suppression-test@g.us';
  const participant = '50211111111@s.whatsapp.net';
  assert.equal(suppressGroupAction(jid, participant, 'add'), true);
  assert.equal(consumeSuppressedGroupAction(jid, participant, 'add'), true);
  assert.equal(consumeSuppressedGroupAction(jid, participant, 'add'), false);
  assert.equal(suppressGroupAction(jid, participant, 'remove'), true);
  assert.equal(consumeSuppressedGroupAction(jid, participant, 'remove'), true);
  assert.equal(consumeSuppressedGroupAction(jid, participant, 'remove'), false);
});

test('una supresión de grupo se puede retirar si WhatsApp rechaza la acción', () => {
  const jid = 'suppression-clear-test@g.us';
  const participant = '50222222222@s.whatsapp.net';
  assert.equal(suppressGroupAction(jid, participant, 'remove'), true);
  assert.equal(clearSuppressedGroupAction(jid, participant, 'remove'), true);
  assert.equal(consumeSuppressedGroupAction(jid, participant, 'remove'), false);
  assert.equal(clearSuppressedGroupAction(jid, participant, 'remove'), false);
});
