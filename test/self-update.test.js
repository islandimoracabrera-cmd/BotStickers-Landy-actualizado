'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { updateBot, formatUpdateResult } = require('../utils/selfUpdate');
const { createDailyLicenseNotice } = require('../utils/dailyLicenseNotice');

test('updateBot descarga commits nuevos, guarda cambios propios y lista novedades', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'selfupdate-'));
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
  const origin = path.join(root, 'origin');
  const copy = path.join(root, 'copy');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q');
  fs.writeFileSync(path.join(origin, 'a.txt'), '1');
  git(origin, 'add', '.');
  git(origin, 'commit', '-qm', 'inicial');
  git(root, 'clone', '-q', origin, copy);
  const { execFile } = require('child_process');
  const run = (command, args) => new Promise((resolve, reject) => execFile(command,
    ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: copy },
    (error, out) => (error ? reject(error) : resolve(String(out).trim()))));

  assert.equal((await updateBot({ run })).status, 'up-to-date');
  fs.writeFileSync(path.join(origin, 'b.txt'), '2');
  git(origin, 'add', '.');
  git(origin, 'commit', '-qm', 'Función nueva');
  fs.writeFileSync(path.join(copy, 'a.txt'), 'cambio propio');

  const result = await updateBot({ run });
  assert.equal(result.status, 'updated');
  assert.equal(result.stashed, true);
  assert.deepEqual(result.changes, ['Función nueva']);
  assert.match(formatUpdateResult(result), /• Función nueva/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('el aviso de vigencia sale una vez al día y solo a las 12:00 AM', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-'));
  let current = new Date(2026, 0, 1, 15, 0);
  const notice = createDailyLicenseNotice({ file: path.join(root, 'state.json'), now: () => current });
  const license = { expiresAt: new Date(2026, 0, 30).getTime() };
  const sent = [];
  const send = async (text) => sent.push(text);

  await notice.check(license, send);
  assert.equal(sent.length, 0);
  current = new Date(2026, 0, 2, 0, 0);
  await notice.check(license, send);
  await notice.check(license, send);
  assert.equal(sent.length, 1);
  current = new Date(2026, 0, 3, 0, 5);
  await notice.check(license, send);
  assert.equal(sent.length, 2);
  fs.rmSync(root, { recursive: true, force: true });
});
