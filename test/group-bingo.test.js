'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGroupBingoService, isValidTicket, drawNumbers } = require('../utils/groupBingo');

function makeHarness(options = {}) {
  let now = 10_000;
  const timers = new Map();
  let timerId = 0;
  const results = [];
  const service = createGroupBingoService({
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

const group = 'bingo-test@g.us';

test('valida cinco números únicos dentro del rango del cartón', () => {
  assert.equal(isValidTicket([1, 2, 3, 4, 75]), true);
  assert.equal(isValidTicket([1, 2, 3, 4, 76]), false);
  assert.equal(isValidTicket([1, 2, 2, 4, 5]), false);
  assert.equal(isValidTicket([1, 2, 3, 4]), false);
});

test('el sorteo toma números sin reemplazo', () => {
  const numbers = drawNumbers(() => 0);
  assert.equal(numbers.length, 5);
  assert.equal(new Set(numbers).size, 5);
});

test('registra un cartón por persona y paga un premio aleatorio al mejor acierto', () => {
  const { service, results, timers } = makeHarness();
  assert.match(service.start(group).message, /BINGO DE GRUPO/);
  const ticket = [1, 2, 3, 4, 5];
  assert.equal(service.join(group, 'p1@s.whatsapp.net', ticket).ok, true);
  assert.equal(service.join(group, 'p1@s.whatsapp.net', [6, 7, 8, 9, 10]).ok, false);
  assert.equal(service.join(group, 'p2@s.whatsapp.net', [1, 2, 3, 4, 5]).ok, true);
  const result = service.close(group);
  assert.deepEqual(result.drawn, [1, 2, 3, 4, 5]);
  assert.ok(['p1@s.whatsapp.net', 'p2@s.whatsapp.net'].includes(result.winnerJid));
  assert.equal(result.bestHits, 5);
  assert.ok(result.rewardCoins >= 30 && result.rewardCoins <= 45);
  assert.equal(results.length, 1);
  assert.equal(timers.size, 0);
});

test('no paga premio con menos de tres aciertos y aplica cooldown', () => {
  const { service, results } = makeHarness({ random: () => 0.99 });
  service.start(group);
  service.join(group, 'p1@s.whatsapp.net', [1, 2, 3, 4, 5]);
  const result = service.close(group);
  assert.equal(result.winnerJid, '');
  assert.equal(result.rewardCoins, 0);
  assert.equal(results.length, 1);
  assert.equal(service.start(group).ok, false);
  service.dispose();
});

test('expira por tiempo y elimina los cartones de la memoria al cerrar', () => {
  const { service, timers, setNow, results } = makeHarness();
  service.start(group);
  service.join(group, 'p1@s.whatsapp.net', [1, 2, 3, 4, 5]);
  setNow(11_001);
  assert.equal(service.join(group, 'p2@s.whatsapp.net', [6, 7, 8, 9, 10]).ok, false);
  assert.equal(service.hasActive(group), false);
  assert.equal(results.length, 1);
  assert.equal(timers.size, 0);
});
