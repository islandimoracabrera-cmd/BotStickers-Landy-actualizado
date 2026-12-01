'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSingleFlight } = require('../utils/singleFlight');

test('single-flight comparte una ejecución en curso y libera el guard al terminar', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const run = createSingleFlight(async (value) => {
    calls++;
    await gate;
    return value;
  });
  const first = run('ok');
  const second = run('duplicado');
  assert.equal(calls, 0, 'la tarea comienza en el siguiente turno del event loop');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  release();
  assert.equal(await first, 'ok');
  assert.equal(await second, 'ok');
  assert.equal(await run('otra vez'), 'otra vez');
  assert.equal(calls, 2);
});
