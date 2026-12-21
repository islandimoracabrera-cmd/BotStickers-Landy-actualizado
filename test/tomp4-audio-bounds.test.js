'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable, PassThrough } = require('node:stream');
const { collectAudioLimited, MAX_AUDIO_BYTES, AUDIO_DOWNLOAD_TIMEOUT_MS } = require('../plugins/tomp4');

test('!mp4 accepts audio below the strict byte limit', async () => {
  const result = await collectAudioLimited(Readable.from([Buffer.from('audio')]), 10, 1000);
  assert.equal(result.toString(), 'audio');
});

test('!mp4 aborts an audio stream once its byte limit is exceeded', async () => {
  const stream = Readable.from([Buffer.alloc(7), Buffer.alloc(4)]);
  await assert.rejects(collectAudioLimited(stream, 10, 1000), { code: 'EMEDIA_TOO_LARGE' });
});

test('!mp4 times out and destroys a stalled audio stream', async () => {
  const stream = new PassThrough();
  const promise = collectAudioLimited(stream, 100, 15);
  await assert.rejects(promise, { code: 'EMEDIA_TIMEOUT' });
  assert.equal(stream.destroyed, true);
});

test('!mp4 uses a 16 MiB cap and a bounded download timeout', () => {
  assert.equal(MAX_AUDIO_BYTES, 16 * 1024 * 1024);
  assert.equal(AUDIO_DOWNLOAD_TIMEOUT_MS, 30_000);
});
