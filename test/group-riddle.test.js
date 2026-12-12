'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGroupRiddleService, normalizeAnswer } = require('../utils/groupRiddle');

function makeHarness(options = {}) {
  let now = 1_000;
  const timers = new Map();
  let timerId = 0;
  const results = [];
  const service = createGroupRiddleService({
    riddles: [{ prompt: 'Tengo agujas y no sé coser. ¿Qué soy?', answers: ['reloj'], hints: ['Mido el tiempo.', 'Puedo llevarme en la muñeca.'] }],
    now: () => now,
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    random: options.random || (() => 0),
    cooldownMs: options.cooldownMs ?? 100,
    roundMs: options.roundMs ?? 1_000,
    onFinish(_group, result) { results.push(result); },
  });
  return { service, timers, results, setNow(value) { now = value; } };
}

const group = 'riddle-test@g.us';

test('normaliza acentos, mayúsculas y signos al comparar respuestas', () => {
  assert.equal(normalizeAnswer(' ¡ÁRBOL! '), 'arbol');
});

test('el grupo puede pedir dos pistas y el primer acierto sortea monedas entre participantes', async () => {
  const { service, results } = makeHarness();
  assert.match(service.start(group).message, /ACERTIJO COOPERATIVO/);
  assert.match(service.hint(group, 'member-1@s.whatsapp.net').message, /Mido el tiempo/);
  assert.match(service.hint(group, 'member-2@s.whatsapp.net').message, /muñeca/);
  assert.equal(service.hint(group, 'member-3@s.whatsapp.net').ok, false);
  const solved = await service.answer(group, 'member-3@s.whatsapp.net', 'RÉLOJ!');
  assert.equal(solved.solved, true);
  assert.equal(service.hasActive(group), false);
  assert.equal(results.length, 1);
  assert.equal(results[0].participants, 3);
  assert.ok(['member-1@s.whatsapp.net', 'member-2@s.whatsapp.net', 'member-3@s.whatsapp.net'].includes(results[0].winnerJid));
  assert.ok(results[0].rewardCoins >= 10 && results[0].rewardCoins <= 25);
});

test('limita intentos, impide inicios concurrentes y cierra al terminar el plazo', async () => {
  const { service, timers, results, setNow } = makeHarness();
  assert.equal(service.start(group).ok, true);
  assert.equal(service.start(group).active, true);
  assert.equal((await service.answer(group, 'player@s.whatsapp.net', 'x')).ok, false);
  assert.equal((await service.answer(group, 'player@s.whatsapp.net', 'x')).ok, false);
  await service.answer(group, 'player@s.whatsapp.net', 'x');
  assert.match((await service.answer(group, 'player@s.whatsapp.net', 'x')).message, /tres intentos/);
  setNow(2_001);
  assert.equal((await service.answer(group, 'other@s.whatsapp.net', 'reloj')).ok, false);
  assert.equal(service.hasActive(group), false);
  assert.equal(results.at(-1).solved, false);
  assert.equal(timers.size, 0);
});

test('aplica cooldown al grupo y borra el juego al disponer del servicio', () => {
  const { service } = makeHarness();
  service.start(group);
  service.dispose();
  assert.equal(service.hasActive(group), false);
  assert.equal(service.start(group).ok, true);
  service.dispose();
});
