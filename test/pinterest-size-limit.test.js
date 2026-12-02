'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const { saveResponseBodyLimited } = require('../utils/linkMedia');

const webBody = (...chunks) => Readable.toWeb(Readable.from(chunks.map((chunk) => Buffer.from(chunk))));

test('la descarga Pinterest acepta el límite exacto sin acumular el cuerpo en un Buffer completo', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinterest-limit-'));
  const file = path.join(dir, 'image.jpg');
  try {
    assert.equal(await saveResponseBodyLimited(webBody('abc', 'def'), file, 6), 6);
    assert.equal((await fs.readFile(file)).toString(), 'abcdef');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('la descarga Pinterest cancela el stream y borra el parcial al exceder el límite', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinterest-limit-'));
  const file = path.join(dir, 'image.jpg');
  try {
    await assert.rejects(saveResponseBodyLimited(webBody('abc', 'def'), file, 5), (error) => error.tooBig === true);
    await assert.rejects(fs.access(file));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('una colisión de nombre no borra un archivo preexistente de Pinterest', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinterest-limit-'));
  const file = path.join(dir, 'image.jpg');
  try {
    await fs.writeFile(file, 'conservar');
    await assert.rejects(saveResponseBodyLimited(webBody('nuevo'), file, 20));
    assert.equal(await fs.readFile(file, 'utf8'), 'conservar');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
