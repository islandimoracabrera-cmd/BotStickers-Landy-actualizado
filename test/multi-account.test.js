'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

process.env.OWNER_NUMBERS = '15551234567';
const {
  MAX_SECONDARY_ACCOUNTS,
  cleanNumber,
  maskNumber,
  validateRegistry,
  createMultiAccountManager,
} = require('../utils/multiAccountManager');
const { createMultiAccountPlugin } = require('../plugins/multiAccount');
const { canProcessManagedMessage } = require('../utils/managedAccountPolicy');

function fakeChild() {
  const child = new EventEmitter();
  child.sent = [];
  child.send = (message) => { child.sent.push(message); return true; };
  child.kill = () => true;
  return child;
}

function setupManager(options = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-account-'));
  const children = [];
  const delivered = [];
  const logs = [];
  const manager = createMultiAccountManager({
    rootDir,
    restartBaseDelay: 5,
    maxRestartDelay: 20,
    spawnWorker: (account) => {
      const child = fakeChild();
      child.account = account;
      children.push(child);
      return child;
    },
    deliver: async (jid, text) => delivered.push({ jid, text }),
    logger: { info: (text) => logs.push(text), warn: (text) => logs.push(text), error: (text) => logs.push(text) },
    installExitHandler: false,
    ...options,
  });
  manager.setControlSocket({ user: { id: '15550000000:1@s.whatsapp.net' } });
  return { rootDir, manager, children, delivered, logs };
}

const delay = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

test('valida números, IDs, duplicados y el máximo del registro', () => {
  assert.equal(MAX_SECONDARY_ACCOUNTS, 3);
  assert.equal(cleanNumber('+1 (555) 000-0001'), '15550000001');
  assert.equal(maskNumber('15550000001'), '+*******0001');
  assert.throws(() => validateRegistry({}), /lista/);
  assert.throws(() => validateRegistry([{ id: 'invalid', phone: '15550000001' }]), /identificador/);
  assert.throws(() => validateRegistry([
    { id: 'aaaaaaaa', phone: '15550000001' },
    { id: 'bbbbbbbb', phone: '15550000001' },
  ]), /repetidos/);
  assert.throws(() => validateRegistry(Array.from({ length: 4 }, (_, index) => ({
    id: index.toString(16).padStart(8, '0'),
    phone: `1555000000${index}`,
  }))), /máximo de 3/);
});

test('registra hasta tres sesiones aisladas y rechaza duplicados y el número principal', (t) => {
  const ctx = setupManager();
  t.after(() => fs.rmSync(ctx.rootDir, { recursive: true, force: true }));
  const first = ctx.manager.addAccount('+1 555 000 0001', '15551234567@s.whatsapp.net');
  assert.equal(first.ok, true);
  assert.equal(ctx.children.length, 1);
  assert.equal(ctx.children[0].account.phone, '15550000001');
  assert.equal(ctx.manager.addAccount('15550000001', '15551234567@s.whatsapp.net').ok, false);
  assert.equal(ctx.manager.addAccount('15550000000', '15551234567@s.whatsapp.net').ok, false);
  assert.equal(ctx.manager.addAccount('15550000002', '15551234567@s.whatsapp.net').ok, true);
  assert.equal(ctx.manager.addAccount('15550000003', '15551234567@s.whatsapp.net').ok, true);
  const full = ctx.manager.addAccount('15550000004', '15551234567@s.whatsapp.net');
  assert.equal(full.ok, false);
  assert.match(full.message, /máximo es 3/);
  assert.equal(ctx.children.length, 3);
});

test('entrega pairing code solo al requester privado y nunca lo persiste ni lo registra', async (t) => {
  const ctx = setupManager();
  t.after(() => fs.rmSync(ctx.rootDir, { recursive: true, force: true }));
  const result = ctx.manager.addAccount('15550000001', '15551234567@s.whatsapp.net');
  const child = ctx.children[0];
  child.emit('message', { type: 'pairing-code', accountId: result.id, code: 'ABCD1234' });
  await delay();
  assert.equal(ctx.delivered.length, 1);
  assert.equal(ctx.delivered[0].jid, '15551234567@s.whatsapp.net');
  assert.match(ctx.delivered[0].text, /ABCD1234/);
  const registry = fs.readFileSync(path.join(ctx.rootDir, 'data', 'multi-accounts.json'), 'utf8');
  assert.equal(registry.includes('ABCD1234'), false);
  assert.equal(ctx.logs.some((line) => line.includes('ABCD1234')), false);
  assert.equal(ctx.manager.status(result.id).account.status, 'pairing');
});

test('persiste estado, permite reconexión y no reinicia una cuenta desconectada', async (t) => {
  const ctx = setupManager();
  t.after(() => fs.rmSync(ctx.rootDir, { recursive: true, force: true }));
  const result = ctx.manager.addAccount('15550000001', '15551234567@s.whatsapp.net');
  const firstChild = ctx.children[0];
  firstChild.emit('message', { type: 'online', accountId: result.id });
  await delay();
  assert.equal(ctx.manager.status(result.id).account.status, 'online');

  const disconnect = ctx.manager.disconnect(result.id, '15551234567@s.whatsapp.net');
  assert.equal(disconnect.ok, true);
  assert.equal(ctx.manager.status(result.id).account.status, 'disconnecting');
  assert.deepEqual(firstChild.sent.at(-1), { type: 'logout', accountId: result.id });
  firstChild.emit('exit', 0, null);
  await delay(30);
  assert.equal(ctx.children.length, 1, 'una salida solicitada no debe iniciar un worker nuevo');
  assert.equal(ctx.manager.status(result.id).account.status, 'offline');

  const reconnect = ctx.manager.reconnect(result.id, '15551234567@s.whatsapp.net');
  assert.equal(reconnect.ok, true);
  assert.equal(ctx.children.length, 2);
});

test('un cierre inesperado programa la reconexión automática', async (t) => {
  const ctx = setupManager();
  t.after(() => fs.rmSync(ctx.rootDir, { recursive: true, force: true }));
  ctx.manager.addAccount('15550000001', '15551234567@s.whatsapp.net');
  ctx.children[0].emit('exit', 1, null);
  await delay(30);
  assert.equal(ctx.children.length, 2);
});

test('restaura en memoria una cuenta si falla el guardado de su eliminación', async (t) => {
  const ctx = setupManager();
  t.after(() => fs.rmSync(ctx.rootDir, { recursive: true, force: true }));
  const result = ctx.manager.addAccount('15550000001', '15551234567@s.whatsapp.net');
  const registryFile = path.join(ctx.rootDir, 'data', 'multi-accounts.json');
  fs.rmSync(registryFile);
  fs.mkdirSync(registryFile);
  ctx.children[0].emit('message', { type: 'unlinked', accountId: result.id });
  await delay();
  const listed = ctx.manager.listAccounts();
  assert.equal(listed.accounts.length, 1);
  assert.equal(listed.accounts[0].id, result.id);
});

test('gestor: solo el dueño en privado puede ejecutar comandos con argumentos exactos', async () => {
  const calls = { list: 0, add: [], disconnect: [], status: [], reconnect: [] };
  const manager = {
    isController: true,
    maxAccounts: 3,
    listAccounts() { calls.list++; return { ok: true, accounts: [] }; },
    addAccount(number, jid) { calls.add.push({ number, jid }); return { ok: true, message: 'Vinculación iniciada.' }; },
    status(id) { calls.status.push(id); return { ok: true, account: { id, number: '+***1234', status: 'online' } }; },
    reconnect(id, jid) { calls.reconnect.push({ id, jid }); return { ok: true, message: 'Reconexión iniciada.' }; },
    disconnect(id, jid) { calls.disconnect.push({ id, jid }); return { ok: true, message: 'Desconexión solicitada.' }; },
  };
  const plugin = createMultiAccountPlugin(manager);
  const replies = [];
  const owner = { key: { remoteJid: '15551234567@s.whatsapp.net' } };
  const nonOwner = { key: { remoteJid: '15559999999@s.whatsapp.net' } };
  const reply = async (text) => { replies.push(text); return text; };
  const run = (message, body, group = false) => plugin.handler(message, {}, reply, group, body);

  await run(nonOwner, '!cuentas');
  assert.match(replies.at(-1), /Solo el dueño configurado/);
  await run({ key: { remoteJid: '120363000000000000@g.us', participant: '15551234567@s.whatsapp.net' } }, '!cuentas', true);
  assert.match(replies.at(-1), /solo funciona en el chat privado/);
  await run(owner, '!cuentas extra');
  assert.match(replies.at(-1), /Uso: !cuentas/);
  assert.equal(calls.list, 0);

  await run(owner, '!cuenta conectar +15550000001 extra');
  assert.match(replies.at(-1), /Uso: !cuenta conectar/);
  assert.equal(calls.add.length, 0);
  await run(owner, '!cuenta conectar +15550000001');
  assert.equal(calls.add.length, 1);
  assert.equal(calls.add[0].jid, owner.key.remoteJid);

  await run(owner, '!cuenta estado abcdef12 extra');
  assert.match(replies.at(-1), /Uso: !cuenta estado/);
  await run(owner, '!cuenta estado abcdef12');
  assert.equal(calls.status.at(-1), 'abcdef12');

  await run(owner, '!cuenta desconectar abcdef12');
  assert.match(replies.at(-1), /Para seguir/);
  assert.equal(calls.disconnect.length, 0);
  await run(owner, '!cuenta desconectar abcdef12 confirmar');
  assert.equal(calls.disconnect.length, 1);
  assert.equal(calls.disconnect[0].id, 'abcdef12');
});

test('gestor: un worker secundario nunca administra las demás cuentas', async () => {
  const manager = { isController: false, maxAccounts: 3 };
  const plugin = createMultiAccountPlugin(manager);
  const replies = [];
  await plugin.handler(
    { key: { remoteJid: '15551234567@s.whatsapp.net' } },
    {},
    async (text) => replies.push(text),
    false,
    '!cuentas',
  );
  assert.match(replies.at(-1), /solo está disponible en la cuenta principal/);
});

test('los workers aceptan solo el dueño por privado, resuelven LID aislados y no cambian permisos de la principal', (t) => {
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-account-lid-'));
  t.after(() => fs.rmSync(authDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(authDir, 'lid-mapping-987654321_reverse.json'), JSON.stringify('15551234567'));

  assert.equal(canProcessManagedMessage({
    isManagedAccount: true,
    isGroup: false,
    key: { remoteJid: '15551234567@s.whatsapp.net' },
    senderId: '15551234567@s.whatsapp.net',
    authDir,
  }), true);
  assert.equal(canProcessManagedMessage({
    isManagedAccount: true,
    isGroup: true,
    key: { remoteJid: '120363000000000000@g.us', participant: '15551234567@s.whatsapp.net' },
    senderId: '15551234567@s.whatsapp.net',
    authDir,
  }), false);
  assert.equal(canProcessManagedMessage({
    isManagedAccount: true,
    isGroup: false,
    key: { remoteJid: '15559999999@s.whatsapp.net' },
    senderId: '15559999999@s.whatsapp.net',
    authDir,
  }), false);
  assert.equal(canProcessManagedMessage({
    isManagedAccount: true,
    isGroup: false,
    key: { remoteJid: '987654321@lid', remoteJidLid: '987654321@lid' },
    senderId: '987654321@lid',
    authDir,
  }), true);
  assert.equal(canProcessManagedMessage({
    isManagedAccount: false,
    isGroup: true,
    key: { remoteJid: '120363000000000000@g.us' },
    senderId: 'stranger@s.whatsapp.net',
    authDir,
  }), true);
});
