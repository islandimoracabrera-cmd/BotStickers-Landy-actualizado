'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const extraPlugin = require('../plugins/extra');

test('reacciona 😏 a bb o amor como palabras completas en mensajes de grupo', async () => {
  const sent = [];
  const sock = { async sendMessage(...args) { sent.push(args); } };
  const cases = ['bb', '¡bb, amor!', 'buenas, amor', 'AMOR'];
  for (let index = 0; index < cases.length; index += 1) {
    const message = {
      key: { remoteJid: 'affection-reaction-group@g.us', participant: `5021111111${index}@s.whatsapp.net`, id: `affection-${index}` },
      message: { conversation: cases[index] },
    };
    await extraPlugin.onMessage(message, sock);
    assert.deepEqual(sent[index], [message.key.remoteJid, {
      react: { text: '😏', key: message.key },
    }]);
  }
  assert.equal(sent.length, cases.length);
});

test('no reacciona si bb o amor aparecen dentro de otra palabra', async () => {
  const sent = [];
  const sock = { async sendMessage(...args) { sent.push(args); } };
  for (const [index, body] of ['bby', 'amoroso', 'bombazo'].entries()) {
    await extraPlugin.onMessage({
      key: { remoteJid: 'affection-boundary-group@g.us', participant: '50211111111@s.whatsapp.net', id: `boundary-${index}` },
      message: { conversation: body },
    }, sock);
  }
  assert.equal(sent.length, 0);
});

test('no reacciona a mensajes propios, comandos ni chats privados', async () => {
  const sent = [];
  const sock = { async sendMessage(...args) { sent.push(args); } };
  const cases = [
    { remoteJid: 'affection-exclusions-group@g.us', participant: '50211111111@s.whatsapp.net', id: 'own', fromMe: true, body: 'bb, amor' },
    { remoteJid: 'affection-exclusions-group@g.us', participant: '50211111111@s.whatsapp.net', id: 'command', body: '!amor' },
    { remoteJid: '50211111111@s.whatsapp.net', id: 'private', body: 'bb' },
  ];
  for (const item of cases) {
    await extraPlugin.onMessage({
      key: { remoteJid: item.remoteJid, participant: item.participant, id: item.id, fromMe: item.fromMe },
      message: { conversation: item.body },
    }, sock);
  }
  assert.equal(sent.length, 0);
});
