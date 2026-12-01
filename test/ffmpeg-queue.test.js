'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeMaxConcurrent } = require('../utils/ffmpegQueue');

test('FFMPEG_MAX_CONCURRENT solo acepta enteros positivos y limita un valor seguro', () => {
  assert.equal(normalizeMaxConcurrent(1), 1);
  assert.equal(normalizeMaxConcurrent('5'), 5);
  assert.equal(normalizeMaxConcurrent(10), 10);
  assert.equal(normalizeMaxConcurrent(11), 10);
  for (const value of [0, -1, 1.5, NaN, Infinity, 'invalido', '']) {
    assert.equal(normalizeMaxConcurrent(value), 3);
  }
});
