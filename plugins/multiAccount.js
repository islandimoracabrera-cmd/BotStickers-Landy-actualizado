'use strict';

const { multiAccountManager } = require('../utils/multiAccountManager');
const { isOwnerMessage } = require('../config/owner');
const logger = require('../utils/logger');

const DISCONNECT_TTL_MS = 2 * 60 * 1000;

function privateOwnerChat(message) {
  const jid = String(message?.key?.remoteJid || '');
  return (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid')) && !jid.endsWith('@g.us') ? jid : null;
}

function statusLabel(status) {
  return ({
    pending: 'iniciando',
    pairing: 'esperando código',
    online: 'conectada',
    offline: 'sin conexión',
    disconnecting: 'desconectando',
  })[status] || 'desconocido';
}

function createMultiAccountPlugin(manager = multiAccountManager) {
  const pendingDisconnects = new Map();

  function formatAccounts(result) {
    if (!result.ok) return result.message;
    if (!result.accounts.length) return 'No hay cuentas secundarias registradas. Usa !cuenta conectar <número con código de país> desde este chat privado.';
    const lines = result.accounts.map((account) => `• ${account.slot} — ${account.number} — ${statusLabel(account.status)}`);
    return `Cuentas secundarias (máximo ${manager.maxAccounts}):\n${lines.join('\n')}\n\nLas secundarias ejecutan comandos públicos y automatizaciones en grupos permitidos. El menú completo y la administración de cuentas solo están disponibles para el dueño desde la cuenta principal.`;
  }

  async function handler(message, _sock, reply, isGroup, body) {
    if (!manager.isController) {
      return reply('La administración de cuentas secundarias solo está disponible en la cuenta principal.');
    }
    const chatJid = privateOwnerChat(message);
    if (isGroup || !chatJid) return reply('Por seguridad, el gestor multi-cuenta solo funciona en el chat privado del dueño.');
    const senderJid = message?.key?.participant || chatJid;
    if (!isOwnerMessage(message?.key, senderJid)) return reply('Solo el dueño configurado puede administrar cuentas secundarias.');

    const remoteMatch = String(body || '').trim().match(/^!cuenta\s+([1-9]\d{0,2}|[a-f0-9]{8})\s+(![^\s]+(?:\s+[^\r\n]+)?)$/i);
    if (remoteMatch) {
      if (typeof manager.runCommand !== 'function') return reply('El control remoto no está disponible en esta instalación del gestor.');
      const result = manager.runCommand(remoteMatch[1].toLowerCase(), remoteMatch[2].trim(), chatJid);
      return reply(result.message);
    }

    const parts = String(body || '').trim().split(/\s+/);
    const command = parts[0]?.toLowerCase();
    const action = String(parts[1] || '').toLowerCase();
    const id = String(parts[2] || '').toLowerCase();
    const extra = String(parts[3] || '').toLowerCase();

    if (command === '!cuentas' || action === 'listar' || action === 'lista' || action === 'list') {
      if ((command === '!cuentas' && parts.length !== 1) || (command !== '!cuentas' && parts.length !== 2)) {
        return reply('Uso: !cuentas o !cuenta listar.');
      }
      return reply(formatAccounts(manager.listAccounts()));
    }

    if (action === 'conectar' || action === 'agregar') {
      const number = String(parts[2] || '');
      if (parts.length !== 3 || !/^\+?[\d\s().-]{8,20}$/.test(number)) {
        return reply('Uso: !cuenta conectar <número con código de país>. Ejemplo: !cuenta conectar +50212345678');
      }
      const result = manager.addAccount(number, chatJid);
      if (!result.ok) return reply(result.message);
      return reply(`${result.message}\nTe enviaré al privado un único mensaje con el código y el QR temporal. Úsalo inmediatamente en el teléfono de esa cuenta; no lo compartas ni lo pegues en un grupo.`);
    }

    if (action === 'estado' || action === 'status') {
      if (!id || parts.length !== 3) return reply(`Uso: !cuenta estado <número>. Usa !cuentas para ver las cuentas 1–${manager.maxAccounts}.`);
      const result = manager.status(id);
      return reply(result.ok
        ? `Cuenta ${result.account.slot} (${result.account.number}): ${statusLabel(result.account.status)}.`
        : result.message);
    }

    if (action === 'reconectar') {
      if (!id || parts.length !== 3) return reply(`Uso: !cuenta reconectar <número>. Usa !cuentas para ver las cuentas 1–${manager.maxAccounts}.`);
      const result = manager.reconnect(id, chatJid);
      return reply(result.message);
    }

    if (action === 'codigo' || action === 'código' || action === 'vincular') {
      if (!id || parts.length !== 3 || !/^[1-9]\d{0,2}$/.test(id) || Number(id) > manager.maxAccounts) {
        return reply(`Uso: !cuenta codigo <número del 1 al ${manager.maxAccounts}>. El código nuevo y el QR original se enviarán juntos al privado del dueño.`);
      }
      if (typeof manager.requestFreshPairingCode !== 'function') {
        return reply('La renovación del código no está disponible en esta instalación del gestor.');
      }
      const result = manager.requestFreshPairingCode(id, chatJid);
      return reply(result.message);
    }

    if (action === 'desconectar' || action === 'quitar') {
      if (!id || (parts.length !== 3 && !(parts.length === 4 && extra === 'confirmar'))) {
        return reply('Uso: !cuenta desconectar <número>, y luego confirma con !cuenta desconectar <número> confirmar.');
      }
      const key = `${chatJid}:${id}`;
      if (extra !== 'confirmar') {
        const previous = pendingDisconnects.get(key);
        if (previous?.timer) clearTimeout(previous.timer);
        const pending = { expiresAt: Date.now() + DISCONNECT_TTL_MS, timer: null };
        pending.timer = setTimeout(() => pendingDisconnects.delete(key), DISCONNECT_TTL_MS);
        pending.timer.unref?.();
        pendingDisconnects.set(key, pending);
        const account = manager.status(id);
        const slot = account.ok ? account.account.slot : id;
        return reply(`Vas a cerrar la sesión de WhatsApp de la cuenta ${slot} y borrar sus credenciales locales. Para seguir, responde exactamente: !cuenta desconectar ${slot} confirmar. Tienes 2 minutos; puedes cancelar con !cuenta cancelar.`);
      }
      const pending = pendingDisconnects.get(key);
      pendingDisconnects.delete(key);
      if (pending?.timer) clearTimeout(pending.timer);
      if (!pending || pending.expiresAt < Date.now()) return reply('No hay confirmación vigente. No se desconectó ninguna cuenta; inicia el proceso otra vez.');
      const result = manager.disconnect(id, chatJid);
      if (!result.ok) return reply(result.message);
      return reply(`${result.message} Te avisaré cuando WhatsApp confirme el cierre.`);
    }

    if (action === 'cancelar') {
      if (parts.length !== 2) return reply('Uso: !cuenta cancelar.');
      let cancelled = 0;
      for (const [key, pending] of pendingDisconnects.entries()) {
        if (!key.startsWith(`${chatJid}:`)) continue;
        if (pending.timer) clearTimeout(pending.timer);
        pendingDisconnects.delete(key);
        cancelled += 1;
      }
      return reply(cancelled ? 'Confirmación cancelada. No se desconectó ninguna cuenta.' : 'No hay una confirmación pendiente.');
    }

    logger.info('Se solicitó ayuda del gestor multi-cuenta.');
    return reply(`Gestor multi-cuenta (solo dueño, chat privado):\n!cuentas — ver cuentas secundarias numeradas del 1 al ${manager.maxAccounts}.\n!cuenta conectar <número> — vincular otra cuenta propia.\n!cuenta codigo <número> — solicitar un código de vinculación nuevo; el código y el QR original se entregan juntos por privado. Solo para cuentas esperando código.\n!cuenta estado <número> — consultar conexión.\n!cuenta reconectar <número> — reiniciar esa sesión.\n!cuenta desconectar <número> — solicitar confirmación antes de cerrar sesión.\n!cuenta <número> <comando> — pedir a esa secundaria que ejecute un comando; la respuesta llega a este chat privado. Ejemplo: !cuenta 1 !listagrupos.\n\nEl control remoto no puede gestionar cuentas, usar !bh ni acceder a los canales. Los comandos de dueño remotos son consultas sin argumentos; los comandos públicos se ejecutan en privado.\n\nEl dueño configurado también puede usar cualquier cuenta secundaria directamente (hablándole por privado o en los grupos permitidos) con todos los permisos de dueño, salvo estos comandos de administración multi-cuenta.`);
  }

  return { command: '!cuentas', aliases: ['!cuenta'], ownerOnly: true, handler };
}

module.exports = { ...createMultiAccountPlugin(), createMultiAccountPlugin };
