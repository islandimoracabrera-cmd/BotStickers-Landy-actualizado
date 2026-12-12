'use strict';

const crypto = require('node:crypto');

const DEFAULT_TTL_MS = 2 * 60 * 1000;

function createGroupActionConfirmationService(options = {}) {
  const pending = new Map();
  const now = options.now || Date.now;
  const schedule = options.setTimeout || setTimeout;
  const cancelTimer = options.clearTimeout || clearTimeout;
  const tokenFactory = options.tokenFactory || (() => crypto.randomBytes(3).toString('hex').toUpperCase());
  const ttlMs = Number.isSafeInteger(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TTL_MS;

  function keyFor(groupJid, actorJid) {
    return `${groupJid}\u0000${actorJid}`;
  }

  function remove(key, entry = pending.get(key)) {
    if (!entry) return false;
    if (entry.timer) cancelTimer(entry.timer);
    if (pending.get(key) === entry) pending.delete(key);
    return true;
  }

  function request({ groupJid, actorJid, action, target = '', description = '', execute } = {}) {
    if (typeof groupJid !== 'string' || !groupJid.endsWith('@g.us')) {
      return { ok: false, message: 'La confirmación solo se puede iniciar dentro del grupo afectado.' };
    }
    if (typeof actorJid !== 'string' || !actorJid || typeof execute !== 'function' || !action) {
      return { ok: false, message: 'No pude preparar una confirmación válida.' };
    }

    const key = keyFor(groupJid, actorJid);
    remove(key);
    let code;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = String(tokenFactory()).toUpperCase();
      if (/^[A-F0-9]{6}$/.test(candidate)
          && ![...pending.values()].some((entry) => entry.code === candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) return { ok: false, message: 'No pude generar el código de confirmación. Inténtalo de nuevo.' };

    const entry = {
      groupJid,
      actorJid,
      action: String(action),
      target: String(target),
      description: String(description),
      code,
      execute,
      expiresAt: now() + ttlMs,
      timer: null,
    };
    pending.set(key, entry);
    entry.timer = schedule(() => {
      if (pending.get(key) === entry) pending.delete(key);
    }, ttlMs);
    entry.timer?.unref?.();

    return { ok: true, code, expiresAt: entry.expiresAt, action: entry.action, target: entry.target };
  }

  async function confirm(groupJid, actorJid, rawCode, context) {
    if (typeof groupJid !== 'string' || typeof actorJid !== 'string' || !actorJid) {
      return { ok: false, reason: 'scope', message: 'No hay una confirmación pendiente para este usuario y grupo.' };
    }
    const key = keyFor(groupJid, actorJid);
    const entry = pending.get(key);
    if (!entry) return { ok: false, reason: 'missing', message: 'No hay una confirmación pendiente en este grupo.' };
    if (now() >= entry.expiresAt) {
      remove(key, entry);
      return { ok: false, reason: 'expired', message: 'El código venció. Vuelve a iniciar la operación si todavía la necesitas.' };
    }

    const code = String(rawCode || '').trim().toUpperCase();
    const expected = Buffer.from(entry.code);
    const actual = Buffer.from(code);
    if (actual.length !== expected.length || !/^[A-F0-9]{6}$/.test(code)
        || !crypto.timingSafeEqual(actual, expected)) {
      return { ok: false, reason: 'invalid', message: 'El código no coincide. La operación sigue pendiente hasta que venza o la canceles.' };
    }

    remove(key, entry);
    try {
      const result = await entry.execute(context, {
        action: entry.action,
        target: entry.target,
        description: entry.description,
      });
      return { ok: true, action: entry.action, target: entry.target, message: result || 'Operación confirmada.' };
    } catch (error) {
      return { ok: false, reason: 'execution', action: entry.action, target: entry.target, error,
        message: 'La confirmación se consumió, pero no se pudo completar la operación. Revisa los permisos del grupo e inténtalo desde el principio.' };
    }
  }

  function cancel(groupJid, actorJid) {
    if (typeof groupJid !== 'string' || typeof actorJid !== 'string' || !actorJid) return false;
    return remove(keyFor(groupJid, actorJid));
  }

  function dispose() {
    for (const [key, entry] of pending) remove(key, entry);
  }

  return { request, confirm, cancel, dispose, pendingCount: () => pending.size };
}

const groupActionConfirmations = createGroupActionConfirmationService();

module.exports = { createGroupActionConfirmationService, groupActionConfirmations, DEFAULT_TTL_MS };
