'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoadingController } = require('../utils/loadingAnimation');

async function run(text) {
  const sent = [];
  const sock = { async sendMessage(_jid, content) { sent.push(content); return { key: { id: `s${sent.length}` } }; } };
  const loading = createLoadingController({ key: { remoteJid: 'a@s.whatsapp.net', id: text } }, sock);
  await loading.reply(text);
  await loading.finish(true);
  return sent.filter((c) => c.text).map((c) => c.text);
}

test('un aviso de uso incorrecto termina en Error y después de "Cargando…"', async () => {
  for (const text of ['Responde a un sticker con *!toimg*.', 'El video es demasiado grande (máx. 100 MB).', 'Menciona al integrante: !promover @usuario']) {
    const texts = await run(text);
    assert.match(texts[0], /Cargando/, text);
    assert.equal(texts.at(-1), '*[bot]* Error.', text);
  }
});

test('una respuesta correcta sigue terminando en Listo', async () => {
  for (const text of ['Listo, el bot ya funciona en grupos.', 'No hay reglas configuradas en este grupo.', 'Pong. Bot activo.']) {
    assert.equal((await run(text)).at(-1), '*[bot]* Listo.', text);
  }
});
