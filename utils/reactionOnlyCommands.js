'use strict';

const { sendReaction } = require('./common');

const REACTION_ONLY_COMMANDS = new Set(['!sacar', '!fotogp', '!agregar', '!eliminar', '!promover', '!degradar', '!cerrarchat', '!abrirchat', '!nombregp']);

function isReactionOnlyCommand(command) {
  return REACTION_ONLY_COMMANDS.has(String(command || '').toLowerCase());
}

async function acknowledgeReactionOnlyCommand(sock, message, command) {
  if (!isReactionOnlyCommand(command)) return false;
  await sendReaction(sock, message, '😀');
  return true;
}

module.exports = { REACTION_ONLY_COMMANDS, isReactionOnlyCommand, acknowledgeReactionOnlyCommand };
