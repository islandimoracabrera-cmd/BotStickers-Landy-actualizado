'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_STICKER_AUDIO_SECONDS,
  MAX_STICKER_VIDEO_SECONDS,
  DEFAULT_STICKER_AUDIO_SECONDS,
  resolveAudioDuration,
  requestedAudioDuration,
} = require('../utils/stickerAudio');
const { videoFormatSelector, stickerDownloadArgs } = require('../utils/linkMedia');
const { MAX_VIDEO_DOWNLOAD_SECONDS } = require('../utils/videoDownloadLimits');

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

test('la extracción intenta hasta 120 segundos cuando no hay duración declarada', () => {
  assert.equal(requestedAudioDuration(undefined), 120);
  assert.equal(requestedAudioDuration(600), 120);
  assert.equal(requestedAudioDuration(23), 23);
});

test('el sticker visual usa como máximo los primeros 20 segundos', () => {
  assert.equal(MAX_STICKER_VIDEO_SECONDS, 20);
});

test('!s+a no permite el fallback de yt-dlp a un video sin pista de audio', () => {
  assert.equal(videoFormatSelector(true, false), 'b/bv+ba');
  assert.equal(videoFormatSelector(false, false), 'b/bv*+ba/bv*');
});

test('!s+a descarga el origen hasta 80 MB y deja el recorte inicial a FFmpeg', () => {
  const args = stickerDownloadArgs(true, false);
  assert.deepEqual(args, ['--max-filesize', '80M', '--break-match-filters', '!is_live']);
  assert.ok(!args.includes('--download-sections'));
  assert.deepEqual(stickerDownloadArgs(false, false), [
    '--max-filesize', '512M', '--download-sections', '*0-20', '--break-match-filters', '!is_live',
  ]);
  assert.deepEqual(stickerDownloadArgs(false, true), [
    '--max-filesize', '512M', '--download-sections', `*0-${MAX_VIDEO_DOWNLOAD_SECONDS}`, '--break-match-filters', '!is_live',
  ]);
});

test('usa el metadato declarado cuando ffprobe no da duración y un fallback seguro si falta', () => {
  assert.equal(resolveAudioDuration(0, 37), 37);
  assert.equal(resolveAudioDuration(NaN, -5), DEFAULT_STICKER_AUDIO_SECONDS);
  assert.equal(resolveAudioDuration('invalido', Infinity), DEFAULT_STICKER_AUDIO_SECONDS);
});
