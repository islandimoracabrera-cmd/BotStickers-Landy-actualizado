'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGroupQuizService } = require('../utils/groupQuiz');

function createClock() {
  let now = 1000;
  const timers = [];
  return {
    now: () => now,
    setTimeout(callback, delay) {
      const timer = { callback, delay, cleared: false, unref() {} };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
    fire(index) {
      const timer = timers[index];
      if (timer && !timer.cleared) {
        timer.cleared = true;
        timer.callback();
      }
    },
    advance(ms) {
      now += ms;
      for (const timer of timers) {
        if (!timer.cleared && timer.delay <= ms) {
          timer.cleared = true;
          timer.callback();
        }
      }
    },
  };
}

const question = {
  question: '¿Cuál es el planeta más grande?',
  options: ['Marte', 'Júpiter', 'Venus', 'Mercurio'],
  answer: 1,
};

test('trivia solo inicia en grupos, impide rondas duplicadas y registra una opción por persona', () => {
  const clock = createClock();
  const service = createGroupQuizService({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random: () => 0,
    questions: [question],
  });
  const group = 'quiz-test@g.us';

  assert.equal(service.start('persona@s.whatsapp.net').ok, false);
  const started = service.start(group);
  assert.equal(started.ok, true);
  assert.match(started.message, /!quiz A, !quiz B, !quiz C o !quiz D/);
  assert.equal(service.start(group).ok, false);
  assert.equal(service.answer(group, 'persona-1@s.whatsapp.net', 'Z').ok, false);
  assert.equal(service.answer(group, 'persona-1@s.whatsapp.net', 'B').ok, true);
  assert.equal(service.answer(group, 'persona-1@s.whatsapp.net', 'A').ok, false);
  service.dispose();
});

test('al cerrar la ronda publica solo el total agregado y mantiene cooldown por grupo', () => {
  const clock = createClock();
  const results = [];
  const service = createGroupQuizService({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random: () => 0,
    questions: [question],
    roundMs: 90,
    cooldownMs: 300,
    onFinish: (groupJid, result, context) => results.push({ groupJid, result, context }),
  });
  const first = 'first-group@g.us';
  const second = 'second-group@g.us';
  const sock = { id: 'socket-context' };

  assert.equal(service.start(first, sock).ok, true);
  assert.equal(service.answer(first, 'alice@s.whatsapp.net', 'B').ok, true);
  assert.equal(service.answer(first, 'bob@s.whatsapp.net', 'A').ok, true);
  assert.equal(service.start(second).ok, true, 'otro grupo debe poder jugar durante el cooldown del primero');
  clock.fire(0);

  assert.equal(results.length, 1);
  assert.equal(results[0].groupJid, first);
  assert.deepEqual(results[0].result, {
    totalVotes: 2,
    correctVotes: 1,
    answer: 'B',
    answerText: 'Júpiter',
    winnerJid: 'alice@s.whatsapp.net',
    rewardCoins: 5,
  });
  assert.deepEqual(Object.keys(results[0].result).sort(), ['answer', 'answerText', 'correctVotes', 'rewardCoins', 'totalVotes', 'winnerJid']);
  assert.equal(results[0].context, sock);
  assert.equal(service.start(first).ok, false, 'el grupo que cerró debe respetar su cooldown');
  assert.equal(service.hasActive(second), true, 'el vencimiento de un grupo no debe cerrar la ronda de otro');
  service.dispose();
});

test('rechaza votos después del plazo y cancela los temporizadores al disponer el servicio', () => {
  const clock = createClock();
  const results = [];
  const service = createGroupQuizService({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    questions: [question],
    roundMs: 90,
    onFinish: (...args) => results.push(args),
  });
  const group = 'expiry-test@g.us';
  service.start(group);
  clock.advance(90);
  assert.equal(service.answer(group, 'late-voter@s.whatsapp.net', 'B').ok, false);
  assert.equal(results.length, 1);
  assert.equal(service.hasActive(group), false);

  service.start('dispose-test@g.us');
  service.dispose();
  assert.equal(service.hasActive('dispose-test@g.us'), false);
});
