'use strict';

const PUBLIC_COMMANDS = new Set([
  '!comandos', '!s', '!s+a', '!s-name', '!dcg', '!ytmp3',
  '!grupo', '!admins', '!tagall', '!reglas',
  '!videoinfo', '!video', '!perfilinfo', '!recordatorio', '!recordatorios', '!cancelarrecordatorio', '!encuesta',
  '!verdad', '!reto', '!personalidad', '!parejas', '!ship', '!kiss', '!slap', '!topkiss', '!topslap', '!quiz',
  '!car', '!perfil', '!aventura', '!trabajar', '!inventario',
  '!toimg', '!mp4', '!recortar', '!tomp3',
]);

function shouldReactWithCommandError(command, plugin, owner, { isCommand = true, botActive = true } = {}) {
  if (!isCommand || !botActive) return false;
  return !owner && (!plugin || plugin.ownerOnly === true || !PUBLIC_COMMANDS.has(command));
}

module.exports = { PUBLIC_COMMANDS, shouldReactWithCommandError };
