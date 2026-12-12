'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PUBLIC_COMMANDS } = require('./commandPolicy');

const OWNER_GROUP_CONFIRM = new Set([
  '!sacar', '!cerrarchat', '!abrirchat', '!nombregp', '!promover', '!degradar',
]);
const OWNER_GROUP_BOT_CONFIRM = new Set(['!eliminar', '!fotogp', '!agregar']);
const OWNER_GROUP_BOT = new Set(['!linkgrupo']);
const GROUP_ADMIN = new Set(['!tagall', '!bienvenida', '!despedida', '!antilink']);
const GROUP_ACTION_CONFIRMATION = new Set(['!confirmar', '!cancelarconfirmacion']);
const GROUP_ONLY = new Set([
  '!grupo', '!admins', '!ajustesgrupo', '!reglas', '!car', '!quiz', '!acertijo', '!bingo',
]);
const OWNER_GROUP = new Set(['!confirmar', '!cancelarconfirmacion', '!saludo', '!newactivar', '!newdesactivar']);
const OWNER_CONFIRM = new Set(['!bh', '!límites']);

const PERMISSION_LABELS = {
  public: { es: 'Públicos', en: 'Public' },
  group: { es: 'Solo dentro de un grupo', en: 'Group only' },
  groupAction: { es: 'En el grupo; solo quien inició la acción', en: 'In the group; action initiator only' },
  groupAdmin: { es: 'Admin del grupo (antilink también requiere admin del bot para activar)', en: 'Group admin (anti-link also needs bot admin to enable)' },
  owner: { es: 'Solo dueño', en: 'Owner only' },
  ownerGroup: { es: 'Solo dueño, en grupo', en: 'Owner, in groups' },
  ownerConfirm: { es: 'Solo dueño; requiere confirmación', en: 'Owner; confirmation required' },
  ownerGroupAdminConfirm: { es: 'Dueño + admin del grupo + bot admin; confirmar', en: 'Owner + group admin + bot admin; confirm' },
  ownerGroupAdminBot: { es: 'Dueño + admin del grupo + bot admin', en: 'Owner + group admin + bot admin' },
};

function permissionFor(command, plugin) {
  if (OWNER_GROUP_BOT_CONFIRM.has(command) || OWNER_GROUP_CONFIRM.has(command)) return 'ownerGroupAdminConfirm';
  if (OWNER_GROUP_BOT.has(command)) return 'ownerGroupAdminBot';
  if (GROUP_ACTION_CONFIRMATION.has(command)) return 'groupAction';
  if (GROUP_ADMIN.has(command)) return 'groupAdmin';
  if (GROUP_ONLY.has(command)) return 'group';
  if (OWNER_GROUP.has(command)) return 'ownerGroup';
  if (OWNER_CONFIRM.has(command)) return 'ownerConfirm';
  if (plugin.ownerOnly === true || !PUBLIC_COMMANDS.has(command)) return 'owner';
  return 'public';
}

function getCommandCatalog(pluginsDirectory = path.join(__dirname, '..', 'plugins')) {
  const plugins = fs.readdirSync(pluginsDirectory)
    .filter((file) => file.endsWith('.js'))
    .sort((a, b) => a.localeCompare(b))
    .map((file) => require(path.join(pluginsDirectory, file)))
    .filter((plugin) => plugin && typeof plugin.command === 'string');
  const byCommand = new Map();
  for (const plugin of plugins) {
    for (const command of [plugin.command, ...(plugin.aliases || [])]) {
      if (!byCommand.has(command)) {
        const permission = permissionFor(command, plugin);
        const access = permission === 'public' || permission === 'group' || permission === 'groupAction' || permission === 'groupAdmin' ? 'public' : 'owner';
        byCommand.set(command, { command, access, permission });
      }
    }
  }
  return [...byCommand.values()].sort((a, b) => a.command.localeCompare(b.command, 'es', { sensitivity: 'base' }));
}

function formatCommandCatalog(language = 'es') {
  const commands = getCommandCatalog();
  const ids = Object.keys(PERMISSION_LABELS);
  const lines = [
    `╭─❦ *${language === 'en' ? 'ALL REGISTERED COMMANDS' : 'TODOS LOS COMANDOS REGISTRADOS'}* ❦`,
    `│ ${commands.length} ${language === 'en' ? 'commands and aliases' : 'comandos y aliases'}.`,
  ];
  for (const id of ids) {
    const entries = commands.filter(({ permission }) => permission === id).map(({ command }) => command);
    if (!entries.length) continue;
    const label = PERMISSION_LABELS[id][language === 'en' ? 'en' : 'es'];
    lines.push(`│ *${label}:*`);
    entries.forEach((command, index) => {
      lines.push(`│ ✦ ${command}`);
      if (index < entries.length - 1) lines.push('│   < · · · · · · · · >');
    });
  }
  lines.push('╰──────────────❦');
  return lines.join('\n');
}

module.exports = { getCommandCatalog, formatCommandCatalog, permissionFor, PERMISSION_LABELS };
