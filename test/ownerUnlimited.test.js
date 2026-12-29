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
