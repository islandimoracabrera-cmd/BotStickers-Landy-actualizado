'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSemaphore } = require('../utils/semaphore');

test('el semáforo deja avanzar hasta diez descargas y pone en espera las adicionales', async () => {
  const semaphore = createSemaphore(10);
  let active = 0;
  let peak = 0;
  let completed = 0;
  let signalTenActive;
  let releaseGate;
  const tenActive = new Promise((resolve) => { signalTenActive = resolve; });
  const gate = new Promise((resolve) => { releaseGate = resolve; });

  const tasks = Array.from({ length: 15 }, async () => {
    const release = await semaphore.acquire();
    active += 1;
    peak = Math.max(peak, active);
    if (active === 10) signalTenActive();
    await gate;
    active -= 1;
    completed += 1;
    release();
  });

  await tenActive;
  assert.equal(active, 10);
  assert.equal(completed, 0);
  releaseGate();
  await Promise.all(tasks);
  assert.equal(peak, 10);
  assert.equal(completed, 15);
  assert.equal(active, 0);
});

test('el semáforo rechaza límites inválidos y la liberación repetida es segura', async () => {
  assert.throws(() => createSemaphore(0), RangeError);
  assert.throws(() => createSemaphore(1.5), RangeError);
  const semaphore = createSemaphore(1);
  const release = await semaphore.acquire();
  release();
  release();
  const releaseAgain = await semaphore.acquire();
  releaseAgain();
});
