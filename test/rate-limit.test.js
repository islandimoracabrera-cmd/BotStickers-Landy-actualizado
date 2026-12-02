'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkRateLimit, rateLimitMessage } = require('../utils/rateLimit');

test('aplica cooldown normal y exime al dueño sin consumir su próximo turno', () => {
  const realNow = Date.now;
  let now = 1_900_000_000_000;
  Date.now = () => now;
  try {
    const id = 'audit-cooldown-user';
    assert.equal(checkRateLimit(id, { exempt: true }).limited, false);
    assert.equal(checkRateLimit(id).limited, false);
    const cooldown = checkRateLimit(id);
    assert.equal(cooldown.limited, true);
    assert.equal(cooldown.reason, 'cooldown');
    assert.match(rateLimitMessage(cooldown), /Espera/);
    now += 3000;
    assert.equal(checkRateLimit(id).limited, false);
  } finally {
    Date.now = realNow;
  }
});

test('aplica máximo de trabajos pesados por minuto respetando el cooldown', () => {
  const realNow = Date.now;
  let now = 1_900_000_100_000;
  Date.now = () => now;
  try {
    const id = 'audit-heavy-user';
    for (let i = 0; i < 3; i++) {
      assert.equal(checkRateLimit(id, { heavy: true }).limited, false);
      now += 15_000;
    }
    const limited = checkRateLimit(id, { heavy: true });
    assert.equal(limited.limited, true);
    assert.equal(limited.reason, 'heavy');
  } finally {
    Date.now = realNow;
  }
});

test('aplica máximos separados de sticker por usuario y de comandos por grupo', () => {
  const realNow = Date.now;
  let now = 1_900_000_200_000;
  Date.now = () => now;
  try {
    const stickerUser = 'audit-sticker-user';
    for (let i = 0; i < 10; i++) {
      assert.equal(checkRateLimit(stickerUser, { sticker: true }).limited, false);
      now += 3001;
    }
    const stickerLimited = checkRateLimit(stickerUser, { sticker: true });
    assert.equal(stickerLimited.limited, true);
    assert.equal(stickerLimited.reason, 'sticker');

    const group = 'audit-rate-group@g.us';
    for (let i = 0; i < 25; i++) {
      assert.equal(checkRateLimit(`audit-member-${i}`, { chatId: group, isGroup: true }).limited, false);
    }
    const groupLimited = checkRateLimit('audit-member-final', { chatId: group, isGroup: true });
    assert.equal(groupLimited.limited, true);
    assert.equal(groupLimited.reason, 'group');
  } finally {
    Date.now = realNow;
  }
});
