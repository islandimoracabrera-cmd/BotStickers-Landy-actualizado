'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runWithPriority } = require('../utils/ffmpegQueue');
const { installSendLimiter } = require('../utils/sendLimiter');
const { createGroupQuizService } = require('../utils/groupQuiz');
const { createGroupRiddleService } = require('../utils/groupRiddle');

test('los envíos del dueño salen sin pausas ni tope de stickers por minuto', async () => {
  const sock = {
    async sendMessage() { return { key: { id: 'ok' } }; },
    async relayMessage() { return 'ok'; },
  };
  installSendLimiter(sock);
  const started = Date.now();
  await runWithPriority(async () => {
    for (let i = 0; i < 40; i++) await sock.sendMessage('dueno@s.whatsapp.net', { sticker: Buffer.alloc(1) });
  });
  assert.ok(Date.now() - started < 900);
});

test('el dueño no espera el enfriamiento de trivia ni de acertijo', () => {
  for (const create of [createGroupQuizService, createGroupRiddleService]) {
    const timers = [];
    const service = create({ setTimeout: (fn) => { timers.push(fn); return {}; }, clearTimeout: () => {} });
    const jid = 'dueno-juegos@g.us';
    assert.equal(service.start(jid, null).ok, true);
    timers[0]();
    assert.equal(service.start(jid, null).ok, false);
    assert.equal(runWithPriority(() => service.start(jid, null)).ok, true);
  }
});

test('!reglas: un administrador las guarda, cualquiera las lee y se pueden borrar', async () => {
  const { handler } = require('../plugins/extra');
  const jid = 'reglas-prueba@g.us';
  const admin = '50211111111@s.whatsapp.net';
  const member = '50222222222@s.whatsapp.net';
  const sock = { async groupMetadata() { return { participants: [{ id: admin, admin: 'admin' }, { id: member }] }; } };
  const run = async (who, body) => {
    let answer;
    await handler({ key: { remoteJid: jid, participant: who } }, sock, async (value) => { answer = value; }, true, body);
    return answer;
  };
  assert.match(await run(member, '!reglas No spam'), /Solo los administradores/);
  assert.equal(await run(admin, '!reglas No spam'), 'Reglas guardadas.');
  assert.equal(await run(member, '!reglas'), 'No spam');
  assert.equal(await run(admin, '!reglas borrar'), 'Reglas borradas.');
  assert.match(await run(member, '!reglas'), /No hay reglas/);
});

test('!stickers y !descargas se apagan y encienden', async () => {
  const { handler } = require('../plugins/owner');
  const { getSetting } = require('../config/settings');
  const run = (body) => handler({ key: { remoteJid: '50211111111@s.whatsapp.net' } }, {}, async () => {}, false, body);
  for (const [command, setting] of [['!stickers', 'stickersEnabled'], ['!descargas', 'downloadsEnabled']]) {
    await run(`${command} off`);
    assert.equal(getSetting(setting), false);
    await run(`${command} on`);
    assert.equal(getSetting(setting), true);
  }
});

test('!agregar envía invitación privada cuando la privacidad del contacto bloquea el alta directa', async () => {
  const { handler } = require('../plugins/extra');
  const { consumeSuppressedGroupAction } = require('../utils/groupActionSuppression');
  const jid = 'audit-add-privacy@g.us';
  const actor = '50211111111@s.whatsapp.net';
  const bot = '99999999999@s.whatsapp.net';
  const target = '50212345679@s.whatsapp.net';
  const invites = [];
  const replies = [];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { subject: 'Mi Grupo', participants: [{ id: actor, admin: 'admin' }, { id: bot, admin: 'admin' }] }; },
    async groupParticipantsUpdate() { return [{ status: '403', jid: target }]; },
    async groupInviteCode() { return 'ABCDEF123'; },
    async sendMessage(toJid, content) { invites.push([toJid, content]); },
  };
  const message = { key: { remoteJid: jid, participant: actor } };
  await handler(message, sock, async (value) => replies.push(value), true, '!agregar +50212345679');
  assert.equal(replies.length, 0, 'la confirmación se envía mencionando al número, no por reply');
  assert.equal(invites.length, 2, 'debe enviar la invitación privada y la confirmación en el grupo');
  assert.equal(invites[0][0], target);
  assert.match(invites[0][1].text, /Mi Grupo/);
  assert.match(invites[0][1].text, /https:\/\/chat\.whatsapp\.com\/ABCDEF123/);
  assert.equal(invites[1][0], jid);
  assert.match(invites[1][1].text, /enlace de invitación por privado/);
  assert.deepEqual(invites[1][1].mentions, [target]);
  assert.equal(consumeSuppressedGroupAction(jid, target, 'add'), false);
});
