'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reserveQuota, LARGE_GROUP_PER_HOUR } = require('../utils/sendLimiter');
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
