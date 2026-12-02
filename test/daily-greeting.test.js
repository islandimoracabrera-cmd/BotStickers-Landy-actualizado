'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runDailyGreetingOnce } = require('../plugins/extra');

test('el saludo diario respeta la autorización del grupo y evita duplicados en el día', async () => {
  const jid = 'audit-greeting-987654321@g.us';
  const states = new Map();
  const sent = [];
  let allowed = false;
  const sock = {
    async groupFetchAllParticipating() { return { [jid]: {} }; },
    async sendMessage(target, content) { sent.push({ target, content }); },
  };
  const now = new Date(2026, 11, 1, 9, 0, 0);
  const dependencies = {
    getState: (id) => states.get(id) || (states.set(id, {}), states.get(id)),
    getGreetingGroups: () => ({ [jid]: true }),
    isAllowed: () => allowed,
    save() {},
  };

  await runDailyGreetingOnce(sock, now, dependencies);
  assert.equal(sent.length, 0, 'un grupo desautorizado no debe recibir el saludo');

  allowed = true;
  await runDailyGreetingOnce(sock, now, dependencies);
  await runDailyGreetingOnce(sock, now, dependencies);
  assert.equal(sent.length, 1);
  assert.equal(states.get(jid).dailyGreetingSent, '2026-12-1');
});
