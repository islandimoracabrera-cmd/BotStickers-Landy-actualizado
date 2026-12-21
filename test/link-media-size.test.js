'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runWithDirectorySizeLimit, stickerDownloadArgs, originalVideoArgs, MAX_YTDLP_SOURCE_BYTES } = require('../utils/linkMedia');

test('yt-dlp usa un límite temporal mayor que el máximo de salida para permitir normalización', () => {
  assert.equal(MAX_YTDLP_SOURCE_BYTES, 512 * 1024 * 1024);
  for (const args of [stickerDownloadArgs(false, true), stickerDownloadArgs(true, true)]) {
    assert.ok(args.includes('512M'));
  }
});

test('la descarga de Instagram se cancela cuando el archivo supera el máximo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-download-limit-'));
  let killed = false;
  const runner = (_bin, _args, _options, callback) => {
    fs.writeFileSync(path.join(dir, 'post.mp4'), Buffer.alloc(2048));
    const timer = setTimeout(() => callback(null, '', ''), 300);
    return { kill() { killed = true; clearTimeout(timer); setTimeout(() => callback(Object.assign(new Error('killed'), { killed: true }), '', ''), 10); } };
  };
  try {
    await assert.rejects(
      runWithDirectorySizeLimit(runner, 'instaloader', [], 1000, dir, 1024, 10),
      (error) => error.tooBig === true,
    );
    assert.equal(killed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('la descarga de Instagram permite un archivo exactamente del tamaño máximo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-download-limit-'));
  let killed = false;
  const runner = (_bin, _args, _options, callback) => {
    fs.writeFileSync(path.join(dir, 'post.mp4'), Buffer.alloc(1024));
    setTimeout(() => callback(null, 'ok', ''), 30);
    return { kill() { killed = true; } };
  };
  try {
    const result = await runWithDirectorySizeLimit(runner, 'instaloader', [], 1000, dir, 1024, 5);
    assert.equal(result.stdout, 'ok');
    assert.equal(killed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('el límite por prefijo suma las partes de una descarga sin contar archivos ajenos', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'download-prefix-limit-'));
  const runner = (_bin, _args, _options, callback) => {
    fs.writeFileSync(path.join(dir, 'unrelated.bin'), Buffer.alloc(4096));
    fs.writeFileSync(path.join(dir, 'active.part'), Buffer.alloc(600));
    fs.writeFileSync(path.join(dir, 'active.mp4'), Buffer.alloc(424));
    setTimeout(() => callback(null, 'ok', ''), 30);
    return { kill() {} };
  };
  try {
    const result = await runWithDirectorySizeLimit(runner, 'yt-dlp', [], 1000, dir, 1024, 5, 'active.');
    assert.equal(result.stdout, 'ok');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('yt-dlp rechaza en origen !dcg por encima de 1024 MiB (1 GiB)', () => {
  const args = originalVideoArgs();
  assert.equal(args[args.indexOf('--max-filesize') + 1], '1024M');
});
