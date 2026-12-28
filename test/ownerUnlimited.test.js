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
