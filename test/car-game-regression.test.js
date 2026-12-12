'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const storePath = require.resolve('../utils/jsonStore');
require.cache[storePath] = {
  id: storePath,
  filename: storePath,
  loaded: true,
  exports: {
    createStore(_fileName, defaults) {
      return {
        data: JSON.parse(JSON.stringify(defaults)),
        save() {},
        clone(value) { return JSON.parse(JSON.stringify(value)); },
      };
    },
  },
};
const extraPlugin = require('../plugins/extra');

test('!car menciona solo a participantes mostrados y anuncia una vez al ganador', async () => {
  const group = 'car-regression@g.us';
  const sent = [];
  const sock = {
    async sendMessage(jid, content, options) {
      sent.push({ jid, content, options });
      return { key: { remoteJid: jid, id: `car-${sent.length}`, fromMe: true } };
    },
  };
  const reply = async (content) => content;
  const originalRandom = Math.random;
  Math.random = () => 0;
  try {
    for (let car = 1; car <= 5; car += 1) {
      const message = {
        key: { remoteJid: group, participant: `member-${car}@s.whatsapp.net` },
      };
      await extraPlugin.handler(message, sock, reply, true, `!car ${car}`);
    }
  } finally {
    Math.random = originalRandom;
  }

  assert.equal(sent.length, 5, 'cada voto genera solo su respuesta y la ronda un resultado final');
  for (let index = 0; index < 4; index += 1) {
    assert.deepEqual(
      sent[index].content.mentions,
      Array.from({ length: index + 1 }, (_, participant) => `member-${participant + 1}@s.whatsapp.net`),
      'la respuesta parcial solo menciona a las personas cuyo nombre aparece en el tablero',
    );
  }
  assert.ok(sent.every(({ content }) => !content.edit), 'no se edita repetidamente un mensaje de carga');
  assert.deepEqual(sent[4].content.mentions, ['member-1@s.whatsapp.net'], 'solo se menciona al ganador');
  assert.match(sent[4].content.text, /GANADOR/);
  assert.match(sent[4].content.text, /10 monedas/, 'la semilla determinista debe producir el extremo inferior del premio aleatorio');

  const boardGroup = 'car-board-regression@g.us';
  const boardVoter = 'board-voter@s.whatsapp.net';
  await extraPlugin.handler({
    key: { remoteJid: boardGroup, participant: boardVoter },
  }, sock, reply, true, '!car 2');
  await extraPlugin.handler({
    key: { remoteJid: boardGroup, participant: 'board-reader@s.whatsapp.net' },
  }, sock, reply, true, '!car');
  assert.deepEqual(sent[6].content.mentions, [boardVoter], 'el tablero solo etiqueta a los votantes que muestra');
  assert.match(sent[6].content.text, /Puestos libres: 4/, 'el tablero cuenta los puestos restantes');

  for (const [index, car] of [1, 3, 4, 5].entries()) {
    await extraPlugin.handler({
      key: { remoteJid: boardGroup, participant: `board-${index + 2}@s.whatsapp.net` },
    }, sock, reply, true, `!car ${car}`);
  }
});
