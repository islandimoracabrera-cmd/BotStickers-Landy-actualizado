'use strict';

const { createStore } = require('./jsonStore');

// Grupos de confianza para los comandos de TikTok LIVE (los autoriza el dueño).
// Permitido: todos los miembros. No permitido: solo administradores, y sin
// !graciaslive ni !meta likes porque escriben con la cuenta de TikTok del dueño.
// Estos escriben en el live con la cuenta del dueño.
const ACCOUNT_COMMANDS = new Set(['!graciaslive', '!meta', '!metalikes']);

function createTikTokGroups(options = {}) {
  let store = options.store || null;
  const open = () => (store ||= createStore('tiktok-grupos.json', { groups: [] }));

  const isAllowed = (jid) => open().data.groups.includes(jid);

  function set(jid, allowed) {
    const { data, save } = open();
    data.groups = data.groups.filter((item) => item !== jid);
    if (allowed) data.groups.push(jid);
    save();
  }

  async function canUse({ command, chatJid, isGroup, isAdmin }) {
    if (!isGroup || command === '!tiktokgrupo' || command === '!tikland' || command === '!descargar') return false;
    if (isAllowed(chatJid)) return true;
    return !ACCOUNT_COMMANDS.has(command) && await isAdmin();
  }

  return { isAllowed, set, canUse };
}

module.exports = { createTikTokGroups, tiktokGroups: createTikTokGroups() };
