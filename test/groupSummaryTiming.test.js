'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const extra = require('../plugins/extra');

test('!grupo actualiza el conteo de recibido/visto en varias etapas en vez de una sola a los 5 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const jid = 'audit-group-timing@g.us';
  const participants = [
    { id: '50211111111@s.whatsapp.net', admin: 'admin' },
    { id: '50222222222@s.whatsapp.net', admin: null },
  ];
  const edits = [];
  const sock = {
    async groupMetadata() { return { subject: 'Grupo de prueba', participants }; },
    async sendMessage(toJid, content, options) {
      if (content.edit) {
        edits.push(content);
        return;
      }
      return { key: { remoteJid: toJid, id: 'sent-1' } };
    },
  };
  const reply = async (text) => sock.sendMessage(jid, { text }, {});
  // La primera respuesta se envía directamente (no es una edición), así que se simula aparte.
  const sent = { key: { remoteJid: jid, id: 'sent-1' } };
  const originalReply = reply;
  const replyWrapper = async (text) => { await originalReply(text); return sent; };

  await extra.handler({ key: { remoteJid: jid } }, sock, replyWrapper, true, '!grupo');

  // Nada se ha editado todavía: ambas actualizaciones están programadas.
  assert.equal(edits.length, 0);

  extra.onMessageReceiptUpdate?.([{ key: sent.key, receipt: { userJid: participants[1].id } }]);

  const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

  t.mock.timers.tick(20000);
  await flush();
  assert.equal(edits.length, 1, 'debe haber una actualización a los 20 s, no a los 5 s');
  assert.match(edits[0].text, /No le llegó \(aún\)/);
  assert.match(edits[0].text, /Recibido: \*1\*/);
  assert.match(edits[0].text, /Visto: \*0\*/);
  assert.match(edits[0].text, /Total: \*1\*/);

  t.mock.timers.tick(40000);
  await flush();
  assert.equal(edits.length, 2, 'debe haber una actualización final a los 60 s');
  assert.match(edits[1].text, /Desconectados.*no significa que sigan desconectados/);
});
