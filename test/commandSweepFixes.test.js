'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const baileys = require('../utils/baileys');
const extra = require('../plugins/extra');

test('!tomp3 envía el audio de un video respondido', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }, async (t) => {
  const file = path.join(require('node:os').tmpdir(), `tomp3-test-${process.pid}.wav`);
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=1', file]);
  t.after(() => fs.rmSync(file, { force: true }));
  t.mock.method(baileys, 'downloadContentFromMessage', async () => fs.createReadStream(file));
  // convertCommands toma la función al cargarse: se recarga con el doble activo.
  delete require.cache[require.resolve('../utils/convertCommands')];
  const { convertReplyToMp3: convert } = require('../utils/convertCommands');
  const sent = [];
  const replies = [];
  await convert(
    { key: { remoteJid: 'a@s.whatsapp.net' }, message: { audioMessage: {} } },
    { sendMessage: async (_jid, content) => sent.push(content) },
    async (text) => replies.push(text),
  );
  assert.deepEqual(replies, []);
  assert.ok(sent[0].audio.length > 0);
});

test('los comandos de grupo en privado explican dónde se usan', async () => {
  for (const command of ['!grupo', '!admins', '!tagall', '!reglas', '!antilink', '!kiss', '!ship']) {
    const replies = [];
    await extra.handler(
      { key: { remoteJid: '50211111111@s.whatsapp.net' }, message: { conversation: command } },
      {}, async (text) => replies.push(text), false, command,
    );
    assert.match(replies[0] || '', /solo funciona dentro de un grupo/, command);
  }
});
