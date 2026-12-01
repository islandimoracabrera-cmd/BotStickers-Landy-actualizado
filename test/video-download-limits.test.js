'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_VIDEO_DOWNLOAD_BYTES,
  MAX_VIDEO_DOWNLOAD_SECONDS,
  shouldNormalizeVideo,
} = require('../utils/videoDownloadLimits');

test('la política de descargas establece 80 MiB y 10 minutos', () => {
  assert.equal(MAX_VIDEO_DOWNLOAD_BYTES, 80 * 1024 * 1024);
  assert.equal(MAX_VIDEO_DOWNLOAD_SECONDS, 600);
});

test('no recodifica videos dentro de ambos límites, pero marca los excesos', () => {
  assert.equal(shouldNormalizeVideo(MAX_VIDEO_DOWNLOAD_BYTES, MAX_VIDEO_DOWNLOAD_SECONDS), false);
  assert.equal(shouldNormalizeVideo(MAX_VIDEO_DOWNLOAD_BYTES + 1, 300), true);
  assert.equal(shouldNormalizeVideo(1024, MAX_VIDEO_DOWNLOAD_SECONDS + 0.1), true);
});

test('trata duraciones desconocidas, cero o inválidas como archivos que requieren normalización', () => {
  assert.equal(shouldNormalizeVideo(1024, 0), true);
  assert.equal(shouldNormalizeVideo(1024, Number.NaN), true);
  assert.equal(shouldNormalizeVideo(Number.NaN, 10), true);
});
