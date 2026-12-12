'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGroupActionConfirmationService } = require('../utils/groupActionConfirmation');

function makeHarness() {
  let now = 5_000;
  let tokenIndex = 0;
  const timers = new Map();
  let timerId = 0;
  const service = createGroupActionConfirmationService({
    now: () => now,
    ttlMs: 1_000,
    tokenFactory: () => ['A1B2C3', 'D4E5F6'][tokenIndex++ % 2],
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  return { service, timers, setNow(value) { now = value; } };
}

const group = 'confirm-test@g.us';
const owner = 'owner@s.whatsapp.net';

test('liga la operación exacta a un grupo, dueño y código de un solo uso', async () => {
  const { service } = makeHarness();
  let executions = 0;
  const request = service.request({
    groupJid: group, actorJid: owner, action: '!sacar', target: 'target@s.whatsapp.net',
    description: 'Retirar al participante indicado',
    async execute(_context, pending) { executions += 1; return `${pending.action}:${pending.target}`; },
  });
  assert.equal(request.ok, true);
  assert.equal((await service.confirm(group, 'other@s.whatsapp.net', request.code, {})).ok, false);
  assert.equal((await service.confirm('other@g.us', owner, request.code, {})).ok, false);
  assert.equal((await service.confirm(group, owner, '000000', {})).reason, 'invalid');
  const confirmed = await service.confirm(group, owner, request.code.toLowerCase(), {});
  assert.equal(confirmed.message, '!sacar:target@s.whatsapp.net');
  assert.equal(executions, 1);
  assert.equal((await service.confirm(group, owner, request.code, {})).reason, 'missing');
});

test('vence, cancela y consume retos fallidos sin dejar operaciones ejecutables', async () => {
  const { service, setNow, timers } = makeHarness();
  let executions = 0;
  const request = service.request({ groupJid: group, actorJid: owner, action: '!eliminar', execute: () => { executions += 1; } });
  setNow(6_000);
  assert.equal((await service.confirm(group, owner, request.code, {})).reason, 'expired');
  assert.equal(executions, 0);
  const cancelled = service.request({ groupJid: group, actorJid: owner, action: '!eliminar', execute: () => { executions += 1; } });
  assert.equal(service.cancel(group, owner), true);
  assert.equal((await service.confirm(group, owner, cancelled.code, {})).reason, 'missing');
  assert.equal(executions, 0);
  assert.equal(timers.size, 0);
});

test('la petición nueva reemplaza la antigua y un fallo de ejecución consume el código', async () => {
  const { service } = makeHarness();
  const old = service.request({ groupJid: group, actorJid: owner, action: '!abrirchat', execute: () => 'old' });
  const current = service.request({ groupJid: group, actorJid: owner, action: '!cerrarchat', execute: () => { throw new Error('bot ya no es admin'); } });
  assert.equal((await service.confirm(group, owner, old.code, {})).reason, 'invalid');
  assert.equal((await service.confirm(group, owner, current.code, {})).reason, 'execution');
  assert.equal((await service.confirm(group, owner, current.code, {})).reason, 'missing');
});
