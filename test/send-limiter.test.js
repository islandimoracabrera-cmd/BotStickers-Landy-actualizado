'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reserveQuota, installSendLimiter, LARGE_GROUP_PER_HOUR, GLOBAL_PER_HOUR } = require('../utils/sendLimiter');
const { getSetting, setSetting } = require('../config/settings');

test('las reservas concurrentes respetan el tope horario de grupos grandes', async () => {
  const previousLimit = getSetting('messageLimitEnabled');
  const quota = global.__sendQuota;
  quota.all.length = 0;
  quota.largeGroups.clear();
  setSetting('messageLimitEnabled', true);
  try {
    const group = '123456789012345@g.us';
    const results = await Promise.all(Array.from({ length: LARGE_GROUP_PER_HOUR + 1 }, () =>
      reserveQuota(group, async () => {
        await new Promise((resolve) => setImmediate(resolve));
        return 100;
      })
    ));
    assert.equal(results.filter(Boolean).length, LARGE_GROUP_PER_HOUR);
    assert.equal(results.filter((value) => !value).length, 1);
    assert.equal(quota.largeGroups.get(group).length, LARGE_GROUP_PER_HOUR);
  } finally {
    quota.all.length = 0;
    quota.largeGroups.clear();
    setSetting('messageLimitEnabled', previousLimit);
  }
});

test('la cuota de grupo se aplica de forma conservadora si la metadata no está disponible', async () => {
  const previousLimit = getSetting('messageLimitEnabled');
  const quota = global.__sendQuota;
  quota.all.length = 0;
  quota.largeGroups.clear();
  setSetting('messageLimitEnabled', true);
  try {
    const group = 'audit-unknown-metadata@g.us';
    const results = await Promise.all(Array.from({ length: LARGE_GROUP_PER_HOUR + 1 }, () => reserveQuota(group, async () => null)));
    assert.equal(results.filter(Boolean).length, LARGE_GROUP_PER_HOUR);
    assert.equal(quota.largeGroups.get(group).length, LARGE_GROUP_PER_HOUR);
  } finally {
    quota.all.length = 0;
    quota.largeGroups.clear();
    setSetting('messageLimitEnabled', previousLimit);
  }
});

test('revierte la reserva global y del grupo si falla el envío real', async () => {
  const previousLimit = getSetting('messageLimitEnabled');
  const quota = global.__sendQuota;
  quota.all.length = 0;
  quota.largeGroups.clear();
  setSetting('messageLimitEnabled', true);
  let fail = true;
  const sock = {
    async sendMessage() {
      if (fail) throw new Error('simulated network error');
      return { key: { id: 'sent' } };
    },
    async relayMessage() {
      throw new Error('simulated relay error');
    },
  };
  installSendLimiter(sock, { getGroupSize: async () => 100 });
  try {
    await assert.rejects(sock.sendMessage('audit-large-group@g.us', { text: 'mensaje' }), /simulated network error/);
    assert.equal(quota.all.length, 0);
    assert.equal(quota.largeGroups.size, 0);

    await assert.rejects(sock.relayMessage('audit-large-group@g.us', { stickerMessage: {} }), /simulated relay error/);
    assert.equal(quota.all.length, 0);
    assert.equal(quota.largeGroups.size, 0);

    fail = false;
    await sock.sendMessage('audit-large-group@g.us', { text: 'mensaje' });
    assert.equal(quota.all.length, 1);
    assert.equal(quota.largeGroups.get('audit-large-group@g.us').length, 1);
  } finally {
    quota.all.length = 0;
    quota.largeGroups.clear();
    setSetting('messageLimitEnabled', previousLimit);
  }
});

test('la cuota agotada rechaza el envío en vez de resolver silenciosamente', async () => {
  const previousLimit = getSetting('messageLimitEnabled');
  const quota = global.__sendQuota;
  quota.all.length = 0;
  quota.largeGroups.clear();
  setSetting('messageLimitEnabled', true);
  let sent = 0;
  const sock = {
    async sendMessage() { sent++; return { key: { id: 'sent' } }; },
    async relayMessage() { sent++; return { key: { id: 'relayed' } }; },
  };
  installSendLimiter(sock);
  quota.all.push(...Array.from({ length: GLOBAL_PER_HOUR }, () => ({ at: Date.now(), jid: null })));
  try {
    await assert.rejects(sock.sendMessage('audit-quota@s.whatsapp.net', { text: 'aviso' }), { code: 'SEND_QUOTA_EXCEEDED' });
    await assert.rejects(sock.relayMessage('audit-quota@s.whatsapp.net', { conversation: 'aviso' }), { code: 'SEND_QUOTA_EXCEEDED' });
    assert.equal(sent, 0);
  } finally {
    quota.all.length = 0;
    quota.largeGroups.clear();
    setSetting('messageLimitEnabled', previousLimit);
  }
});
