const fs = require('fs');
const path = require('path');

const OWNERS_FILE = path.join(__dirname, 'owners.json');

const cleanNumber = (n) => String(n || '').replace(/\D/g, '');

function loadSaved(file = OWNERS_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error(`No se pudo leer la lista de dueños (${error.message}).`, { cause: error });
  }
  let list;
  try { list = JSON.parse(raw); }
  catch (error) { throw new Error(`El archivo de dueños no contiene JSON válido (${error.message}).`, { cause: error }); }
  if (!Array.isArray(list)) throw new TypeError('El archivo de dueños debe contener una lista de números.');
  const numbers = list.map(cleanNumber);
  if (numbers.some((number) => number.length < 8 || number.length > 15)) {
    throw new TypeError('El archivo de dueños contiene un número inválido.');
  }
  return [...new Set(numbers)];
}

const saved = loadSaved();
const OWNERS = [...new Set([
  ...saved,
  ...String(process.env.OWNER_NUMBERS || '').split(',').map(cleanNumber).filter(Boolean),
])];

function addOwner(number) {
  const n = cleanNumber(number);
  if (!n || saved.includes(n)) return;
  const next = [...saved, n];
  const tempFile = `${OWNERS_FILE}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tempFile, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tempFile, OWNERS_FILE);
  } catch (error) {
    try { fs.unlinkSync(tempFile); } catch {}
    throw error;
  }
  saved.push(n);
  if (!OWNERS.includes(n)) OWNERS.push(n);
}

function isOwner(senderId) {
  const normalized = cleanNumber(String(senderId || '').split('@')[0].split(':')[0]);
  return !!normalized && OWNERS.includes(normalized);
}

const AUTH_DIR = path.join(__dirname, '..', 'baileys_auth_info');

/** Número real detrás de un LID (WhatsApp oculta el número), según el mapeo que guarda Baileys. */
function phoneFromLid(jid, authDir = AUTH_DIR) {
  const s = String(jid || '');
  if (!s.endsWith('@lid')) return null;
  const lid = cleanNumber(s.split('@')[0].split(':')[0]);
  if (!lid) return null;
  try {
    return cleanNumber(JSON.parse(fs.readFileSync(path.join(authDir, `lid-mapping-${lid}_reverse.json`), 'utf8')));
  } catch {
    return null;
  }
}

/**
 * ¿El mensaje es de un dueño? Revisa el remitente, su JID alterno (número real cuando
 * WhatsApp manda un LID) y, si hace falta, el mapeo LID → número de la sesión.
 */
function isOwnerMessage(key, senderId, authDir = AUTH_DIR) {
  const candidates = [
    senderId,
    key?.participantAlt,
    key?.participantPn,
    key?.participantLid,
    key?.remoteJidAlt,
    key?.remoteJidPn,
    key?.remoteJidLid,
    key?.senderPn,
    key?.senderLid,
    phoneFromLid(senderId, authDir),
    phoneFromLid(key?.participantLid, authDir),
    phoneFromLid(key?.remoteJidLid, authDir),
  ];
  return candidates.some((c) => c && isOwner(c));
}

module.exports = { OWNERS, isOwner, isOwnerMessage, addOwner, loadSaved };
