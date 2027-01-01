'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { RIDDLES } = require('../utils/groupRiddle');

test('el banco tiene 5000 acertijos distintos y completos', () => {
  assert.equal(RIDDLES.length, 5000);
  assert.equal(new Set(RIDDLES.map((riddle) => riddle.prompt)).size, 5000);
  for (const riddle of RIDDLES) {
    assert.ok(riddle.answers.length && riddle.answers.every(Boolean), riddle.prompt);
    assert.equal(riddle.hints.filter(Boolean).length, 2, riddle.prompt);
  }
});
