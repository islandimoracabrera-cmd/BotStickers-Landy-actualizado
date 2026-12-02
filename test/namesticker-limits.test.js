'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { collectLimited } = require('../plugins/namesticker');

test('collectLimited acumula streams dentro del límite', async () => {
  const result = await collectLimited(Readable.from([Buffer.from('abc'), Buffer.from('de')]), 5);
  assert.equal(result.toString(), 'abcde');
});

test('collectLimited interrumpe buffers que superan el límite', async () => {
  await assert.rejects(
    collectLimited(Readable.from([Buffer.alloc(4), Buffer.alloc(3)]), 5),
    (error) => error.code === 'EMEDIA_TOO_LARGE',
  );
});
