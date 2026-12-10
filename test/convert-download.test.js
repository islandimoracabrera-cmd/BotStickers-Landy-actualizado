'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const { downloadMedia } = require('../utils/convertCommands');

test('la conversión escribe el stream por partes y conserva el medio dentro del límite', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tomp3-stream-'));
  const target = path.join(dir, 'input.media');
  try {
    await downloadMedia({}, 'video', target, {
      maxBytes: 6,
      downloadContent: async () => Readable.from([Buffer.from('abc'), Buffer.from('def')]),
    });
    assert.equal((await fs.readFile(target)).toString(), 'abcdef');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('la conversión aborta y limpia el archivo parcial al superar el máximo', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tomp3-stream-'));
  const target = path.join(dir, 'input.media');
  try {
    await assert.rejects(downloadMedia({}, 'video', target, {
      maxBytes: 4,
      downloadContent: async () => Readable.from([Buffer.from('abc'), Buffer.from('def')]),
    }), /supera el límite/);
    await assert.rejects(fs.access(target));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('una colisión de nombre no borra un archivo preexistente', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tomp3-stream-'));
  const target = path.join(dir, 'input.media');
  try {
    await fs.writeFile(target, 'conservar');
    await assert.rejects(downloadMedia({}, 'video', target, {
      downloadContent: async () => Readable.from([Buffer.from('nuevo')]),
    }));
    assert.equal(await fs.readFile(target, 'utf8'), 'conservar');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('la conversión detiene una adquisición de stream que no termina', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tomp3-stream-'));
  try {
    await assert.rejects(downloadMedia({}, 'audio', path.join(dir, 'input.media'), {
      timeoutMs: 10,
      downloadContent: async () => new Promise(() => {}),
    }), (error) => error.code === 'ETIMEDOUT');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('la conversión destruye un stream que llega después del timeout', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tomp3-stream-'));
  const stream = new Readable({ read() {} });
  try {
    await assert.rejects(downloadMedia({}, 'audio', path.join(dir, 'input.media'), {
      timeoutMs: 5,
      downloadContent: async () => new Promise((resolve) => setTimeout(() => resolve(stream), 20)),
    }), (error) => error.code === 'ETIMEDOUT');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(stream.destroyed, true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
