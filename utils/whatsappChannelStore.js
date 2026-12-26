'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

const COOLDOWN_MS = 24 * 60 * 60 * 1000;

function defaultState() {
  return { version: 1, channels: [], activeJid: null, lastSentBy: {} };
}

function safeJid(value) {
  const jid = String(value || '').trim();
  if (!/^\d{3,}@newsletter$/.test(jid)) throw new TypeError('El identificador del canal no es válido.');
  return jid;
}

function atomicWrite(file, content) {
  const temporary = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
    if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
}

function createWhatsAppChannelStore(options = {}) {
  const rootDir = path.resolve(options.rootDir || path.join(__dirname, '..'));
  const dataDir = path.join(rootDir, 'data', 'whatsapp-channels');
  const stateFile = path.join(dataDir, 'state.json');
  const archiveDir = path.join(dataDir, 'archive');
  const now = options.now || (() => Date.now());

  function load() {
    let raw;
    try { raw = fs.readFileSync(stateFile, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return defaultState();
      throw error;
    }
    const state = JSON.parse(raw);
    if (!state || state.version !== 1 || !Array.isArray(state.channels) || !state.lastSentBy || typeof state.lastSentBy !== 'object') {
      throw new TypeError('El registro de canales está dañado; no se modificó.');
    }
    const channels = state.channels.map((entry) => {
      if (!entry || typeof entry !== 'object') throw new TypeError('El registro contiene un canal inválido.');
      return {
        jid: safeJid(entry.jid),
        name: typeof entry.name === 'string' ? entry.name.slice(0, 120) : '',
        role: typeof entry.role === 'string' ? entry.role.toUpperCase() : '',
        invite: typeof entry.invite === 'string' ? entry.invite.slice(0, 300) : '',
        registeredAt: Number.isFinite(entry.registeredAt) ? entry.registeredAt : 0,
      };
    });
    const lastSentBy = {};
    const currentTime = now();
    for (const [sender, timestamp] of Object.entries(state.lastSentBy)) {
      if (typeof sender === 'string' && Number.isFinite(timestamp) && timestamp >= 0 && currentTime - timestamp < COOLDOWN_MS) {
        lastSentBy[sender] = timestamp;
      }
    }
    return {
      version: 1,
      channels,
      activeJid: state.activeJid == null ? null : safeJid(state.activeJid),
      lastSentBy,
    };
  }

  function save(state) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(dataDir, 0o700);
    atomicWrite(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  }

  function list() {
    return load().channels.map((channel) => ({ ...channel }));
  }

  function register(channel) {
    const state = load();
    const jid = safeJid(channel?.jid);
    const entry = {
      jid,
      name: String(channel?.name || '').trim().slice(0, 120),
      role: String(channel?.role || '').trim().toUpperCase(),
      invite: String(channel?.invite || '').trim().slice(0, 300),
      registeredAt: now(),
    };
    const existing = state.channels.findIndex((item) => item.jid === jid);
    if (existing >= 0) state.channels[existing] = entry;
    else state.channels.push(entry);
    save(state);
    return { ...entry };
  }

  function activate(index) {
    if (!Number.isInteger(index) || index < 1) return { ok: false, message: 'Escribe un número de canal válido.' };
    const state = load();
    const channel = state.channels[index - 1];
    if (!channel) return { ok: false, message: 'No hay un canal registrado con ese número. Usa !cns para ver la lista.' };
    state.activeJid = channel.jid;
    save(state);
    return { ok: true, channel: { ...channel } };
  }

  function activateJid(jid) {
    const state = load();
    const channel = state.channels.find((item) => item.jid === safeJid(jid));
    if (!channel) return { ok: false, message: 'Ese canal ya no está registrado. Usa !cns para ver la lista.' };
    state.activeJid = channel.jid;
    save(state);
    return { ok: true, channel: { ...channel } };
  }

  function deactivate() {
    const state = load();
    state.activeJid = null;
    save(state);
  }

  function active() {
    const state = load();
    return state.channels.find((channel) => channel.jid === state.activeJid) || null;
  }

  function lastSentAt(sender) {
    return load().lastSentBy[String(sender || '')] || 0;
  }

  function remainingMs(sender, at = now()) {
    const sentAt = lastSentAt(sender);
    if (!sentAt) return 0;
    return Math.max(0, sentAt + COOLDOWN_MS - at);
  }

  function reserveSender(sender, at = now()) {
    const key = String(sender || '');
    if (!key) return { ok: false, remainingMs: 0 };
    const state = load();
    const sentAt = state.lastSentBy[key] || 0;
    const remaining = sentAt ? Math.max(0, sentAt + COOLDOWN_MS - at) : 0;
    if (remaining > 0) return { ok: false, remainingMs: remaining };
    state.lastSentBy[key] = at;
    save(state);
    return { ok: true, reservedAt: at };
  }

  function savePublication(publication) {
    const state = load();
    const id = `${now().toString(36)}-${randomBytes(6).toString('hex')}`;
    fs.mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(archiveDir, 0o700);
    const record = {
      id,
      createdAt: now(),
      status: 'pending',
      channelJid: safeJid(publication.channelJid),
      sender: String(publication.sender || ''),
      chatJid: String(publication.chatJid || ''),
      command: '!cn',
      text: String(publication.text || ''),
      mediaType: String(publication.mediaType || ''),
      mediaFile: null,
      messageId: null,
      error: null,
    };
    if (publication.mediaBuffer) {
      if (!Buffer.isBuffer(publication.mediaBuffer)) throw new TypeError('El contenido multimedia no es válido.');
      const ext = String(publication.mediaExt || '.bin').replace(/[^.a-zA-Z0-9]/g, '').slice(0, 12) || '.bin';
      const mediaName = `${id}${ext.startsWith('.') ? ext : `.${ext}`}`;
      fs.writeFileSync(path.join(archiveDir, mediaName), publication.mediaBuffer, { flag: 'wx', mode: 0o600 });
      record.mediaFile = mediaName;
    }
    try {
      atomicWrite(path.join(archiveDir, `${id}.json`), `${JSON.stringify(record, null, 2)}\n`);
    } catch (error) {
      if (record.mediaFile) try { fs.unlinkSync(path.join(archiveDir, record.mediaFile)); } catch {}
      throw error;
    }
    return { ...record };
  }

  function finishPublication(id, result = {}) {
    const recordFile = path.join(archiveDir, `${path.basename(String(id || ''))}.json`);
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
    record.status = result.ok ? 'sent' : 'failed';
    record.completedAt = now();
    record.messageId = typeof result.messageId === 'string' ? result.messageId.slice(0, 200) : null;
    record.error = result.ok ? null : String(result.error || 'No se pudo publicar.').slice(0, 500);
    atomicWrite(recordFile, `${JSON.stringify(record, null, 2)}\n`);
    if (result.ok && record.sender) {
      const state = load();
      state.lastSentBy[record.sender] = now();
      save(state);
    }
    return { ...record };
  }

  function clearAll() {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  return {
    rootDir,
    dataDir,
    archiveDir,
    list,
    register,
    activate,
    activateJid,
    deactivate,
    active,
    lastSentAt,
    remainingMs,
    reserveSender,
    savePublication,
    finishPublication,
    clearAll,
  };
}

module.exports = { COOLDOWN_MS, safeJid, createWhatsAppChannelStore };
