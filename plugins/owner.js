const logger = require('../utils/logger');
const { getSetting, setSetting, allowGroup, removeGroup } = require('../config/settings');
const { suppressGroupAction, clearSuppressedGroupAction } = require('../utils/groupActionSuppression');
const { sendReaction, unwrapMessage } = require('../utils/common');
const { normalizeJid } = require('../utils/jid');
const { multiAccountManager } = require('../utils/multiAccountManager');
const { updateBot, formatUpdateResult, RESTART_EXIT_CODE } = require('../utils/selfUpdate');

const pendingLimitConfirmation = new Map();
const pendingHistoryClear = new Map();
const HISTORY_CLEAR_CONFIRMATION_TTL_MS = 2 * 60 * 1000;
const HISTORY_CLEAR_GROUP_DELAY_MS = 200;
const LIMIT_WARNING = '⚠️ Desactivar el límite permite que el bot envíe mensajes sin el tope antispam. El spam puede provocar restricciones o el baneo de la cuenta de WhatsApp. Esta acción queda bajo la responsabilidad del dueño.\n\n¿Seguro que quieres desactivar el limitador? Responde exactamente: !límites no / !límites si';

// Máximo de menciones/números que !sacar y !agregar aceptan en una sola llamada.
const MAX_GROUP_ACTION_BATCH = 10;

// Cada objetivo necesita exactamente una entrada que lo referencie (sin
// duplicados ambiguos) y con estado 200; si la respuesta trae más entradas de
// las esperadas, se descarta por completo (respuesta no confiable).
function successfulParticipantIds(results, targets) {
  if (!Array.isArray(results) || results.length > targets.length) return [];
  const normalizedTargets = targets.map(normalizeJid);
  const counts = new Map();
  const statuses = new Map();
  for (let index = 0; index < results.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(results, index)) continue;
    const item = results[index];
    const normalized = normalizeJid(item?.jid);
    if (!normalized) continue;
    counts.set(normalized, (counts.get(normalized) || 0) + 1);
    statuses.set(normalized, String(item?.status));
  }
  return targets.filter((target, index) => {
    const normalized = normalizedTargets[index];
    return counts.get(normalized) === 1 && statuses.get(normalized) === '200';
  });
}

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

// Comprueba los permisos y ejecuta la acción al momento, sin confirmación.
async function runGroupAction(sock, reply, message, isGroup, action, target, execute) {
  if (!isGroup) return reply(`${action} solo funciona dentro del grupo afectado.`);
  const jid = message.key.remoteJid;
  const permission = await groupPermissions(sock, jid, message);
  if (!permission.ok) return reply('No pude consultar los administradores del grupo. No se ejecutó ninguna acción.');
  if (!permission.actorAdmin) return reply('Solo un administrador del grupo puede usar este comando.');
  if (!permission.botAdmin) return reply('El bot debe ser administrador del grupo para usar este comando.');
  const targets = Array.isArray(target) ? target : (target ? [target] : []);
  let result;
  try {
    result = await execute({ sock, message }, { action, target: targets[0], targets }, permission.metadata);
  } catch (error) {
    logger.warn(`${action} falló en ${jid}: ${error?.message || error}`);
    return reply('No se pudo completar la operación. Revisa los permisos del grupo.');
  }
  if (typeof result === 'string') return reply(result);
  return sock.sendMessage(jid, { ...result, text: `*[bot]* ${result.text}` }, { quoted: message });
}

function participatingGroupIds(groups) {
  return [...new Set(Object.entries(groups || {})
    .map(([jid, group]) => group?.id || jid)
    .filter((jid) => typeof jid === 'string' && jid.endsWith('@g.us')))]
    .sort();
}

async function clearAllGroupHistory(message, sock, reply, arg, body) {
  const chat = message.key.remoteJid || '';
  if (chat.endsWith('@g.us')) return reply('Por seguridad, usa !bh desde el chat privado del bot; no se ejecuta desde un grupo.');
  if (!multiAccountManager.isController) return reply('!bh solo puede administrarse desde la cuenta principal.');
  const ownerKey = message.key.participant || chat;
  const parts = String(body || '').trim().split(/\s+/);
  const action = String(parts[1] || '').toLowerCase();
  const value = String(parts[2] || '').toLowerCase();
  const pending = pendingHistoryClear.get(ownerKey);
  const expire = (item) => { if (item?.timer) clearTimeout(item.timer); pendingHistoryClear.delete(ownerKey); };

  if (!arg) {
    let groupIds = [];
    let groupLookupFailed = false;
    try { groupIds = participatingGroupIds(await sock.groupFetchAllParticipating()); }
    catch (error) { groupLookupFailed = true; logger.warn(`!bh no pudo consultar los grupos: ${error?.stack || error}`); }
    const accounts = multiAccountManager.listAccounts();
    const timer = setTimeout(() => pendingHistoryClear.delete(ownerKey), HISTORY_CLEAR_CONFIRMATION_TTL_MS);
    timer.unref?.();
    pendingHistoryClear.set(ownerKey, { groupIds, groupLookupFailed, groups: null, accounts: null, expiresAt: Date.now() + HISTORY_CLEAR_CONFIRMATION_TTL_MS, timer });
    return reply(`!bh no cerrará el bot ni la cuenta principal ni borrará su configuración. En los próximos 2 minutos, elige:

1) Grupos: escribe !bh grupos si para vaciar el historial local e intentar salir de todos los grupos, o !bh grupos no para conservarlos.${groupLookupFailed ? ' No pude consultar la lista completa de grupos.' : ` Encontré ${groupIds.length} grupos.`}
2) Cuentas secundarias: escribe !bh cuentas no, !bh cuentas todas o elige números, por ejemplo !bh cuentas 1,3. ${accounts.ok ? `Cuentas registradas: ${accounts.accounts.length}; consulta !cuentas para ver los números.` : accounts.message}

Cuando respondas ambas opciones, confirma con !bh ejecutar o cancela con !bh no. No se ha cambiado nada todavía.`);
  }
  if (action === 'no') { expire(pending); return reply('Operación cancelada. No se abandonaron grupos ni se desconectaron cuentas.'); }
  if (!pending || pending.expiresAt < Date.now()) { expire(pending); return reply('No hay una selección vigente. Escribe !bh para empezar de nuevo.'); }

  if (action === 'grupos' && ['si', 'sí', 'no'].includes(value) && parts.length === 3) {
    pending.groups = value !== 'no';
    return reply(`Preferencia de grupos guardada: ${pending.groups ? 'sí, salir de los grupos' : 'no, conservar los grupos'}. Ahora responde !bh cuentas no, !bh cuentas todas o !bh cuentas 1,3.`);
  }
  if (action === 'cuentas' && parts.length === 3) {
    const result = multiAccountManager.listAccounts();
    if (!result.ok) return reply(result.message);
    if (value === 'no') pending.accounts = [];
    else if (value === 'todas' || value === 'todos') pending.accounts = result.accounts.map((account) => account.slot);
    else {
      const slots = value.split(',').map((item) => item.trim());
      if (!slots.length || slots.some((item) => !/^(?:[1-9]|10)$/.test(item))) return reply('Usa !bh cuentas no, !bh cuentas todas o una lista como !bh cuentas 1,3.');
      const selected = [...new Set(slots.map(Number))];
      const available = new Set(result.accounts.map((account) => account.slot));
      const missing = selected.filter((slot) => !available.has(slot));
      if (missing.length) return reply(`No existe(n) la(s) cuenta(s) ${missing.join(', ')}. Revisa !cuentas y vuelve a elegir.`);
      pending.accounts = selected;
    }
    const chosen = pending.accounts.length ? pending.accounts.join(', ') : 'ninguna';
    return reply(`Preferencia de cuentas guardada: ${chosen}. ${pending.groups === null ? 'Aún falta responder sobre grupos con !bh grupos si/no.' : ''} ${pending.groups !== null ? 'Cuando termines ambas opciones, confirma con !bh ejecutar o cancela con !bh no.' : ''}`.trim());
  }
  if (action !== 'ejecutar' || parts.length !== 2) return reply('Uso: !bh; después !bh grupos si/no y !bh cuentas no/todas/1,3; finalmente !bh ejecutar o !bh no.');
  if (pending.groups === null || pending.accounts === null) return reply('Falta elegir ambas opciones: !bh grupos si/no y !bh cuentas no/todas/1,3.');
  expire(pending);

  let cleared = 0;
  let left = 0;
  if (pending.groups) {
    for (const jid of pending.groupIds) {
      try {
        if (typeof sock.chatModify !== 'function') throw new Error('Baileys no ofrece chatModify para vaciar el historial.');
        await sock.chatModify({ clear: true, lastMessages: [] }, jid); cleared++;
      } catch (error) { logger.warn(`!bh no pudo vaciar historial de ${jid}: ${error?.message || error}`); }
      try {
        const ownJid = sock?.user?.id || sock?.user?.jid || sock?.user?.lid;
        if (!ownJid || typeof sock.groupLeave !== 'function') throw new Error('Baileys no ofrece groupLeave.');
        suppressGroupAction(jid, ownJid, 'remove'); await sock.groupLeave(jid); left++;
      } catch (error) { logger.warn(`!bh no pudo abandonar ${jid}: ${error?.message || error}`); }
      if (jid !== pending.groupIds.at(-1)) await new Promise((resolve) => setTimeout(resolve, HISTORY_CLEAR_GROUP_DELAY_MS));
    }
  }
  const accountResults = [];
  for (const slot of pending.accounts) {
    const result = multiAccountManager.disconnect(String(slot), chat);
    accountResults.push({ slot, ok: result.ok, message: result.message });
  }
  const groupsOk = !pending.groups || (!pending.groupLookupFailed && cleared === pending.groupIds.length && left === pending.groupIds.length);
  const accountsOk = accountResults.every((result) => result.ok);
  const details = pending.groups ? `Grupos: historiales vaciados ${cleared}/${pending.groupIds.length}, salida ${left}/${pending.groupIds.length}.` : 'Grupos: no se modificaron.';
  const accountDetails = accountResults.length ? ` Cuentas secundarias solicitadas: ${accountResults.filter((x) => x.ok).length}/${accountResults.length}.` : ' No se desconectaron cuentas secundarias.';
  const warnings = [...(pending.groupLookupFailed ? ['no se pudo consultar la lista completa de grupos'] : []), ...accountResults.filter((x) => !x.ok).map((x) => `cuenta ${x.slot}: ${x.message}`)];
  await reply(`${groupsOk && accountsOk ? '✅' : '⚠️'} !bh terminó. ${details}${accountDetails} El bot principal seguirá conectado y funcionando; no se borraron sus datos ni su configuración.${warnings.length ? ` Revisa: ${warnings.join('; ')}.` : ''}`);
  await sendReaction(sock, message, groupsOk && accountsOk ? '😀' : '😔');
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
  const requested = mentionedTargets(message, body, cmd);
  if (!requested.length) return reply(`Uso: !sacar @usuario1 [@usuario2 ...] (hasta ${MAX_GROUP_ACTION_BATCH}) o !sacar <número con código de país>.`);
  if (requested.length > MAX_GROUP_ACTION_BATCH) return reply(`Puedes sacar hasta ${MAX_GROUP_ACTION_BATCH} integrantes a la vez.`);
  const permission = await groupPermissions(sock, message.key.remoteJid, message);
  if (!permission.ok) return reply('No pude consultar los administradores del grupo. No se preparó ninguna acción.');
  const bot = botIds(sock);
  const resolved = [];
  for (const target of requested) {
    const member = participantFor(permission.metadata, target);
    if (!member) continue;
    const targetJid = member.id || member.jid || member.lid || target;
    if (bot.includes(normalizeJid(targetJid))) continue;
    if (!resolved.includes(targetJid)) resolved.push(targetJid);
  }
  if (!resolved.length) {
    const anyIsBot = requested.some((target) => {
      const member = participantFor(permission.metadata, target);
      const targetJid = member?.id || member?.jid || member?.lid || target;
      return bot.includes(normalizeJid(targetJid));
    });
    return reply(anyIsBot
      ? 'No puedes usar !sacar para retirar la cuenta del bot.'
      : 'Ese integrante no aparece en la lista actual del grupo. No se preparó ninguna acción.');
  }
  return runGroupAction(sock, reply, message, isGroup, cmd, resolved, async ({ sock: currentSock }, pending) => {
    const latest = await currentSock.groupMetadata(message.key.remoteJid);
    const currentTargets = [];
    const missing = [];
    for (const target of pending.targets) {
      const currentMember = participantFor(latest, target);
      if (!currentMember) { missing.push(target); continue; }
      const currentTarget = currentMember.id || currentMember.jid || currentMember.lid || target;
      if (botIds(currentSock).includes(normalizeJid(currentTarget))) { missing.push(target); continue; }
      if (!currentTargets.includes(currentTarget)) currentTargets.push(currentTarget);
    }
    if (!currentTargets.length) throw new Error('Ninguna de las personas mencionadas sigue en el grupo.');
    currentTargets.forEach((currentTarget) => suppressGroupAction(message.key.remoteJid, currentTarget, 'remove'));
    let results;
    try {
      results = await currentSock.groupParticipantsUpdate(message.key.remoteJid, currentTargets, 'remove');
    } catch (error) {
      currentTargets.forEach((currentTarget) => clearSuppressedGroupAction(message.key.remoteJid, currentTarget, 'remove'));
      throw error;
    }
    const succeeded = successfulParticipantIds(results, currentTargets);
    const failed = currentTargets.filter((currentTarget) => !succeeded.includes(currentTarget));
    failed.forEach((currentTarget) => clearSuppressedGroupAction(message.key.remoteJid, currentTarget, 'remove'));
    if (!succeeded.length) throw new Error('WhatsApp rechazó la solicitud de retiro.');

    const mentionOf = (id) => `@${String(id).split('@')[0]}`;
    if (succeeded.length === 1 && !failed.length && !missing.length) {
      return { text: `Integrante retirado del grupo: ${mentionOf(succeeded[0])}.`, mentions: succeeded };
    }
    const parts = [];
    parts.push(`Integrantes retirados del grupo: ${succeeded.map(mentionOf).join(' ')}`);
    if (failed.length) parts.push(`WhatsApp rechazó retirar a: ${failed.map(mentionOf).join(' ')}`);
    if (missing.length) parts.push(`Ya no seguían en el grupo: ${missing.map(mentionOf).join(' ')}`);
    return { text: parts.join('\n'), mentions: [...succeeded, ...failed, ...missing] };
  });
}

// Una o varias menciones/números (hasta MAX_GROUP_ACTION_BATCH); no hace falta
// mencionar a más de uno.
function mentionedTargets(message, body, command) {
  const own = unwrapMessage(message?.message);
  const context = own?.extendedTextMessage?.contextInfo
    || Object.values(own || {}).find((value) => value?.contextInfo)?.contextInfo;
  const mentioned = Array.isArray(context?.mentionedJid) ? context.mentionedJid.filter(Boolean) : [];
  if (mentioned.length) return [...new Set(mentioned)];
  const raw = body.trim().slice(command.length).trim();
  const number = raw.replace(/\D/g, '');
  return (number.length >= 8 && number.length <= 15) ? [`${number}@s.whatsapp.net`] : [];
}

function mentionedTarget(message, body, command) {
  return mentionedTargets(message, body, command)[0] || null;
}

// Cambia el rol al momento, sin confirmación, y menciona al integrante.
async function changeRole(sock, reply, message, body, cmd, metadata) {
  const jid = message.key.remoteJid;
  const promote = cmd === '!promover';
  const requested = mentionedTarget(message, body, cmd);
  if (!requested) return reply(`Menciona al integrante: ${cmd} @usuario`);
  const member = participantFor(metadata, requested);
  if (!member) return reply('Ese integrante no aparece en la lista actual del grupo.');
  const target = member.id || member.jid || member.lid || requested;
  if (promote && member.admin) return reply('Ese integrante ya es administrador.');
  if (!promote && !member.admin) return reply('Ese integrante no es administrador.');
  if (!promote && idsOf(member).some((id) => botIds(sock).includes(id))) {
    return reply('No puedo quitarle el administrador a la cuenta del bot.');
  }
  try {
    const results = await sock.groupParticipantsUpdate(jid, [target], promote ? 'promote' : 'demote');
    if (!hasSuccessfulParticipantsUpdate(results, member)) throw new Error('WhatsApp rechazó el cambio de rol.');
  } catch (error) {
    logger.warn(`${cmd} falló en ${jid}: ${error?.message || error}`);
    return reply('No se pudo completar la operación.');
  }
  return sock.sendMessage(jid, {
    text: `*[bot]* @${String(target).split('@')[0]} ${promote ? 'ahora es administrador' : 'ya no es administrador'}.`,
    mentions: [target],
  }, { quoted: message });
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

  if (cmd === '!promover' || cmd === '!degradar') {
    return changeRole(sock, reply, message, body, cmd, permission.metadata);
  }

  let target = '';
  let execute;
  if (cmd === '!cerrarchat' || cmd === '!abrirchat') {
    execute = async ({ sock: currentSock }) => {
      await currentSock.groupSettingUpdate(jid, cmd === '!cerrarchat' ? 'announcement' : 'not_announcement');
      return cmd === '!cerrarchat'
        ? 'Listo. Solo los administradores pueden escribir en el grupo.'
        : 'Listo. Todos los integrantes pueden escribir nuevamente.';
    };
  } else if (cmd === '!nombregp') {
    target = body.trim().slice(cmd.length).trim();
    if (!target || target.length > 100 || /[\r\n]/.test(target)) return reply('Uso: !nombregp <nuevo nombre de grupo de hasta 100 caracteres>.');
    execute = async ({ sock: currentSock }, pending) => {
      await currentSock.groupUpdateSubject(jid, pending.target);
      return `Nombre del grupo actualizado a: ${pending.target}`;
    };
  } else {
    return reply('Este comando no tiene una acción administrativa compatible.');
  }
  return runGroupAction(sock, reply, message, isGroup, cmd, target, execute);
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

let updateInProgress = false;

// !actualizar: responde solo en el chat donde se usó el comando.
async function updateCommand(reply) {
  if (!multiAccountManager.isController) return reply('!actualizar solo puede usarse desde la cuenta principal.');
  if (updateInProgress) return reply('Ya hay una actualización en curso.');
  updateInProgress = true;
  let restarting = false;
  try {
    await reply('Buscando actualizaciones...');
    const result = await updateBot();
    // Solo start.sh vuelve a abrir el bot después de cerrarse.
    const canRestart = process.env.BOT_SUPERVISED === '1';
    await reply(formatUpdateResult(result, { canRestart }));
    if (result.status === 'updated' && canRestart) {
      restarting = true;
      // Margen para que salgan el mensaje y la reacción antes de cerrar.
      setTimeout(() => process.exit(RESTART_EXIT_CODE), 3000);
    }
  } catch (error) {
    logger.error(`Error en !actualizar: ${error?.stack || error}`);
    await reply('No se pudo actualizar. Revisa el detalle en Termux.');
  } finally {
    if (!restarting) updateInProgress = false;
  }
}

const handler = async (message, sock, reply, isGroup, body) => {
  if (body.trim().split(/\s+/, 1)[0].toLowerCase() === '!paquete') return setPack(reply, body);
  const [cmd, arg] = body.trim().toLowerCase().split(/\s+/);
  if (cmd === '!bh') return clearAllGroupHistory(message, sock, reply, arg, body);
  if (cmd === '!actualizar') return updateCommand(reply);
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
    const [setting, label, end] = cmd === '!stickers' ? ['stickersEnabled', 'Stickers', 'os'] : ['downloadsEnabled', 'Descargas', 'as'];
    if (!['on', 'off'].includes(arg)) {
      return reply(`${label}: ${getSetting(setting) === false ? 'desactivad' : 'activad'}${end} para los integrantes. Usa "${cmd} on" o "${cmd} off".`);
    }
    setSetting(setting, arg === 'on');
    return reply(`${label} ${arg === 'on' ? 'activad' : 'desactivad'}${end} para los integrantes.`);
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
  aliases: ['!privado', '!limite', '!stickers', '!descargas', '!saludo', '!limitesmensaje', '!limtesmensaje', '!limites', '!límites', '!newactivar', '!newdesactivar', '!listagrupos', '!permitir', '!quitar', '!sacar', '!paquete', '!activar', '!desactivar', '!dinamica', '!cerrarchat', '!abrirchat', '!nombregp', '!promover', '!degradar', '!linkgrupo', '!bh', '!actualizar'],
  ownerOnly: true,
  handler,
};
