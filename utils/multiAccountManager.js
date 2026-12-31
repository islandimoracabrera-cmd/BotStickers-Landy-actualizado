'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const QRCode = require('qrcode');
const { OWNERS } = require('../config/owner');
const logger = require('./logger');

const MAX_SECONDARY_ACCOUNTS = 500;
const ACCOUNT_ID_PATTERN = /^[a-f0-9]{8}$/;
const PHONE_PATTERN = /^\d{8,15}$/;
const PAIRING_CODE_PATTERN = /^[A-Z0-9]{8}$/;
const PAIRING_REFRESH_COOLDOWN_MS = 30 * 1000;

function cleanNumber(value) {
  return String(value || '').replace(/\D/g, '');
}

function maskNumber(value) {
  const number = cleanNumber(value);
  return number.length <= 4 ? `+${number}` : `+${'*'.repeat(number.length - 4)}${number.slice(-4)}`;
}

function validateRegistry(value) {
  if (!Array.isArray(value)) throw new TypeError('El registro multi-cuenta debe ser una lista.');
  if (value.length > MAX_SECONDARY_ACCOUNTS) throw new RangeError(`El registro supera el máximo de ${MAX_SECONDARY_ACCOUNTS} cuentas secundarias.`);
  const ids = new Set();
  const phones = new Set();
  const slots = new Set();
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new TypeError('El registro contiene una cuenta inválida.');
    const id = String(entry.id || '');
    const phone = cleanNumber(entry.phone);
    const requestedSlot = Number.isInteger(entry.slot) && entry.slot >= 1 && entry.slot <= MAX_SECONDARY_ACCOUNTS ? entry.slot : null;
    const slot = requestedSlot || Array.from({ length: MAX_SECONDARY_ACCOUNTS }, (_, index) => index + 1).find((number) => !slots.has(number));
    if (!ACCOUNT_ID_PATTERN.test(id)) throw new TypeError('El registro contiene un identificador inválido.');
    if (!PHONE_PATTERN.test(phone)) throw new TypeError('El registro contiene un número inválido.');
    if (ids.has(id) || phones.has(phone) || slots.has(slot)) throw new TypeError('El registro contiene identificadores, números o posiciones repetidos.');
    ids.add(id);
    phones.add(phone);
    slots.add(slot);
    const status = ['pending', 'pairing', 'online', 'offline', 'disconnecting'].includes(entry.status) ? entry.status : 'offline';
    return {
      id,
      slot,
      phone,
      status,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date(0).toISOString(),
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date(0).toISOString(),
    };
  });
}

function createMultiAccountManager(options = {}) {
  const rootDir = path.resolve(options.rootDir || path.join(__dirname, '..'));
  const dataDir = path.join(rootDir, 'data');
  const registryFile = options.registryFile || path.join(dataDir, 'multi-accounts.json');
  const accountsDir = options.accountsDir || path.join(dataDir, 'multi-accounts');
  const entryFile = options.entryFile || path.join(rootDir, 'index.js');
  const restartBaseDelay = Number.isFinite(options.restartBaseDelay) ? Math.max(1, options.restartBaseDelay) : 5000;
  const maxRestartDelay = Number.isFinite(options.maxRestartDelay) ? Math.max(restartBaseDelay, options.maxRestartDelay) : 5 * 60 * 1000;
  const spawnWorker = options.spawnWorker || ((account) => fork(entryFile, [], {
    cwd: rootDir,
    env: {
      ...process.env,
      BOT_MANAGED_ACCOUNT_ID: account.id,
      BOT_PAIRING_NUMBER: account.phone,
    },
    execArgv: [],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  }));
  const now = options.now || (() => new Date().toISOString());
  const deliver = options.deliver || (async (jid, text, qrImage) => {
    if (!controlSocket || typeof controlSocket.sendMessage !== 'function') throw new Error('La cuenta principal no está conectada.');
    const content = Buffer.isBuffer(qrImage)
      ? { image: qrImage, mimetype: 'image/png', caption: `*[bot]* ${text}` }
      : { text: `*[bot]* ${text}` };
    await controlSocket.sendMessage(jid, content);
  });
  const log = options.logger || logger;
  const records = [];
  const children = new Map();
  const requesters = new Map();
  const restartTimers = new Map();
  const restartAttempts = new Map();
  const pendingPairingCodes = new Map();
  const pairingDeliveriesInFlight = new Set();
  const pairingRefreshAt = new Map();
  let controlSocket = null;
  let primaryNumber = '';
  let loaded = false;
  let registryError = null;
  let stopping = false;

  function load() {
    if (loaded) return !registryError;
    loaded = true;
    try {
      let raw;
      try { raw = fs.readFileSync(registryFile, 'utf8'); }
      catch (error) {
        if (error.code === 'ENOENT') return true;
        throw error;
      }
      const parsed = validateRegistry(JSON.parse(raw));
      records.splice(0, records.length, ...parsed);
      return true;
    } catch (error) {
      registryError = error;
      log.error(`No se pudo cargar el registro multi-cuenta; no se iniciarán sesiones secundarias: ${error.message}`);
      return false;
    }
  }

  function save() {
    if (!load()) throw new Error('El registro multi-cuenta requiere reparación manual.');
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(dataDir, 0o700);
    fs.mkdirSync(accountsDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(accountsDir, 0o700);
    const tempFile = `${registryFile}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tempFile, JSON.stringify(records, null, 2), { mode: 0o600 });
      fs.renameSync(tempFile, registryFile);
      if (process.platform !== 'win32') fs.chmodSync(registryFile, 0o600);
    } catch (error) {
      try { fs.unlinkSync(tempFile); } catch {}
      throw error;
    }
  }

  function find(id) {
    if (!load()) return null;
    const selector = String(id || '').toLowerCase();
    return records.find((record) => record.id === selector || String(record.slot) === selector) || null;
  }

  function requesterFor(id) {
    const direct = requesters.get(id);
    if (direct) return direct;
    return OWNERS[0] ? `${OWNERS[0]}@s.whatsapp.net` : null;
  }

  async function notify(id, text, qrImage = null) {
    const jid = requesterFor(id);
    if (!jid) return false;
    try {
      await deliver(jid, text, qrImage);
      return true;
    } catch (error) {
      log.warn(`No se pudo enviar una notificación privada de la cuenta ${id}: ${error?.message || error}`);
      return false;
    }
  }

  function setStatus(id, status) {
    const record = find(id);
    if (!record) return null;
    record.status = status;
    record.updatedAt = now();
    try { save(); }
    catch (error) { log.error(`No se pudo guardar el estado de la cuenta ${id}: ${error.message}`); }
    return record;
  }

  function removeRecord(id) {
    const index = records.findIndex((record) => record.id === id);
    if (index < 0) return false;
    const [record] = records.splice(index, 1);
    try { save(); }
    catch (error) {
      records.splice(index, 0, record);
      log.error(`No se pudo guardar la desconexión de la cuenta ${id}: ${error.message}`);
      return false;
    }
    requesters.delete(id);
    pendingPairingCodes.delete(id);
    pairingRefreshAt.delete(id);
    restartAttempts.delete(id);
    const timer = restartTimers.get(id);
    if (timer) clearTimeout(timer), restartTimers.delete(id);
    return true;
  }

  function launch(record, requesterJid) {
    if (!load() || stopping || children.has(record.id)) return false;
    if (requesterJid) requesters.set(record.id, requesterJid);
    let child;
    try { child = spawnWorker({ ...record, authDir: path.join(accountsDir, record.id, 'auth') }); }
    catch (error) {
      setStatus(record.id, 'offline');
      log.warn(`No se pudo iniciar la cuenta secundaria ${record.slot}: ${error?.message || error}`);
      return false;
    }
    children.set(record.id, child);
    setStatus(record.id, 'pending');
    child.on?.('message', (message) => { void onWorkerMessage(record.id, message); });
    child.on?.('error', (error) => log.warn(`Error del proceso de la cuenta ${record.slot}: ${error?.message || error}`));
    child.on?.('exit', (code, signal) => onWorkerExit(record.id, child, code, signal));
    return true;
  }

  async function deliverPendingPairingCode(id) {
    const pairing = pendingPairingCodes.get(id);
    if (!pairing || pairingDeliveriesInFlight.has(id)) return false;
    pairingDeliveriesInFlight.add(id);
    try {
      const sent = await notify(id, pairing.text, pairing.qrImage);
      if (sent) pendingPairingCodes.delete(id);
      return sent;
    } finally { pairingDeliveriesInFlight.delete(id); }
  }

  async function onWorkerMessage(id, message) {
    if (!message || typeof message !== 'object' || message.accountId !== id) return;
    const record = find(id);
    if (!record) return;
    if (message.type === 'pairing-code') {
      const code = String(message.code || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
      if (!PAIRING_CODE_PATTERN.test(code)) return;
      setStatus(id, 'pairing');
      let qrImage = null;
      const qr = typeof message.qr === 'string' && message.qr.length <= 8192 ? message.qr : '';
      if (qr) {
        try { qrImage = await QRCode.toBuffer(qr, { type: 'png', errorCorrectionLevel: 'M', margin: 2, scale: 8 }); }
        catch (error) { log.warn(`No se pudo adjuntar el QR temporal de la cuenta ${id}: ${error?.message || error}`); }
      }
      const text = `Código para vincular la cuenta ${record.slot} (${maskNumber(record.phone)}): *${code}*\nEn ese teléfono abre WhatsApp > Dispositivos vinculados > Vincular un dispositivo > Vincular con el número de teléfono. El código y el QR son temporales; no los compartas.`;
      pendingPairingCodes.set(id, { text, qrImage });
      await deliverPendingPairingCode(id);
      return;
    }
    if (message.type === 'online') {
      restartAttempts.set(id, 0);
      setStatus(id, 'online');
      await notify(id, `La cuenta secundaria ${record.slot} (${maskNumber(record.phone)}) ya está conectada. Puede ejecutar comandos públicos en grupos autorizados; la administración de cuentas y el menú completo siguen reservados al dueño desde la cuenta principal.`);
      return;
    }
    if (message.type === 'offline') {
      setStatus(id, 'offline');
      return;
    }
    if (message.type === 'pairing-refresh-result') {
      if (message.ok !== true) {
        await notify(id, `No pude generar un código nuevo para la cuenta ${record.slot}. Comprueba que todavía esté esperando vinculación; si ya está conectada, no necesita código.`);
      }
      return;
    }
    if (message.type === 'logout-failed') {
      setStatus(id, 'offline');
      await notify(id, `WhatsApp no confirmó la desconexión de la cuenta ${id}. La sesión se conserva; intenta de nuevo cuando vuelva a estar conectada.`);
      return;
    }
    if (message.type === 'unlinked') {
      const removed = removeRecord(id);
      if (removed) await notify(id, `La cuenta secundaria ${record.slot} se desconectó y se borraron sus credenciales locales.`);
      else await notify(id, `WhatsApp cerró la sesión de la cuenta ${record.slot}, pero no pude guardar el cambio del registro. Revisa data/multi-accounts.json antes de volver a iniciar el bot.`);
    }
  }

  function onWorkerExit(id, child, code, signal) {
    if (children.get(id) !== child) return;
    children.delete(id);
    const record = find(id);
    if (!record) return;
    const wasDisconnecting = record.status === 'disconnecting';
    setStatus(id, 'offline');
    if (stopping || wasDisconnecting || code === 42 || code === 43) return;
    const attempt = (restartAttempts.get(id) || 0) + 1;
    restartAttempts.set(id, attempt);
    const delay = Math.min(restartBaseDelay * (2 ** Math.min(attempt - 1, 6)), maxRestartDelay);
    log.warn(`La cuenta secundaria ${record.slot} se cerró (${signal || code}); se intentará reconectar en ${Math.round(delay / 1000)} segundos.`);
    const timer = setTimeout(() => {
      restartTimers.delete(id);
      const current = find(id);
      if (current && !children.has(id) && !stopping) launch(current);
    }, delay);
    timer.unref?.();
    restartTimers.set(id, timer);
  }

  function setControlSocket(sock) {
    controlSocket = sock || null;
    const ownId = sock?.user?.id || sock?.user?.jid || '';
    primaryNumber = cleanNumber(ownId.split('@')[0].split(':')[0]);
    if (controlSocket) {
      for (const id of pendingPairingCodes.keys()) void deliverPendingPairingCode(id);
    }
  }

  function start() {
    if (!load() || stopping) return false;
    for (const record of records) {
      if (!children.has(record.id)) launch(record);
    }
    return true;
  }

  function addAccount(value, requesterJid) {
    if (!load()) return { ok: false, message: 'El registro multi-cuenta no se puede leer; no cambié ninguna sesión.' };
    const phone = cleanNumber(value);
    if (!PHONE_PATTERN.test(phone)) return { ok: false, message: 'Escribe un número con código de país, de 8 a 15 dígitos.' };
    if (phone === primaryNumber || OWNERS.includes(phone)) return { ok: false, message: 'No agregues el número principal ni el número personal de un dueño como cuenta secundaria.' };
    if (records.some((record) => record.phone === phone)) return { ok: false, message: 'Ese número ya está registrado como cuenta secundaria.' };
    if (records.length >= MAX_SECONDARY_ACCOUNTS) return { ok: false, message: `El máximo es ${MAX_SECONDARY_ACCOUNTS} cuentas secundarias además de la principal.` };
    let id;
    do { id = randomBytes(4).toString('hex'); } while (records.some((record) => record.id === id));
    const usedSlots = new Set(records.map((record) => record.slot));
    const slot = Array.from({ length: MAX_SECONDARY_ACCOUNTS }, (_, index) => index + 1).find((number) => !usedSlots.has(number));
    const timestamp = now();
    const record = { id, slot, phone, status: 'pending', createdAt: timestamp, updatedAt: timestamp };
    records.push(record);
    try { save(); }
    catch (error) {
      records.pop();
      return { ok: false, message: `No pude guardar la cuenta: ${error.message}` };
    }
    if (!launch(record, requesterJid)) {
      const removed = removeRecord(id);
      return { ok: false, message: removed
        ? 'No pude iniciar el proceso de vinculación; se retiró el registro de la cuenta.'
        : 'No pude iniciar el proceso ni guardar el rollback; la cuenta queda registrada sin proceso. Revisa el registro y reinicia el bot.' };
    }
    return { ok: true, id, number: maskNumber(phone), message: `Inicié la vinculación de la cuenta ${slot} (${maskNumber(phone)}). Te enviaré el código temporal solo a este chat privado.` };
  }

  function listAccounts() {
    if (!load()) return { ok: false, message: 'No se pudo leer el registro multi-cuenta. Revisa data/multi-accounts.json; el bot no inició cuentas secundarias.' };
    return { ok: true, accounts: records.map(({ id, slot, phone, status, createdAt }) => ({ id, slot, number: maskNumber(phone), status, createdAt })) };
  }

  function status(id) {
    if (!load()) return { ok: false, message: 'No se pudo leer el registro multi-cuenta.' };
    const record = find(id);
    if (!record) return { ok: false, message: 'No existe una cuenta con ese número. Usa !cuentas para ver las cuentas conectadas.' };
    return { ok: true, account: { id: record.id, slot: record.slot, number: maskNumber(record.phone), status: record.status } };
  }

  function disconnect(id, requesterJid) {
    if (!load()) return { ok: false, message: 'No se pudo leer el registro multi-cuenta.' };
    const record = find(id);
    if (!record) return { ok: false, message: 'No existe una cuenta con ese número. Usa !cuentas para ver las cuentas conectadas.' };
    const child = children.get(record.id);
    if (!child || typeof child.send !== 'function') {
      return { ok: false, message: 'La cuenta no tiene un proceso activo. Reinicia el bot y vuelve a intentarlo cuando aparezca conectada.' };
    }
    if (requesterJid) requesters.set(record.id, requesterJid);
    const previousStatus = record.status;
    const previousUpdatedAt = record.updatedAt;
    record.status = 'disconnecting';
    record.updatedAt = now();
    try { save(); child.send({ type: 'logout', accountId: record.id }); }
    catch (error) {
      record.status = previousStatus;
      record.updatedAt = previousUpdatedAt;
      try { save(); } catch {}
      return { ok: false, message: `No pude solicitar la desconexión: ${error.message}` };
    }
    return { ok: true, message: `Solicité a WhatsApp cerrar y desvincular la cuenta ${record.slot}.` };
  }

  function reconnect(id, requesterJid) {
    if (!load()) return { ok: false, message: 'No se pudo leer el registro multi-cuenta.' };
    const record = find(id);
    if (!record) return { ok: false, message: 'No existe una cuenta con ese número. Usa !cuentas para ver las cuentas conectadas.' };
    if (children.has(record.id)) return { ok: false, message: 'El proceso de esa cuenta ya está activo.' };
    const timer = restartTimers.get(record.id);
    if (timer) clearTimeout(timer), restartTimers.delete(record.id);
    restartAttempts.set(record.id, 0);
    if (!launch(record, requesterJid)) return { ok: false, message: 'No pude iniciar la reconexión.' };
    return { ok: true, message: `Inicié la reconexión de la cuenta ${record.slot}.` };
  }

  function requestFreshPairingCode(id, requesterJid) {
    if (!load()) return { ok: false, message: 'No se pudo leer el registro multi-cuenta.' };
    const record = find(id);
    if (!record) return { ok: false, message: 'No existe una cuenta con ese número. Usa !cuentas para ver las cuentas conectadas.' };
    if (record.status !== 'pairing') {
      return { ok: false, message: record.status === 'online'
        ? `La cuenta ${record.slot} ya está conectada; no necesita un código de vinculación.`
        : `La cuenta ${record.slot} no está esperando un código (estado: ${record.status}). Espera a que aparezca “esperando código” en !cuentas.` };
    }
    const child = children.get(record.id);
    if (!child || typeof child.send !== 'function') {
      return { ok: false, message: `La cuenta ${record.slot} no tiene un proceso de vinculación activo. Usa !cuenta reconectar ${record.slot} y espera el nuevo código.` };
    }
    const lastRequest = pairingRefreshAt.get(record.id) || 0;
    const remaining = PAIRING_REFRESH_COOLDOWN_MS - (Date.now() - lastRequest);
    if (remaining > 0) return { ok: false, message: `Espera ${Math.ceil(remaining / 1000)} segundos antes de pedir otro código para la cuenta ${record.slot}.` };
    const jid = String(requesterJid || '');
    if (!/^(?:\d{8,15}@s\.whatsapp\.net|[\w.-]{6,80}@lid)$/.test(jid)) {
      return { ok: false, message: 'El código solo se puede solicitar desde el chat privado del dueño.' };
    }
    requesters.set(record.id, jid);
    const requestId = randomBytes(8).toString('hex');
    try {
      child.send({ type: 'refresh-pairing-code', accountId: record.id, requestId });
      pairingRefreshAt.set(record.id, Date.now());
      return { ok: true, message: `Solicité un código nuevo para la cuenta ${record.slot}. Cuando Baileys lo genere, enviaré el código y el QR original juntos al privado del dueño.` };
    } catch (error) {
      return { ok: false, message: `No pude solicitar un código nuevo para la cuenta ${record.slot}: ${error?.message || error}` };
    }
  }

  function runCommand(id, command, requesterJid) {
    if (!load()) return { ok: false, message: 'No se pudo leer el registro multi-cuenta.' };
    const record = find(id);
    if (!record) return { ok: false, message: 'No existe una cuenta con ese número. Usa !cuentas para ver las cuentas conectadas.' };
    const child = children.get(record.id);
    if (!child || record.status !== 'online' || typeof child.send !== 'function') {
      return { ok: false, message: 'La cuenta no está conectada. Revisa su estado con !cuenta estado <número>.' };
    }
    const jid = String(requesterJid || '');
    if (!/^(?:\d{8,15}@s\.whatsapp\.net|[\w.-]{6,80}@lid)$/.test(jid)) {
      return { ok: false, message: 'El control remoto solo se permite desde el chat privado del dueño.' };
    }
    const text = String(command || '').trim();
    if (text.length > 1000 || !/^![^\s]+(?:\s+[^\r\n]+)?$/.test(text)) {
      return { ok: false, message: 'Escribe un solo comando de WhatsApp en una línea; máximo 1000 caracteres.' };
    }
    try {
      child.send({
        type: 'run-command',
        accountId: record.id,
        requesterJid: jid,
        command: text,
        requestId: randomBytes(8).toString('hex'),
      });
      return { ok: true, message: `Envié ${text.split(/\s+/, 1)[0]} a la cuenta ${record.slot}; la respuesta llegará a este chat privado.` };
    } catch (error) {
      return { ok: false, message: `No pude enviar el comando a la cuenta ${record.slot}: ${error?.message || error}` };
    }
  }

  function stopAll() {
    stopping = true;
    for (const timer of restartTimers.values()) clearTimeout(timer);
    restartTimers.clear();
    for (const child of children.values()) {
      try { child.kill('SIGTERM'); } catch {}
    }
  }

  async function clearAllAccounts() {
    if (!load()) return { ok: false, message: 'El registro multi-cuenta está dañado; no borré las sesiones secundarias.' };
    stopping = true;
    for (const timer of restartTimers.values()) clearTimeout(timer);
    restartTimers.clear();
    const activeChildren = [...children.entries()];
    const logoutTimeoutMs = Number.isFinite(options.logoutTimeoutMs) ? Math.max(100, options.logoutTimeoutMs) : 8000;
    await Promise.all(activeChildren.map(([id, child]) => new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.off?.('exit', onExit);
        child.off?.('message', onMessage);
        resolve();
      };
      const onExit = () => finish();
      const onMessage = (message) => {
        if (message?.accountId === id && ['unlinked', 'logout-failed'].includes(message.type)) finish();
      };
      const timer = setTimeout(finish, logoutTimeoutMs);
      timer.unref?.();
      child.once?.('exit', onExit);
      child.on?.('message', onMessage);
      try { child.send({ type: 'logout', accountId: id, purge: true }); }
      catch { finish(); }
    })));
    for (const child of children.values()) {
      try { child.kill('SIGTERM'); } catch {}
    }
    children.clear();
    pendingPairingCodes.clear();
    pairingRefreshAt.clear();
    requesters.clear();
    restartAttempts.clear();
    records.splice(0, records.length);
    try {
      fs.rmSync(accountsDir, { recursive: true, force: true });
      fs.rmSync(registryFile, { force: true });
    } catch (error) {
      log.error(`No se pudieron borrar todos los archivos multi-cuenta: ${error.message}`);
      controlSocket = null;
      stopping = false;
      return { ok: false, accounts: activeChildren.length, message: error.message };
    }
    controlSocket = null;
    stopping = false;
    return { ok: true, accounts: activeChildren.length };
  }

  if (options.installExitHandler !== false && !process.env.BOT_MANAGED_ACCOUNT_ID) {
    process.once('exit', stopAll);
  }

  return {
    start,
    stopAll,
    setControlSocket,
    addAccount,
    listAccounts,
    status,
    disconnect,
    reconnect,
    requestFreshPairingCode,
    runCommand,
    clearAllAccounts,
    get isController() { return !process.env.BOT_MANAGED_ACCOUNT_ID; },
    get maxAccounts() { return MAX_SECONDARY_ACCOUNTS; },
  };
}

const multiAccountManager = createMultiAccountManager();

module.exports = {
  MAX_SECONDARY_ACCOUNTS,
  cleanNumber,
  maskNumber,
  validateRegistry,
  createMultiAccountManager,
  multiAccountManager,
};
