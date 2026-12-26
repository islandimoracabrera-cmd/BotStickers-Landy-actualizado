'use strict';

const PUBLIC_COMMANDS = new Set([
  '!comandos', '!s', '!s+a', '!s-name', '!dcg', '!ytmp3',
  '!grupo', '!admins', '!ajustesgrupo', '!tagall', '!reglas', '!bienvenida', '!despedida', '!antilink', '!confirmar', '!cancelarconfirmacion',
  '!videoinfo', '!vídeoinfo', '!video', '!perfilinfo', '!recordatorio', '!recordatorios', '!cancelarrecordatorio', '!encuesta',
  '!verdad', '!reto', '!personalidad', '!parejas', '!ship', '!kiss', '!slap', '!topkiss', '!topslap', '!quiz', '!acertijo', '!bingo',
  '!car', '!perfil', '!aventura', '!trabajar', '!inventario',
  '!toimg', '!mp4', '!recortar', '!tomp3', '!cn',
]);

const REMOTE_READ_ONLY_OWNER_COMMANDS = new Set([
  '!grupos', '!listagrupos', '!privado', '!limite', '!stickers', '!descargas',
]);

function isManagedRemoteCommandAllowed(commandBody, plugin) {
  const body = String(commandBody || '').trim();
  const command = body.split(/\s+/, 1)[0].toLowerCase();
  if (!plugin) return false;
  if (plugin.ownerOnly === true) {
    return REMOTE_READ_ONLY_OWNER_COMMANDS.has(command) && body === command;
  }
  return PUBLIC_COMMANDS.has(command);
}

function shouldReactWithCommandError(command, plugin, owner, { isCommand = true, botActive = true } = {}) {
  if (!isCommand || !botActive) return false;
  return !owner && (!plugin || plugin.ownerOnly === true || !PUBLIC_COMMANDS.has(command));
}

module.exports = { PUBLIC_COMMANDS, REMOTE_READ_ONLY_OWNER_COMMANDS, isManagedRemoteCommandAllowed, shouldReactWithCommandError };
