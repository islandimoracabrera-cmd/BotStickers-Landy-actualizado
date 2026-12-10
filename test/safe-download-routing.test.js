'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { downloadForCommand } = require('../utils/downloadCommands');
const { instaloaderArgs } = require('../utils/linkMedia');

test('!ytmp3 rechaza una URL arbitraria antes de iniciar yt-dlp', async () => {
  await assert.rejects(
    downloadForCommand('https://example.org/audio.mp3', '!ytmp3'),
    /Ese sitio no está admitido/,
  );
});

test('Instaloader recibe opciones CLI válidas y no el flag --proxy de yt-dlp', () => {
  const args = instaloaderArgs('AbCdE_123', '/tmp/ig-post');
  assert.ok(args.includes('--request-timeout'));
  assert.ok(args.includes('--dirname-pattern'));
  assert.deepEqual(args.slice(-2), ['--', '-AbCdE_123']);
  assert.equal(args.includes('--proxy'), false);
});
