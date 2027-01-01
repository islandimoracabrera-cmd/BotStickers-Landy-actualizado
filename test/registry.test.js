'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldRequestPairingCode, normalizePairingCode } = require('../utils/pairing');
const { createLoadingController } = require('../utils/loadingAnimation');
const { getLaunchCommand } = require('../start');
const extraPlugin = require('../plugins/extra');
const { getSetting, setSetting } = require('../config/settings');
const { suppressGroupAction } = require('../utils/groupActionSuppression');
const { PUBLIC_COMMANDS, isManagedRemoteCommandAllowed, shouldReactWithCommandError } = require('../utils/commandPolicy');

const PLUGINS = ['stickers', 'toimg', 'tomp4', 'namesticker', 'recortar', 'owner', 'extra', 'tiktokDelivery', 'engagement', 'multiAccount', 'channels', 'tiktokLive'];

test('todos los plugins tienen comando, handler y aliases únicos', () => {
  const commands = new Map();
  for (const name of PLUGINS) {
    const plugin = require(`../plugins/${name}`);
    assert.match(plugin.command, /^![^\s]+$/, `${name} debe tener un comando ! válido`);
    assert.equal(typeof plugin.handler, 'function', `${name} debe exportar handler`);
    for (const command of [plugin.command, ...(plugin.aliases || [])]) {
      assert.match(command, /^![^\s]+$/, `${name} contiene alias inválido: ${command}`);
      assert.equal(commands.has(command), false, `alias duplicado: ${command}`);
      commands.set(command, name);
    }
  }
  assert.equal(commands.size, 105);
  assert.ok(commands.has('!vídeoinfo'));
  assert.ok(commands.has('!cuentas'));
  assert.ok(commands.has('!cuenta'));
  for (const removed of ['!cm1', '!sticker', '!stiker', '!q', '!qc', '!qc2', '!texto', '!tomp4', '!stickertovideo', '!s2mp4', '!tovideo', '!gifvideo', '!stickertoimg', '!s2img', '!1:1', '!1x1', '!square', '!toaudio']) {
    assert.equal(commands.has(removed), false, `${removed} no debe seguir registrado`);
  }
  assert.ok(commands.has('!mp4'));
});

test('los aliases antiguos con # no están registrados', () => {
  const commands = new Set();
  for (const name of PLUGINS) {
    const plugin = require(`../plugins/${name}`);
    for (const command of [plugin.command, ...(plugin.aliases || [])]) commands.add(command);
  }
  for (const command of commands) assert.equal(command.startsWith('#'), false, command);
});

test('!comandos está registrado y !cm1 fue eliminado por completo', () => {
  const aliases = new Set(extraPlugin.aliases);
  for (const command of ['!comandos', '!eliminar', '!fotogp', '!agregar', '!quiz']) {
    assert.ok(aliases.has(command), `${command} debe quedar registrado`);
  }
  assert.equal(aliases.has('!cm1'), false);
});

test('!bh está registrado dentro del plugin exclusivo del dueño', () => {
  const ownerPlugin = require('../plugins/owner');
  assert.ok(ownerPlugin.aliases.includes('!bh'));
  assert.equal(ownerPlugin.ownerOnly, true);
});

test('solo los comandos públicos reciben acceso; los demás y los owner-only requieren reacción de error', () => {
  for (const command of ['!comandos', '!s', '!s+a', '!s-name', '!dcg', '!ytmp3', '!grupo', '!admins', '!tagall', '!reglas',
    '!videoinfo', '!vídeoinfo', '!video', '!perfilinfo', '!recordatorio', '!recordatorios', '!cancelarrecordatorio', '!encuesta',
    '!bienvenida', '!despedida', '!antilink',
    '!verdad', '!reto', '!personalidad', '!parejas', '!ship', '!kiss', '!slap', '!topkiss', '!topslap', '!car', '!quiz', '!perfil',
    '!aventura', '!trabajar', '!inventario', '!toimg', '!mp4', '!recortar', '!tomp3']) {
    assert.ok(PUBLIC_COMMANDS.has(command), `${command} debe estar permitido`);
    assert.equal(shouldReactWithCommandError(command, {}, false), false, `${command} no debe rechazarse`);
  }
  assert.equal(shouldReactWithCommandError('!cm1', undefined, false), true);
  assert.equal(shouldReactWithCommandError('!activar', { ownerOnly: true }, false), true);
  assert.equal(shouldReactWithCommandError('!menufree', {}, false), true);
  assert.ok(PUBLIC_COMMANDS.has('!comandos'), '!comandos conserva el menú público');
  for (const command of ['!menu', '!menú', '!ayuda', '!help', '!options']) {
    assert.equal(PUBLIC_COMMANDS.has(command), false, `${command} no debe ser público`);
    assert.equal(shouldReactWithCommandError(command, {}, false), true, `${command} debe reservarse`);
    assert.equal(shouldReactWithCommandError(command, {}, true), false, `${command} sigue disponible para el dueño principal`);
  }
  assert.equal(shouldReactWithCommandError('!cualquiercosa', undefined, false), true);
  assert.equal(shouldReactWithCommandError('!activar', { ownerOnly: true }, true), false);
  assert.equal(shouldReactWithCommandError('hola', undefined, false, { isCommand: false }), false);
  assert.equal(shouldReactWithCommandError('!menufree', {}, false, { botActive: false }), false);
});

test('el RPC secundario solo permite comandos públicos y consultas del dueño sin argumentos', () => {
  const publicPlugin = { ownerOnly: false };
  const ownerPlugin = { ownerOnly: true };
  assert.equal(isManagedRemoteCommandAllowed('!grupo', publicPlugin), true);
  assert.equal(isManagedRemoteCommandAllowed('!speedtest', publicPlugin), false);
  assert.equal(isManagedRemoteCommandAllowed('!menuowner', publicPlugin), false);
  assert.equal(isManagedRemoteCommandAllowed('!grupos', ownerPlugin), true);
  assert.equal(isManagedRemoteCommandAllowed('!grupos off', ownerPlugin), false);
  assert.equal(isManagedRemoteCommandAllowed('!activar', ownerPlugin), false);
  assert.equal(isManagedRemoteCommandAllowed('!grupo', null), false);
});

test('poda marcas vencidas de mapas y estado de cooldown sin cambiar las vigentes', () => {
  const now = 100000;
  const map = new Map([['vigente', now - 1000], ['vencido', now - 60000], ['reloj-inválido', now + 1]]);
  extraPlugin.pruneExpiredTimestampMap(map, now, 60000);
  assert.deepEqual([...map], [['vigente', now - 1000]]);

  const record = { vigente: now - 1000, vencido: now - 3600000, inválido: 'not-a-time' };
  extraPlugin.pruneExpiredTimestampRecord(record, now, 3600000);
  assert.deepEqual(record, { vigente: now - 1000 });
});

test('!subir tiktok y !tiktoksubir están registrados como un solo plugin privado del dueño', () => {
  const plugin = require('../plugins/tiktokDelivery');
  assert.equal(plugin.command, '!subir');
  assert.ok(plugin.aliases.includes('!tiktoksubir'));
  assert.equal(plugin.ownerOnly, true);
});

test('!menu y !menú responden en español; !options responde en inglés', async () => {
  const sock = { user: { name: 'Owner' } };
  const render = async (command) => {
    let result;
    await extraPlugin.handler(
      { key: { remoteJid: 'test@s.whatsapp.net' } },
      sock,
      async (content) => { result = content; return { text: content }; },
      false,
      command,
    );
    return result;
  };
  const spanish = await render('!menú');
  assert.ok(spanish.includes('*MENÚ COMPLETO*'));
  assert.ok(spanish.includes('!grupo — datos del grupo'));
  assert.ok(spanish.includes('!cuenta codigo <número>'));
  assert.equal(spanish.includes('*FULL MENU*'), false);
  assert.equal(spanish.includes('group data'), false);
  assert.equal(await render('!menu'), spanish);

  const english = await render('!options');
  assert.ok(english.includes('*FULL MENU*'));
  assert.ok(english.includes('!grupo — group data'));
  assert.ok(english.includes('!cuenta codigo <number>'));
  assert.equal(english.includes('*MENÚ COMPLETO*'), false);
  assert.equal(english.includes('datos del grupo'), false);
});

test('!quiz está disponible públicamente, pero sus rondas solo funcionan en grupos', async () => {
  const replies = [];
  const sock = { user: { name: 'Owner' } };
  const reply = async (content) => { replies.push(content); return content; };
  await extraPlugin.handler({ key: { remoteJid: 'person@test' } }, sock, reply, false, '!quiz');
  assert.match(replies.at(-1), /solo funciona dentro de un grupo/);

  await extraPlugin.handler({
    key: { remoteJid: `quiz-registry-${process.pid}@g.us`, participant: 'member@s.whatsapp.net' },
  }, sock, reply, true, '!quiz A');
  assert.match(replies.at(-1), /No hay una trivia activa/);
  assert.ok(PUBLIC_COMMANDS.has('!quiz'));
});

test('!verdad y !reto se restringen a grupos como indican sus menús', async () => {
  const replies = [];
  const reply = async (text) => replies.push(text);
  const sock = { async groupMetadata() { throw new Error('no debe consultar grupos desde un privado'); } };
  for (const command of ['!verdad', '!reto']) {
    await extraPlugin.handler({ key: { remoteJid: 'private@test' } }, sock, reply, false, command);
    assert.match(replies.at(-1), /solo funciona dentro de un grupo/);
  }
});

test('!comandos documenta stickers, descarga, grupo y todos los juegos RPG solicitados', () => {
  const menu = extraPlugin.publicCommandsMenu();
  for (const command of ['!s+a', '!s —', '!dcg <link>', '!grupo —', '!admins —', '!tagall [aviso]', '!reglas —',
    '!videoinfo <link>', '!perfilinfo <link>', '!encuesta <pregunta>', '!recordatorio <tiempo>', '!recordatorios', '!cancelarrecordatorio <id>',
    '!mp4 —', '!recortar [modo]', '!tomp3 —', '!toimg —', '!ytmp3 <link>', '!s-name', '!verdad', '!reto', '!personalidad', '!quiz',
    '!parejas / !ship', '!kiss / !slap', '!topkiss / !topslap', '!car 1-5', '!perfil [@usuario]', '!aventura', '!trabajar', '!inventario']) {
    assert.ok(menu.includes(command), `el menú debe describir ${command}`);
  }
  assert.match(menu, /Usa !comandos una vez cada hora/);
  assert.match(menu, /!dcg <link>.*720p/);
  assert.equal(menu.includes('!cm1'), false);
  assert.ok(menu.includes('!sacar @usuario1'), 'el menú debe describir !sacar en lote, usable también por administradores del grupo');
  assert.ok(menu.includes('!agregar <número1>'), 'el menú debe describir !agregar en lote, usable también por administradores del grupo');
  assert.ok(menu.includes('!cmgrup'), 'el menú debe mencionar !cmgrup');
  for (const privateCommand of ['!activar', '!eliminar', '!fotogp', '!subir tiktok']) {
    assert.equal(menu.includes(privateCommand), false, `${privateCommand} no debe figurar en el menú público`);
  }
});

test('!menú incluye el catálogo completo con permisos y contexto para comandos públicos y privados', async () => {
  const reply = [];
  await extraPlugin.handler(
    { key: { remoteJid: 'menu-permissions@test' } },
    { user: { name: 'Owner' } },
    async (content) => { reply.push(content); return { text: content }; },
    false,
    '!menú',
  );
  const menu = reply[0];
  for (const entry of [
    '!ajustesgrupo', '!acertijo', '!bingo', '!sacar',
    '!cuentas', '!cuenta', '!cuenta codigo <número>',
    'Públicos', 'Admin del grupo', 'Solo dueño', 'Dueño + admin del grupo + bot admin',
  ]) assert.ok(menu.includes(entry), `el menú completo debe indicar ${entry}`);
  const catalog = menu.slice(menu.indexOf('TODOS LOS COMANDOS REGISTRADOS'));
  const catalogLines = catalog.split('\n');
  assert.ok(catalogLines.includes('│ *Dueño + admin del grupo + bot admin:*'));
  for (const command of ['!eliminar', '!sacar', '!cuentas', '!cuenta']) {
    assert.ok(catalogLines.includes(`│ ✦ ${command}`), `el catálogo debe mostrar ${command} en su propia línea`);
  }
  assert.match(catalog, /│ ✦ !eliminar\n│   < · · · · · · · · >\n│ ✦ !fotogp/);
  assert.match(menu, /│ ✦ !grupo — datos del grupo\n│   < · · · · · · · · >\n│ ✦ !admins/);
  assert.match(menu, /!ytmp3 <link>/);
  assert.match(menu, /!bh grupos si\/no/);
  assert.match(menu, /!bh cuentas no\/todas\/1,3/);
  assert.match(menu, /!bh ejecutar/);
  assert.doesNotMatch(menu, /!bh confirmar/);
  assert.match(menu, /720p/);
});

test('el código solo se pide cuando Baileys ya entregó el evento QR', () => {
  const state = { linked: false, phoneNumber: '50212345678', requested: false };
  assert.equal(shouldRequestPairingCode({ ...state, qr: undefined }), false);
  assert.equal(shouldRequestPairingCode({ ...state, qr: 'qr-payload' }), true);
  assert.equal(shouldRequestPairingCode({ ...state, linked: true, qr: 'qr-payload' }), false);
  assert.equal(shouldRequestPairingCode({ ...state, requested: true, qr: 'qr-payload' }), false);
  assert.equal(shouldRequestPairingCode({ ...state, phoneNumber: '', qr: 'qr-payload' }), false);
});

test('normaliza el código de vinculación y rechaza longitudes incorrectas', () => {
  assert.equal(normalizePairingCode('abcd-1234'), 'ABCD1234');
  assert.throws(() => normalizePairingCode('12345'), /longitud inesperada/);
});

test('npm start usa start.sh en Termux/Linux y mantiene Node directo en Windows', () => {
  const termux = getLaunchCommand('android');
  const linux = getLaunchCommand('linux');
  const windows = getLaunchCommand('win32');
  assert.equal(termux.command, 'bash');
  assert.match(termux.args[0], /start\.sh$/);
  assert.equal(linux.command, 'bash');
  assert.match(linux.args[0], /start\.sh$/);
  assert.equal(windows.command, process.execPath);
  assert.match(windows.args[0], /index\.js$/);
});

test('la carga usa una sola reacción ⏳ fija y cambia a ✅ al terminar', async () => {
  const sent = [];
  let id = 0;
  const sock = {
    async sendMessage(jid, content, options) {
      sent.push({ jid, content, options });
      return { key: content.edit || { remoteJid: jid, id: `loading-${++id}`, fromMe: true } };
    },
  };
  const message = { key: { remoteJid: 'chat@s.whatsapp.net', id: 'request-1' } };
  const loading = createLoadingController(message, sock);
  const reactionDeadline = Date.now() + 1000;
  while (sent.filter((item) => item.content.react).length < 1 && Date.now() < reactionDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.deepEqual(sent.filter((item) => item.content.react).map((item) => item.content.react.text), ['⏳']);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(sent.filter((item) => item.content.react).map((item) => item.content.react.text), ['⏳'], 'no debe repetir ni cambiar la reacción mientras carga');
  await loading.reply('respuesta terminada');
  await loading.finish(true);

  const reactions = sent.filter((item) => item.content.react).map((item) => item.content.react.text);
  assert.deepEqual(reactions, ['⏳', '✅']);
  const edits = sent.filter((item) => item.content.edit).map((item) => item.content.text);
  assert.deepEqual(edits, ['*[bot]* Listo.']);
  assert.ok(sent.some((item) => item.content.text === '*[bot]* Cargando…'));
  assert.ok(sent.some((item) => item.content.text === '*[bot]* respuesta terminada'));
});

test('una respuesta de error termina con ❌ aunque el handler no lance una excepción', async () => {
  const sent = [];
  const sock = { async sendMessage(jid, content) { sent.push({ jid, content }); return { key: { remoteJid: jid, id: 'status' } }; } };
  const message = { key: { remoteJid: 'chat@s.whatsapp.net', id: 'request-error' } };
  const loading = createLoadingController(message, sock);
  const reactionDeadline = Date.now() + 1000;
  while (sent.filter((item) => item.content.react).length < 1 && Date.now() < reactionDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  await loading.reply('No se pudo convertir el archivo.');
  await loading.finish(true);
  assert.deepEqual(sent.filter((item) => item.content.react).map((item) => item.content.react.text), ['⏳', '❌']);
  assert.equal(sent.filter((item) => item.content.edit).at(-1)?.content.text, '*[bot]* Error.');
});

test('!bienvenida on publica el perfil completo del nuevo miembro y off la desactiva', async () => {
  const groupJid = '120363000000000001@g.us';
  const otherGroupJid = '120363000000000002@g.us';
  const memberJid = '15551234567@s.whatsapp.net';
  const previousGroups = getSetting('newWelcomeGroups');
  const previousAllowed = getSetting('allowedGroups');
  const previousEnabled = getSetting('groups');
  const previousChatState = getSetting('newWelcomeGroups')?.[groupJid];
  const sent = [];
  const sock = {
    async groupMetadata() {
      return { participants: [
        { id: '15550000000@s.whatsapp.net', admin: 'admin' },
        { id: memberJid, phoneNumber: '15551234567', name: 'Nuevo integrante' },
      ] };
    },
    async onWhatsApp() { return []; },
    async fetchStatus() { return { status: 'Aquí estoy' }; },
    async profilePictureUrl() { throw new Error('Foto privada'); },
    async sendMessage(jid, content, options) {
      sent.push({ jid, content, options });
      return { key: { remoteJid: jid, id: `welcome-${sent.length}`, fromMe: true } };
    },
  };
  const message = { key: { remoteJid: groupJid, participant: '15550000000@s.whatsapp.net' } };
  const reply = async (text) => ({ text });

  try {
    setSetting('groups', true);
    setSetting('allowedGroups', [...new Set([...(previousAllowed || []), groupJid])]);
    await extraPlugin.handler(message, sock, reply, true, '!bienvenida on');
    assert.equal(getSetting('newWelcomeGroups')[groupJid], true);
    const legacySettings = { ...getSetting('newWelcomeGroups'), [groupJid]: false };
    setSetting('newWelcomeGroups', legacySettings);

    await extraPlugin.onGroupParticipantsUpdate({ id: groupJid, action: 'add', participants: [memberJid] }, sock);
    const welcome = sent.at(-1).content.text;
    assert.ok(welcome.startsWith('*[BOT]* ¡Bienvenido Nuevo integrante!'));
    for (const field of ['Nombre: Nuevo integrante', 'Número: +15551234567', 'Usuario: @15551234567', 'Estado: consultando', 'XP: 0', 'Monedas: 0', 'Inventario: 0 items recolectados', 'Foto: no es pública']) {
      assert.ok(welcome.includes(field), `la bienvenida debe incluir: ${field}`);
    }
    setSetting('allowedGroups', [...new Set([...(getSetting('allowedGroups') || []), otherGroupJid])]);
    await extraPlugin.onGroupParticipantsUpdate({ id: otherGroupJid, action: 'add', participants: [memberJid] }, sock);
    assert.equal(sent.length, 1, 'un grupo permitido pero sin !bienvenida on no debe publicar el perfil');

    const profileMessage = { key: { remoteJid: groupJid, participant: memberJid }, pushName: 'Nuevo integrante' };
    await extraPlugin.handler(profileMessage, sock, reply, true, '!perfil');
    const profile = sent.at(-1).content.text;
    for (const field of ['Nombre: Nuevo integrante', 'Número: +15551234567', 'Usuario: @15551234567', 'XP: 0', 'Monedas: 0', 'Inventario: 0 items recolectados']) {
      assert.ok(profile.includes(field), `!perfil debe incluir: ${field}`);
      assert.ok(welcome.includes(field), `la bienvenida debe coincidir con !perfil: ${field}`);
    }
    assert.ok(profile.includes('Estado: Aquí estoy'));
    assert.ok(welcome.includes('Estado: consultando'));

    await extraPlugin.handler(message, sock, reply, true, '!bienvenida off');
    assert.equal(getSetting('newWelcomeGroups')[groupJid], false);
    const before = sent.length;
    await extraPlugin.onGroupParticipantsUpdate({ id: groupJid, action: 'add', participants: [memberJid] }, sock);
    assert.equal(sent.length, before);
  } finally {
    setSetting('groups', previousEnabled);
    setSetting('allowedGroups', previousAllowed);
    const restored = { ...(previousGroups || {}) };
    if (previousChatState === undefined) delete restored[groupJid];
    else restored[groupJid] = previousChatState;
    setSetting('newWelcomeGroups', restored);
  }
});

test('la bienvenida se procesa por grupo activado y envía perfil aunque no haya foto pública', async () => {
  const groupJid = '120363000000000099@g.us';
  const member = {
    id: 'lid-fallback@lid',
    phoneNumber: '15550000099@s.whatsapp.net',
    name: 'Integrante del evento',
  };
  const previousGroupsEnabled = getSetting('groups');
  const previousAllowed = getSetting('allowedGroups');
  const previousWelcome = getSetting('newWelcomeGroups');
  const sent = [];
  const sock = {
    async groupMetadata() { throw new Error('metadata temporalmente indisponible'); },
    async profilePictureUrl() { throw new Error('la foto no es pública'); },
    async sendMessage(jid, content) { sent.push({ jid, content }); },
  };
  try {
    setSetting('groups', true);
    setSetting('allowedGroups', previousAllowed.filter((id) => id !== groupJid));
    setSetting('newWelcomeGroups', { ...previousWelcome, [groupJid]: true });
    await extraPlugin.onGroupParticipantsUpdate({ id: groupJid, action: 'add', participants: [member] }, sock);
    assert.equal(sent.length, 1);
    assert.match(sent[0].content.text, /¡Bienvenido Integrante del evento!/);
    assert.match(sent[0].content.text, /Número: \+15550000099/);
    assert.match(sent[0].content.text, /!comandos/);
  } finally {
    setSetting('groups', previousGroupsEnabled);
    setSetting('allowedGroups', previousAllowed);
    setSetting('newWelcomeGroups', previousWelcome);
  }
});

test('!bienvenida usa el Contact de cada participante y no reutiliza un perfil para varios ingresos', async () => {
  const groupJid = '120363000000000096@g.us';
  const previousGroupsEnabled = getSetting('groups');
  const previousAllowed = getSetting('allowedGroups');
  const previousWelcome = getSetting('newWelcomeGroups');
  const sent = [];
  const first = {
    id: 'lid-first@lid', phoneNumber: '15550000101@s.whatsapp.net',
    name: 'Ana Primera', notify: 'Ana',
  };
  const second = {
    id: 'lid-second@lid', phoneNumber: '15550000202@s.whatsapp.net',
    name: 'Luis Segundo', notify: 'Luis',
  };
  const sock = {
    async groupMetadata() { return { participants: [first, second] }; },
    async onWhatsApp() { return []; },
    async fetchStatus(jid) { return { status: jid === first.id ? 'Estado de Ana' : 'Estado de Luis' }; },
    async profilePictureUrl() { throw new Error('Foto privada'); },
    async sendMessage(jid, content) { sent.push({ jid, content }); },
  };
  try {
    setSetting('groups', true);
    setSetting('allowedGroups', [...new Set([...previousAllowed, groupJid])]);
    setSetting('newWelcomeGroups', { ...previousWelcome, [groupJid]: true });
    await extraPlugin.onGroupParticipantsUpdate({ id: groupJid, action: 'add', participants: [first, second] }, sock);
    assert.equal(sent.length, 2, 'cada integrante nuevo debe recibir un mensaje propio');
    const firstWelcome = sent[0].content.text;
    const secondWelcome = sent[1].content.text;
    assert.match(firstWelcome, /¡Bienvenido Ana Primera!/);
    assert.match(firstWelcome, /Número: \+15550000101/);
    assert.match(firstWelcome, /Estado: consultando/);
    assert.match(secondWelcome, /¡Bienvenido Luis Segundo!/);
    assert.match(secondWelcome, /Número: \+15550000202/);
    assert.match(secondWelcome, /Estado: consultando/);
    assert.doesNotMatch(firstWelcome, /Luis Segundo|15550000202/);
    assert.doesNotMatch(secondWelcome, /Ana Primera|15550000101/);
  } finally {
    setSetting('groups', previousGroupsEnabled);
    setSetting('allowedGroups', previousAllowed);
    setSetting('newWelcomeGroups', previousWelcome);
  }
});

test('!bienvenida actualiza Estado a los cinco segundos según el recibo del nuevo integrante', async () => {
  const timers = [];
  const originalSetTimeout = global.setTimeout;
  const originalFetch = global.fetch;
  const groupJid = '120363000000000095@g.us';
  const connected = { id: '15550000303@s.whatsapp.net', name: 'Conectado' };
  const disconnected = { id: '15550000404@s.whatsapp.net', name: 'Desconectado' };
  const previousGroupsEnabled = getSetting('groups');
  const previousAllowed = getSetting('allowedGroups');
  const previousWelcome = getSetting('newWelcomeGroups');
  const sent = [];
  let id = 0;
  const sock = {
    async groupMetadata() { return { participants: [connected, disconnected] }; },
    async profilePictureUrl() { return 'https://example.test/profile.jpg'; },
    async sendMessage(jid, content, options) {
      const key = { remoteJid: jid, id: `welcome-status-${++id}`, fromMe: true };
      sent.push({ jid, content, options, key });
      return { key };
    },
  };
  try {
    global.setTimeout = (callback, delay) => {
      const timer = { callback, delay, unref() {} };
      timers.push(timer);
      return timer;
    };
    global.fetch = async () => ({ ok: true, arrayBuffer: async () => Buffer.from('foto de perfil') });
    setSetting('groups', true);
    setSetting('allowedGroups', [...new Set([...previousAllowed, groupJid])]);
    setSetting('newWelcomeGroups', { ...previousWelcome, [groupJid]: true });

    await extraPlugin.onGroupParticipantsUpdate({ id: groupJid, action: 'add', participants: [connected] }, sock);
    const connectedWelcome = sent[0];
    assert.match(connectedWelcome.content.caption, /Estado: consultando/);
    assert.ok(Buffer.isBuffer(connectedWelcome.content.image));
    extraPlugin.onMessageReceiptUpdate([{
      key: connectedWelcome.key,
      receipt: { userJid: connected.id, receiptTimestamp: 123 },
    }]);
    assert.equal(timers[0].delay, 5000);
    timers[0].callback();
    await new Promise((resolve) => setImmediate(resolve));
    const connectedEdit = sent.at(-1);
    assert.deepEqual(connectedEdit.content.edit, connectedWelcome.key);
    assert.match(connectedEdit.content.caption, /Estado: conectado/);
    assert.deepEqual(connectedEdit.content.image, connectedWelcome.content.image);

    await extraPlugin.onGroupParticipantsUpdate({ id: groupJid, action: 'add', participants: [disconnected] }, sock);
    const disconnectedWelcome = sent.at(-1);
    assert.match(disconnectedWelcome.content.caption, /Estado: consultando/);
    assert.ok(Buffer.isBuffer(disconnectedWelcome.content.image));
    assert.equal(timers[1].delay, 5000);
    timers[1].callback();
    await new Promise((resolve) => setImmediate(resolve));
    const disconnectedEdit = sent.at(-1);
    assert.deepEqual(disconnectedEdit.content.edit, disconnectedWelcome.key);
    assert.match(disconnectedEdit.content.caption, /Estado: desconectado/);
    assert.deepEqual(disconnectedEdit.content.image, disconnectedWelcome.content.image);
  } finally {
    global.setTimeout = originalSetTimeout;
    global.fetch = originalFetch;
    setSetting('groups', previousGroupsEnabled);
    setSetting('allowedGroups', previousAllowed);
    setSetting('newWelcomeGroups', previousWelcome);
  }
});

test('la entrada iniciada por !agregar no produce un mensaje de bienvenida automática', async () => {
  const groupJid = '120363000000000098@g.us';
  const memberJid = '15550000098@s.whatsapp.net';
  const previousGroupsEnabled = getSetting('groups');
  const previousAllowed = getSetting('allowedGroups');
  const previousWelcome = getSetting('newWelcomeGroups');
  const sent = [];
  const sock = { async sendMessage(jid, content) { sent.push({ jid, content }); } };
  try {
    setSetting('groups', true);
    setSetting('allowedGroups', previousAllowed.filter((id) => id !== groupJid));
    setSetting('newWelcomeGroups', { ...previousWelcome, [groupJid]: true });
    suppressGroupAction(groupJid, memberJid, 'add');
    await extraPlugin.onGroupParticipantsUpdate({ id: groupJid, action: 'add', participants: [memberJid] }, sock);
    assert.equal(sent.length, 0);
  } finally {
    setSetting('groups', previousGroupsEnabled);
    setSetting('allowedGroups', previousAllowed);
    setSetting('newWelcomeGroups', previousWelcome);
  }
});

test('la salida iniciada por !sacar no produce una despedida automática', async () => {
  const groupJid = '120363000000000097@g.us';
  const memberJid = '15550000097@s.whatsapp.net';
  const previousGroupsEnabled = getSetting('groups');
  const previousAllowed = getSetting('allowedGroups');
  const sent = [];
  const sock = {
    async groupMetadata() { return { participants: [] }; },
    async sendMessage(jid, content) { sent.push({ jid, content }); },
  };
  const message = { key: { remoteJid: groupJid, participant: '15550000001@s.whatsapp.net' } };
  try {
    setSetting('groups', true);
    setSetting('allowedGroups', [...new Set([...previousAllowed, groupJid])]);
    await extraPlugin.handler(message, sock, async () => undefined, true, '!despedida on');
    suppressGroupAction(groupJid, memberJid, 'remove');
    await extraPlugin.onGroupParticipantsUpdate({ id: groupJid, action: 'remove', participants: [memberJid] }, sock);
    assert.equal(sent.length, 0);
  } finally {
    await extraPlugin.handler(message, sock, async () => undefined, true, '!despedida off');
    setSetting('groups', previousGroupsEnabled);
    setSetting('allowedGroups', previousAllowed);
  }
});

test('!antilink elimina enlaces de miembros no administradores cuando el bot tiene permisos', async () => {
  const groupJid = 'audit-antilink-group@g.us';
  const member = '50200000000@s.whatsapp.net';
  const bot = '50299999999@s.whatsapp.net';
  const sent = [];
  const sock = {
    user: { id: bot },
    async groupMetadata() { return { participants: [{ id: member }, { id: bot, admin: 'admin' }] }; },
    async sendMessage(...args) { sent.push(args); },
  };
  const command = { key: { remoteJid: groupJid, participant: bot } };
  try {
    await extraPlugin.handler(command, sock, async () => {}, true, '!antilink on');
    await extraPlugin.onMessage({
      key: { remoteJid: groupJid, participant: member, id: 'linked-message' },
      message: { conversation: 'mira https://example.invalid' },
    }, sock);
    assert.deepEqual(sent[0][1], { delete: { remoteJid: groupJid, participant: member, id: 'linked-message' } });
  } finally {
    await extraPlugin.handler(command, sock, async () => {}, true, '!antilink off');
  }
});
