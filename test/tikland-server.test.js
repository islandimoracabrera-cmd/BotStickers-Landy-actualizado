'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTiklandServer } = require('../utils/tiklandServer');

test('la app solo puede comentar con el código y con una cuenta registrada', async (t) => {
  const data = {};
  const sent = [];
  let account = {};
  const server = createTiklandServer({
    store: { data, save() {} },
    loadAccount: () => account,
    createSender: async () => async (text) => { sent.push(text); },
    waitMs: 0,
  });
  const code = server.code();
  const { port } = (await server.start(0)).address();
  t.after(() => server.stop());
  const post = (given) => fetch(`http://127.0.0.1:${port}/comment`, {
    method: 'POST',
    headers: { 'x-tikland-code': given },
    body: JSON.stringify({ username: '@thelandyff', text: 'hola' }),
  });

  assert.equal((await post('MAL')).status, 401);
  assert.equal((await post(code)).status, 409);
  account = { sessionId: 's', ttTargetIdc: 't', apiKey: 'k' };
  assert.equal((await post(code)).status, 200);
  assert.deepEqual(sent, ['hola']);
});
