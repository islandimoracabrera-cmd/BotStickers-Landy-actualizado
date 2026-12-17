const logger = require('../utils/logger');
const { getSetting, setSetting, allowGroup, removeGroup } = require('../config/settings');
const { suppressGroupAction, clearSuppressedGroupAction } = require('../utils/groupActionSuppression');
const { sendReaction, unwrapMessage } = require('../utils/common');
const { normalizeJid } = require('../utils/jid');
const { groupActionConfirmations } = require('../utils/groupActionConfirmation');
const { multiAccountManager } = require('../utils/multiAccountManager');
const { botDataPurger } = require('../utils/botDataPurge');

const pendingLimitConfirmation = new Map();
const pendingHistoryClear = new Map();
const HISTORY_CLEAR_CONFIRMATION_TTL_MS = 2 * 60 * 1000;
const HISTORY_CLEAR_GROUP_DELAY_MS = 200;
const LIMIT_WARNING = '⚠️ Desactivar el límite permite que el bot envíe mensajes sin el tope antispam. El spam puede provocar restricciones o el baneo de la cuenta de WhatsApp. Esta acción queda bajo la responsabilidad del dueño.\n\n¿Seguro que quieres desactivar el limitador? Responde exactamente: !límites no / !límites si';

function idsOf(value) {
  if (typeof value === 'string') return [value].map(normalizeJid);
  return ['id', 'jid', 'lid', 'phoneNumber', 'pn'].map((key) => value?.[key])
    .filter((jid) => typeof jid === 'string' && jid.includes('@')).map(normalizeJid);
}

function participantFor(metadata, jid) {
  const targetIds = new Set(idsOf(jid));
  return (metadata?.participants || []).find((participant) => idsOf(participant).some((id) => targetIds.has(id)));
}

function hasSuccessfulParticipantsUpdate(results, target) {
  if (!Array.isArray(results) || results.length !== 1 || !target) return false;
  if (!Object.prototype.hasOwnProperty.call(results, 0) || String(results[0]?.status) !== '200') return false;
  const targetIds = new Set(idsOf(target));
  return idsOf(results[0]).some((jid) => targetIds.has(jid));
}

function actorIds(message) {
  const key = message?.key || {};
  return [...new Set([key.participant, key.participantAlt, key.participantPn, key.participantLid]
    .filter(Boolean).map(normalizeJid))];
}

function botIds(sock) {
  return [...new Set([sock?.user?.id, sock?.user?.lid, sock?.user?.jid].filter(Boolean).map(normalizeJid))];
}

async function groupPermissions(sock, jid, message) {
  if (typeof sock.groupMetadata !== 'function') return { ok: false, reason: 'metadata' };
  let metadata;
  try { metadata = await sock.groupMetadata(jid); } catch { return { ok: false, reason: 'metadata' }; }
  if (!metadata) return { ok: false, reason: 'metadata' };
  const sender = new Set(actorIds(message));
  const bot = new Set(botIds(sock));
  const admins = (metadata.participants || []).filter((participant) => participant?.admin);
  const actorAdmin = admins.some((participant) => idsOf(participant).some((id) => sender.has(id)));
  const botAdmin = admins.some((participant) => idsOf(participant).some((id) => bot.has(id)));
  return { ok: true, metadata, actorAdmin, botAdmin };
}

function confirmationText(request) {
  return `Acción preparada: ${request.description || request.action}${request.target ? `\nObjetivo: ${request.target}` : ''}\n\nPara ejecutarla, escribe !confirmar ${request.code} en este grupo dentro de 2 minutos. Solo quien inició la acción puede confirmarla. Usa !cancelarconfirmacion para cancelarla.`;
}

async function prepareGroupAction(sock, reply, message, isGroup, action, target, description, execute) {
  if (!isGroup) return reply(`${action} solo funciona dentro del grupo afectado.`);
  const jid = message.key.remoteJid;
  const permission = await groupPermissions(sock, jid, message);
  if (!permission.ok) return reply('No pude consultar los administradores del grupo. No se preparó ninguna acción.');
  if (!permission.actorAdmin) return reply('Solo un administrador del grupo puede preparar esta acción.');
  if (!permission.botAdmin) return reply('El bot debe ser administrador del grupo para ejecutar esta acción.');
  const actorJid = actorIds(message)[0];
  const request = groupActionConfirmations.request({
    groupJid: jid, actorJid, action, target, description,
    execute: async (context, pending) => {
      const latest = await groupPermissions(context.sock, jid, context.message);
      if (!latest.ok) throw new Error('No se pudieron consultar los permisos actuales del grupo.');
      if (!latest.actorAdmin) throw new Error('Quien inició la acción ya no es administrador del grupo.');
      if (!latest.botAdmin) throw new Error('El bot ya no es administrador del grupo.');
      return execute(context, pending, latest.metadata);
    },
  });
  if (!request.ok) return reply(request.message);
  return reply(confirmationText({ ...request, description, target }));
}

function participatingGroupIds(groups) {
  return [...new Set(Object.entries(groups || {})
    .map(([jid, group]) => group?.id || jid)
    .filter((jid) => typeof jid === 'string' && jid.endsWith('@g.us')))]
    .sort();
}

async function clearAllGroupHistory(message, sock, reply, arg) {
  const chat = message.key.remoteJid || '';
  if (chat.endsWith('@g.us')) {
    return reply('Por seguridad, usa !bh desde el chat privado del bot; no se ejecuta desde un grupo.');
  }
  if (!multiAccountManager.isController) {
    return reply('!bh solo puede borrar todas las cuentas desde la cuenta principal.');
  }
  const ownerKey = message.key.participant || chat;
  if (!arg) {
    let groupIds = [];
    let groupLookupFailed = false;
    try {
      groupIds = participatingGroupIds(await sock.groupFetchAllParticipating());
    } catch (error) {
      groupLookupFailed = true;
      logger.warn(`!bh no pudo consultar los grupos: ${error?.stack || error}`);
    }
    const accounts = multiAccountManager.listAccounts();
    const accountCount = accounts.ok ? accounts.accounts.length : 'cantidad desconocida';
    const previous = pendingHistoryClear.get(ownerKey);
    if (previous?.timer) clearTimeout(previous.timer);
    const pending = { groupIds, groupLookupFailed, expiresAt: Date.now() + HISTORY_CLEAR_CONFIRMATION_TTL_MS, timer: null };
    pending.timer = setTimeout(() => pendingHistoryClear.delete(ownerKey), HISTORY_CLEAR_CONFIRMATION_TTL_MS);
    pending.timer.unref?.();
    pendingHistoryClear.set(ownerKey, pending);
    return reply(`⚠️ BORRADO TOTAL: vaciará el historial local e intentará sacar la cuenta principal de ${groupLookupFailed ? 'los grupos que se puedan consultar' : `${groupIds.length} grupos`}; cerrará y borrará las credenciales de la cuenta principal y de ${accountCount} cuentas secundarias; y eliminará los datos, publicaciones, temporales, logs, número del dueño, ajustes y licencia locales. ${groupLookupFailed ? 'No pude enumerar todos los grupos; algunos podrían quedar sin limpiar o sin abandonar. ' : ''}WhatsApp/Baileys no ofrece un listado completo de chats privados para borrarlos uno por uno; no borra mensajes de los teléfonos de los demás integrantes. Al terminar habrá que configurar el dueño y la vigencia y volver a vincular la cuenta principal. Si WhatsApp no confirma algún cierre, quita manualmente ese dispositivo desde WhatsApp. Para confirmar, escribe exactamente !bh si en este chat privado dentro de 2 minutos; para cancelar, escribe !bh no. No se borró nada todavía.`);
  }

  if (arg === 'no') {
    const pending = pendingHistoryClear.get(ownerKey);
    pendingHistoryClear.delete(ownerKey);
    if (pending?.timer) clearTimeout(pending.timer);
    return reply(pending && pending.expiresAt >= Date.now()
      ? 'Operación cancelada. No se borró ningún dato ni sesión.'
      : 'No hay una confirmación vigente. No se borró ningún dato ni sesión.');
  }
  if (arg !== 'si') return reply('Uso: !bh para preparar el borrado total, !bh si para confirmar o !bh no para cancelar.');
  const pending = pendingHistoryClear.get(ownerKey);
  pendingHistoryClear.delete(ownerKey);
  if (pending?.timer) clearTimeout(pending.timer);
  if (!pending || pending.expiresAt < Date.now()) {
    return reply('No hay una confirmación vigente. Escribe !bh para preparar una nueva operación.');
  }

  try { await sock.prepareForDataPurge?.(); }
  catch (error) { logger.warn(`!bh no pudo detener la persistencia de la sesión: ${error?.message || error}`); }

  let succeeded = 0;
  let groupsLeft = 0;
  for (const jid of pending.groupIds) {
    try {
      if (typeof sock.chatModify !== 'function') throw new Error('Baileys no ofrece chatModify para vaciar el historial.');
      await sock.chatModify({ clear: true, lastMessages: [] }, jid);
      succeeded++;
    } catch (error) {
      logger.warn(`!bh no pudo vaciar el historial de ${jid}: ${error?.message || error}`);
    }
    try {
      const ownJid = sock?.user?.id || sock?.user?.jid || sock?.user?.lid;
      if (!ownJid || typeof sock.groupLeave !== 'function') throw new Error('Baileys no ofrece groupLeave para esta sesión.');
      suppressGroupAction(jid, ownJid, 'remove');
      await sock.groupLeave(jid);
      groupsLeft++;
    } catch (error) {
      logger.warn(`!bh no pudo abandonar el grupo ${jid}: ${error?.message || error}`);
    }
    if (jid !== pending.groupIds.at(-1)) {
      await new Promise((resolve) => setTimeout(resolve, HISTORY_CLEAR_GROUP_DELAY_MS));
    }
  }
  const accountPurge = await multiAccountManager.clearAllAccounts();
  logger.disableFileLogging?.();
  const localPurge = botDataPurger.clearLocalData();
  const groupsComplete = !pending.groupLookupFailed
    && succeeded === pending.groupIds.length
    && groupsLeft === pending.groupIds.length;
  const complete = groupsComplete && accountPurge.ok && localPurge.ok;
  const problems = [
    ...(!accountPurge.ok ? [`cuentas: ${accountPurge.message || 'no se pudo confirmar la limpieza'}`] : []),
    ...(localPurge.errors || []),
    ...(!groupsComplete ? [`historiales limpiados: ${succeeded}/${pending.groupIds.length}; grupos abandonados: ${groupsLeft}/${pending.groupIds.length}`] : []),
    ...(pending.groupLookupFailed ? ['no se pudieron enumerar todos los grupos'] : []),
  ];
  await reply(`${complete ? '✅' : '⚠️'} !bh terminó. Se limpiaron ${succeeded}/${pending.groupIds.length} historiales locales de grupo y se abandonaron ${groupsLeft}/${pending.groupIds.length} grupos; se intentó borrar los datos, credenciales, ajustes, licencia y cerrar las cuentas vinculadas. ${problems.length ? `Revisa: ${problems.join('; ')}. ` : ''}La cuenta principal se desconectará y no se reconectará automáticamente; para usar el bot otra vez, reinícialo, configura dueño/vigencia y vuelve a vincular. No se borran mensajes de los teléfonos de otros integrantes ni se pueden enumerar aquí todos los chats privados.`);
  await sendReaction(sock, message, complete ? '😀' : '😔');
  if (typeof sock.logout === 'function') {
    const timeout = setTimeout(() => {
      logger.warn('!bh agotó el tiempo de espera al cerrar la cuenta principal; se cerrará la conexión local.');
      try { void sock.end?.(new Error('Credenciales eliminadas por !bh')); } catch {}
      sock.finishDataPurge?.();
    }, 10000);
    timeout.unref?.();
    const timer = setTimeout(() => {
      Promise.resolve().then(() => sock.logout('Borrado total confirmado por el dueño del bot'))
        .then(() => { clearTimeout(timeout); sock.finishDataPurge?.(); })
        .catch((error) => {
          clearTimeout(timeout);
          logger.warn(`!bh no pudo cerrar remotamente la cuenta principal: ${error?.message || error}`);
          try { void sock.end?.(new Error('Credenciales eliminadas por !bh')); } catch {}
          sock.finishDataPurge?.();
        });
    }, 500);
    timer.unref?.();
  } else {
    try { void sock.end?.(new Error('Credenciales eliminadas por !bh')); } catch {}
    sock.finishDataPurge?.();
  }
}

const OPTIONS = {
  '!grupos': {
    key: 'groups',
    on: 'Listo, el bot ya funciona en grupos.',
    off: 'Listo, el bot ya no funciona en grupos. Tú lo puedes seguir usando.',
    status: (on) => `El bot ${on ? 'funciona' : 'no funciona'} en grupos.`,
  },
  '!privado': {
    key: 'private',
    on: 'Listo, el bot ya funciona en chats privados.',
    off: 'Listo, el bot ya no funciona en chats privados. Tú lo puedes seguir usando.',
    status: (on) => `El bot ${on ? 'funciona' : 'no funciona'} en chats privados.`,
  },
  '!limite': {
    key: 'rateLimit',
    on: 'Listo, el límite de comandos está activado.',
    off: 'Listo, quité el límite de comandos. Ahora todos pueden usar el bot sin esperar. Actívalo otra vez con "!limite on".',
    status: (on) => `El límite de comandos está ${on ? 'activado' : 'desactivado'}.`,
  },
};

async function fetchGroups(sock) {
  const all = Object.values(await sock.groupFetchAllParticipating());
  return all
    .map((g) => ({ id: g.id, name: g.subject || 'Sin nombre' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) || a.id.localeCompare(b.id));
}

async function listGroups(sock, reply) {
  const groups = await fetchGroups(sock);
  if (!groups.length) return reply('El bot no está en ningún grupo.');
  const allowed = getSetting('allowedGroups');
  const globallyEnabled = getSetting('groups') !== false;
  const lines = groups.map((g, i) => {
    const active = globallyEnabled && allowed.includes(g.id);
    const status = active ? ' ✅' : globallyEnabled ? ' (no autorizado)' : ' (pausado globalmente)';
    return `${i + 1}. ${g.name}${status}`;
  });
  const footer = globallyEnabled
    ? '✅ = autorizado y activo. Usa "!permitir <número>" para habilitar un grupo o "!quitar <número>" para deshabilitarlo.'
    : 'El bot está pausado globalmente en grupos. Usa "!grupos on" para reactivarlo; después solo funcionarán los grupos autorizados.';
  return reply(`Grupos donde está el bot:\n${lines.join('\n')}\n\n${footer}`);
}

async function pickGroup(sock, reply, message, isGroup, arg, cmd) {
  if (!arg) {
    if (!isGroup) {
      await reply(`Escribe el número del grupo, por ejemplo "${cmd} 1". Usa "!listagrupos" para ver la lista.`);
      return null;
    }
    const id = message.key.remoteJid;
    const found = (await fetchGroups(sock)).find((g) => g.id === id);
    return found || { id, name: 'este grupo' };
  }
  const n = Number(arg);
  const groups = await fetchGroups(sock);
  if (!Number.isInteger(n) || n < 1 || n > groups.length) {
    await reply('No hay un grupo con ese número. Usa "!listagrupos" para ver la lista.');
    return null;
  }
  return groups[n - 1];
}

async function permit(sock, reply, message, isGroup, arg) {
  const group = await pickGroup(sock, reply, message, isGroup, arg, '!permitir');
  if (!group) return;
  const first = !getSetting('allowedGroups').length;
  if (!allowGroup(group.id)) return reply(`"${group.name}" ya estaba autorizado.`);
  return reply(first
    ? `Listo, ahora el bot solo funciona en "${group.name}". En los otros grupos no autorizados no responderá.`
    : `Listo, el bot también funciona en "${group.name}".`);
}

async function remove(sock, reply, message, isGroup, arg) {
  const group = await pickGroup(sock, reply, message, isGroup, arg, '!quitar');
  if (!group) return;
  if (!removeGroup(group.id)) return reply(`"${group.name}" no estaba en los grupos autorizados.`);
  return reply(getSetting('allowedGroups').length
    ? `Listo, el bot ya no funcionará en "${group.name}".`
    : `Listo, quité "${group.name}". Ya no hay grupos autorizados.`);
}

async function removeMember(sock, reply, message, isGroup, body) {
  const cmd = '!sacar';
  if (!isGroup) return reply(`${cmd} solo funciona dentro del grupo afectado.`);
  const target = mentionedTarget(message, body, cmd);
  if (!target) return reply('Uso: !sacar @usuario o !sacar <número con código de país>.');
  const permission = await groupPermissions(sock, message.key.remoteJid, message);
  if (!permission.ok) return reply('No pude consultar los administradores del grupo. No se preparó ninguna acción.');
  const member = participantFor(permission.metadata, target);
  if (!member) return reply('Ese integrante no aparece en la lista actual del grupo. No se preparó ninguna acción.');
  const targetJid = member.id || member.jid || member.lid || target;
  if (botIds(sock).includes(normalizeJid(targetJid))) return reply('No puedes usar !sacar para retirar la cuenta del bot.');
  return prepareGroupAction(sock, reply, message, isGroup, cmd, targetJid, 'Retirar al integrante indicado del grupo', async ({ sock: currentSock }, pending, latest) => {
    const currentMember = participantFor(latest, pending.target);
    if (!currentMember) throw new Error('La persona ya no aparece en el grupo.');
    const currentTarget = currentMember.id || currentMember.jid || currentMember.lid || pending.target;
    if (botIds(currentSock).includes(normalizeJid(currentTarget))) throw new Error('No puedes retirar la cuenta del bot.');
    suppressGroupAction(message.key.remoteJid, currentTarget, 'remove');
    try {
      const results = await currentSock.groupParticipantsUpdate(message.key.remoteJid, [currentTarget], 'remove');
      if (!hasSuccessfulParticipantsUpdate(results, currentMember)) {
        throw new Error('WhatsApp rechazó la solicitud de retiro.');
      }
      return `Integrante retirado del grupo: @${String(currentTarget).split('@')[0]}.`;
    } catch (error) {
      clearSuppressedGroupAction(message.key.remoteJid, currentTarget, 'remove');
      throw error;
    }
  });
}

function mentionedTarget(message, body, command) {
  const own = unwrapMessage(message?.message);
  const context = own?.extendedTextMessage?.contextInfo
    || Object.values(own || {}).find((value) => value?.contextInfo)?.contextInfo;
  const mentioned = context?.mentionedJid?.[0];
  const raw = body.trim().slice(command.length).trim();
  const number = raw.replace(/\D/g, '');
  return mentioned || (number.length >= 8 && number.length <= 15 ? `${number}@s.whatsapp.net` : null);
}

async function groupAdminCommand(sock, reply, message, isGroup, body, cmd) {
  if (!isGroup) return reply(`${cmd} solo funciona dentro de un grupo.`);
  const jid = message.key.remoteJid;
  const permission = await groupPermissions(sock, jid, message);
  if (!permission.ok) return reply('No pude consultar los administradores del grupo. No se ejecutó ninguna acción.');
  if (!permission.actorAdmin) return reply('Solo un administrador del grupo puede usar este comando.');
  if (!permission.botAdmin) return reply('El bot debe ser administrador del grupo para usar este comando.');

  if (cmd === '!linkgrupo') {
    try {
      const code = await sock.groupInviteCode(jid);
      return reply(`Enlace del grupo:\nhttps://chat.whatsapp.com/${code}`);
    } catch (error) {
      logger.warn(`!linkgrupo falló en ${jid}: ${error?.message || error}`);
      return reply('No pude obtener el enlace del grupo. Revisa los permisos del bot.');
    }
  }

  let target = '';
  let description = '';
  let execute;
  if (cmd === '!cerrarchat' || cmd === '!abrirchat') {
    description = cmd === '!cerrarchat' ? 'Permitir que escriban solo los administradores' : 'Permitir que todos los integrantes escriban';
    execute = async ({ sock: currentSock }) => {
      await currentSock.groupSettingUpdate(jid, cmd === '!cerrarchat' ? 'announcement' : 'not_announcement');
      return cmd === '!cerrarchat'
        ? 'Listo. Solo los administradores pueden escribir en el grupo.'
        : 'Listo. Todos los integrantes pueden escribir nuevamente.';
    };
  } else if (cmd === '!nombregp') {
    target = body.trim().slice(cmd.length).trim();
    if (!target || target.length > 100 || /[\r\n]/.test(target)) return reply('Uso: !nombregp <nuevo nombre de grupo de hasta 100 caracteres>.');
    description = `Cambiar el nombre del grupo a “${target}”`;
    execute = async ({ sock: currentSock }, pending) => {
      await currentSock.groupUpdateSubject(jid, pending.target);
      return `Nombre del grupo actualizado a: ${pending.target}`;
    };
  } else if (cmd === '!promover' || cmd === '!degradar') {
    const requested = mentionedTarget(message, body, cmd);
    if (!requested) return reply(`Menciona al integrante: ${cmd} @usuario`);
    const member = participantFor(permission.metadata, requested);
    if (!member) return reply('Ese integrante no aparece en la lista actual del grupo.');
    target = member.id || member.jid || member.lid || requested;
    const currentlyAdmin = !!member.admin;
    if (cmd === '!promover' && currentlyAdmin) return reply('Ese integrante ya es administrador.');
    if (cmd === '!degradar' && !currentlyAdmin) return reply('Ese integrante no es administrador.');
    description = `${cmd === '!promover' ? 'Promover a administrador' : 'Retirar el rol de administrador a'} @${target.split('@')[0]}`;
    execute = async ({ sock: currentSock }, pending, latest) => {
      const latestMember = participantFor(latest, pending.target);
      if (!latestMember) throw new Error('La persona ya no aparece en el grupo.');
      const wasAdmin = !!latestMember.admin;
      if (cmd === '!promover' && wasAdmin) throw new Error('La persona ya es administradora.');
      if (cmd === '!degradar' && !wasAdmin) throw new Error('La persona ya no es administradora.');
      const currentTarget = latestMember.id || latestMember.jid || latestMember.lid || pending.target;
      const results = await currentSock.groupParticipantsUpdate(jid, [currentTarget], cmd === '!promover' ? 'promote' : 'demote');
      if (!hasSuccessfulParticipantsUpdate(results, latestMember)) {
        throw new Error('WhatsApp rechazó el cambio de rol.');
      }
      return `${cmd === '!promover' ? 'Administrador añadido' : 'Administrador retirado'}: @${String(currentTarget).split('@')[0]}.`;
    };
  } else {
    return reply('Este comando no tiene una acción administrativa compatible.');
  }
  return prepareGroupAction(sock, reply, message, isGroup, cmd, target, description, execute);
}

async function announceDynamic(sock, reply, message, isGroup, body) {
  if (!isGroup) return reply('!dinamica solo funciona dentro de un grupo.');
  const direction = body.trim().slice('!dinamica'.length).trim().toLowerCase();
  const texts = {
    norte: '¡Atención, equipo del norte! Se viene una nueva dinámica este mes. Prepárense, participen y no se queden fuera.',
    sur: '¡Atención, equipo del sur! Este mes llega una nueva dinámica. Prepárense, que vienen sorpresas y mucha diversión.',
    us: '¡Atención, equipo US! Se viene una nueva dinámica este mes. Prepárense y estén pendientes para participar.',
  };
  if (!texts[direction]) return reply('Uso: !dinamica <norte|sur|us>');
  const jid = message.key.remoteJid;
  const group = await sock.groupMetadata(jid);
  const members = (group?.participants || []).map((p) => p.id).filter(Boolean);
  return sock.sendMessage(jid, {
    text: `📣 *NUEVA DINÁMICA* 📣\n\n${texts[direction]}\n\n${members.map((id) => `@${id.split('@')[0]}`).join(' ')}`,
    mentions: members,
  }, { quoted: message });
}

const MAX_PACK_TEXT = 60;

const PACK_USAGE = 'Uso: !paquete "nombre" "autor"\nEjemplo: !paquete "Mis stickers" "Juan"\n'
  + 'Con el nombre de quien hace el sticker como autor: !paquete "Mis stickers" +n\n'
  + 'Sin autor: !paquete "Mis stickers"\n'
  + 'Vuelve a los de siempre con: !paquete reset';

function setPack(reply, body) {
  const rest = body.trim().slice('!paquete'.length).trim();
  if (rest.toLowerCase() === 'reset') {
    setSetting('packName', null);
    setSetting('packAuthor', null);
    return reply('Listo, los stickers nuevos vuelven a salir con el paquete y el autor de siempre.');
  }
  const withCreator = rest.match(/^[“"]([^“”"]+)[”"]\s+\+n\s*$/i);
  if (withCreator) {
    const name = withCreator[1].trim();
    if (!name) return reply('El nombre no puede quedar vacío.');
    if (name.length > MAX_PACK_TEXT) return reply(`El nombre puede tener hasta ${MAX_PACK_TEXT} letras.`);
    setSetting('packName', name);
    setSetting('packAuthor', null);
    return reply(`Listo, los stickers nuevos van a salir con:\nPaquete: ${name}\nAutor: el nombre de quien hace el sticker`);
  }
  const onlyName = rest.match(/^[“"]([^“”"]+)[”"]\s*$/);
  if (onlyName) {
    const name = onlyName[1].trim();
    if (!name) return reply('El nombre no puede quedar vacío.');
    if (name.length > MAX_PACK_TEXT) return reply(`El nombre puede tener hasta ${MAX_PACK_TEXT} letras.`);
    setSetting('packName', name);
    setSetting('packAuthor', '');
    return reply(`Listo, los stickers nuevos van a salir con:\nPaquete: ${name}\nSin autor`);
  }
  const match = rest.match(/^[“"]([^“”"]+)[”"]\s+[“"]([^“”"]+)[”"]\s*$/);
  if (!match) return reply(PACK_USAGE);
  const [name, author] = [match[1].trim(), match[2].trim()];
  if (!name || !author) return reply('El nombre y el autor no pueden quedar vacíos.');
  if (name.length > MAX_PACK_TEXT || author.length > MAX_PACK_TEXT) {
    return reply(`El nombre y el autor pueden tener hasta ${MAX_PACK_TEXT} letras cada uno.`);
  }
  setSetting('packName', name);
  setSetting('packAuthor', author);
  return reply(`Listo, los stickers nuevos van a salir con:\nPaquete: ${name}\nAutor: ${author}`);
}

const handler = async (message, sock, reply, isGroup, body) => {
  if (body.trim().split(/\s+/, 1)[0].toLowerCase() === '!paquete') return setPack(reply, body);
  const [cmd, arg] = body.trim().toLowerCase().split(/\s+/);
  if (cmd === '!bh') return clearAllGroupHistory(message, sock, reply, arg);
  const sender = message.key.participant || message.key.remoteJid;
  if (cmd === '!limitesmensaje' || cmd === '!limtesmensaje' || cmd === '!limites') {
    if (!['on', 'off'].includes(arg)) {
      return reply(`El límite antispam está ${getSetting('messageLimitEnabled') === false ? 'desactivado' : 'activado'}. Usa !limitesmensaje on u !limitesmensaje off.`);
    }
    pendingLimitConfirmation.delete(sender);
    if (arg === 'on') {
      setSetting('messageLimitEnabled', true);
      return reply('✅ Límite antispam activado para solicitudes de integrantes. Máximo 160 mensajes por hora y 80 en grupos de más de 50 miembros.');
    }
    pendingLimitConfirmation.set(sender, Date.now());
    return reply(LIMIT_WARNING);
  }
  if (cmd === '!límites') {
    const pendingAt = pendingLimitConfirmation.get(sender) || 0;
    if (Date.now() - pendingAt > 5 * 60 * 1000) pendingLimitConfirmation.delete(sender);
    if (arg === 'no') {
      pendingLimitConfirmation.delete(sender);
      return reply('✅ No se desactivó el limitador. La cuenta sigue protegida por el límite antispam.');
    }
    if (arg === 'si' && pendingLimitConfirmation.has(sender)) {
      pendingLimitConfirmation.delete(sender);
      setSetting('messageLimitEnabled', false);
      return reply('⚠️ Limitador desactivado por decisión del dueño. La cuenta puede ser restringida o baneada si el bot envía spam. Usa !limitesmensaje on para reactivarlo.');
    }
    return reply('Responde !límites no para cancelar o !límites si para confirmar una solicitud pendiente.');
  }
  if (cmd === '!stickers' || cmd === '!descargas') {
    return reply(cmd === '!stickers'
      ? 'Los stickers están siempre activos para los integrantes; no necesitas usar este comando.'
      : 'Las descargas están siempre activas para los integrantes; no necesitas usar este comando.');
  }
  if (cmd === '!saludo') {
    if (!isGroup) return reply('!saludo solo funciona dentro de un grupo.');
    const greetings = getSetting('dailyGreetingGroups') || {};
    if (!['on', 'off'].includes(arg)) {
      return reply(`El saludo diario está ${greetings[message.key.remoteJid] === true ? 'activado' : 'desactivado'} en este grupo. Usa "!saludo on" o "!saludo off".`);
    }
    greetings[message.key.remoteJid] = arg === 'on';
    setSetting('dailyGreetingGroups', greetings);
    return reply(arg === 'on'
      ? 'Listo, el saludo diario se enviará a las 8:00 AM en este grupo.'
      : 'Listo, el saludo diario quedó desactivado en este grupo.');
  }
  if (cmd === '!newactivar' || cmd === '!newdesactivar') {
    if (!isGroup) return reply(`${cmd} solo funciona dentro de un grupo.`);
    const groups = getSetting('newWelcomeGroups') || {};
    groups[message.key.remoteJid] = cmd === '!newactivar';
    setSetting('newWelcomeGroups', groups);
    return reply(cmd === '!newactivar'
      ? 'Listo, activé la bienvenida automática con información del perfil para los nuevos integrantes de este grupo.'
      : 'Listo, desactivé la bienvenida automática de este grupo.');
  }
  if (cmd === '!sacar') return removeMember(sock, reply, message, isGroup, body);
  if (cmd === '!activar' || cmd === '!desactivar') {
    setSetting('groups', cmd === '!activar');
    return reply(cmd === '!activar'
      ? 'Listo. Reactivé el bot en todos los grupos permitidos anteriormente.'
      : 'Listo. Desactivé el bot para los integrantes de todos los grupos. El dueño puede seguir administrándolo.');
  }
  if (cmd === '!dinamica') return announceDynamic(sock, reply, message, isGroup, body);
  if (['!cerrarchat', '!abrirchat', '!nombregp', '!promover', '!degradar', '!linkgrupo'].includes(cmd)) {
    return groupAdminCommand(sock, reply, message, isGroup, body, cmd);
  }
  const groupCmd = { '!listagrupos': listGroups, '!permitir': permit, '!quitar': remove }[cmd];
  if (groupCmd) {
    try {
      return await groupCmd(sock, reply, message, isGroup, arg);
    } catch (e) {
      logger.error(`Error en ${cmd}: ${e?.stack || e}`);
      return reply('No pude ver los grupos del bot. Prueba otra vez.');
    }
  }
  const opt = OPTIONS[cmd];
  if (arg === 'on' || arg === 'off') {
    setSetting(opt.key, arg === 'on');
    return reply(opt[arg]);
  }
  return reply(`${opt.status(getSetting(opt.key) !== false)}\nUsa "${cmd} on" o "${cmd} off".`);
};

module.exports = {
  command: '!grupos',
  aliases: ['!privado', '!limite', '!stickers', '!descargas', '!saludo', '!limitesmensaje', '!limtesmensaje', '!limites', '!límites', '!newactivar', '!newdesactivar', '!listagrupos', '!permitir', '!quitar', '!sacar', '!paquete', '!activar', '!desactivar', '!dinamica', '!cerrarchat', '!abrirchat', '!nombregp', '!promover', '!degradar', '!linkgrupo', '!bh'],
  ownerOnly: true,
  handler,
};
