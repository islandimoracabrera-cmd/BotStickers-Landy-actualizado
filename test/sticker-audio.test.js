'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_STICKER_AUDIO_SECONDS,
  MAX_STICKER_VIDEO_SECONDS,
  DEFAULT_STICKER_AUDIO_SECONDS,
  resolveAudioDuration,
} = require('../utils/stickerAudio');

test('usa la duración real del video y conserva duraciones menores de 120 segundos', () => {
  assert.equal(resolveAudioDuration(42.75, 12), 42.75);
  assert.equal(resolveAudioDuration(8, 90), 8);
});

test('recorta a 120 segundos sin importar que la fuente sea más larga', () => {
  assert.equal(MAX_STICKER_AUDIO_SECONDS, 120);
  assert.equal(resolveAudioDuration(90, 12), 90);
  assert.equal(resolveAudioDuration(125, 12), 120);
  assert.equal(resolveAudioDuration(600, 600), 120);
  assert.equal(resolveAudioDuration(0, 125), 120);
});

test('el sticker visual usa como máximo los primeros 20 segundos', () => {
  assert.equal(MAX_STICKER_VIDEO_SECONDS, 20);
});

test('usa el metadato declarado cuando ffprobe no da duración y un fallback seguro si falta', () => {
  assert.equal(resolveAudioDuration(0, 37), 37);
  assert.equal(resolveAudioDuration(NaN, -5), DEFAULT_STICKER_AUDIO_SECONDS);
  assert.equal(resolveAudioDuration('invalido', Infinity), DEFAULT_STICKER_AUDIO_SECONDS);
});
