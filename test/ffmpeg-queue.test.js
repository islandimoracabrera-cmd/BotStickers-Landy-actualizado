'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeMaxConcurrent, acquire, runWithPriority, MAX_CONCURRENT, MAX_WAITING,
  FfmpegBusyError, FfmpegQueueTimeoutError,
} = require('../utils/ffmpegQueue');

test('FFMPEG_MAX_CONCURRENT solo acepta enteros positivos y limita un valor seguro', () => {
  assert.equal(normalizeMaxConcurrent(1), 1);
  assert.equal(normalizeMaxConcurrent('5'), 5);
  assert.equal(normalizeMaxConcurrent(10), 10);
  assert.equal(normalizeMaxConcurrent(11), 10);
  for (const value of [0, -1, 1.5, NaN, Infinity, 'invalido', '']) {
    assert.equal(normalizeMaxConcurrent(value), 3);
  }
});

test('la cola mantiene un máximo de espera; el dueño no es rechazado', async () => {
  const active = await Promise.all(Array.from({ length: MAX_CONCURRENT }, () => acquire(0)));
  const waiting = Array.from({ length: MAX_WAITING }, () => acquire(0));
  await assert.rejects(acquire(0), FfmpegBusyError);
  const owner = runWithPriority(() => acquire(1)).then((release) => release());
  const drain = waiting.map((promise) => promise.then((release) => release()));
  for (const release of active) release();
  await Promise.all([owner, ...drain]);
});

test('una tarea que espera demasiado se elimina de la cola y recibe timeout', async () => {
  const active = await Promise.all(Array.from({ length: MAX_CONCURRENT }, () => acquire(0)));
  const pending = acquire(20);
  const keepAlive = setTimeout(() => {}, 100);
  try {
    await assert.rejects(pending, FfmpegQueueTimeoutError);
  } finally {
    clearTimeout(keepAlive);
    for (const release of active) release();
  }
});
