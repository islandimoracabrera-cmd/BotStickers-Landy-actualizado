'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { downloadToFile } = require('../plugins/recortar');

test('!recortar destruye el stream y rechaza una descarga que no termina', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recortar-timeout-'));
  const target = path.join(directory, 'video.mp4');
  const stream = new Readable({ read() {} });
  try {
    await assert.rejects(downloadToFile({}, 'video', target, 1024, {
      timeoutMs: 10,
      downloadContent: async () => stream,
    }), (error) => error.userMsg === 'La descarga tardó demasiado y se canceló.');
    assert.equal(stream.destroyed, true);
    await assert.rejects(fs.access(target), { code: 'ENOENT' });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('!recortar destruye también un stream que llega después del timeout', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recortar-late-stream-'));
  const target = path.join(directory, 'video.mp4');
  const stream = new Readable({ read() {} });
  try {
    await assert.rejects(downloadToFile({}, 'video', target, 1024, {
      timeoutMs: 5,
      downloadContent: async () => new Promise((resolve) => setTimeout(() => resolve(stream), 20)),
    }), (error) => error.userMsg === 'La descarga tardó demasiado y se canceló.');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(stream.destroyed, true);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
