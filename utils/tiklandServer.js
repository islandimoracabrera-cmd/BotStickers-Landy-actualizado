'use strict';

// Permite que la app Tikland (en este mismo teléfono) comente en tu live con la
// cuenta conectada con "npm run conectar-tiktok". Solo escucha en 127.0.0.1 y
// exige el código que entrega "!tikland codigo".
const crypto = require('crypto');
const http = require('http');
const { createStore } = require('./jsonStore');
const { loadAccount } = require('./tiktokAccount');
const { createSender, parseUsername } = require('./tiktokLive');

const PORT = 8788;
const WAIT_MS = 3000;

function createTiklandServer(options = {}) {
  const store = options.store || null;
  const getStore = () => store || createStore('tikland-codigo.json', {});
  const getAccount = options.loadAccount || loadAccount;
  const makeSender = options.createSender || createSender;
  let server = null;
  let lastSent = 0;
  let cached = null;

  const savedCode = () => getStore().data.code || null;

  function code() {
    const current = getStore();
    if (!current.data.code) {
      current.data.code = crypto.randomBytes(4).toString('hex').toUpperCase();
      current.save();
    }
    return current.data.code;
  }

  const ready = () => {
    const account = getAccount();
    return Boolean(account.sessionId && account.ttTargetIdc && account.apiKey);
  };

  async function comment(username, text) {
    const user = parseUsername(String(username || ''));
    const content = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 150);
    if (!user || !content) return [400, 'Falta el usuario o el texto.'];
    if (!ready()) return [409, 'Falta registrar la cuenta que comenta: en Termux ejecuta npm run conectar-tiktok'];
    if (Date.now() - lastSent < (options.waitMs ?? WAIT_MS)) return [429, 'Espera unos segundos antes de comentar otra vez.'];
    lastSent = Date.now();
    try {
      if (cached?.user !== user) cached = { user, send: await makeSender(user, getAccount()) };
      await cached.send(content);
      return [200, 'Comentario enviado.'];
    } catch (error) {
      cached = null;
      return [502, `No se pudo comentar: ${String(error?.message || error).slice(0, 120)}`];
    }
  }

  async function handle(request, response) {
    const answer = (status, message) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ ok: status === 200, message }));
    };
    const expected = savedCode();
    const given = String(request.headers['x-tikland-code'] || '').toUpperCase();
    if (!expected || given !== expected) return answer(401, 'Código incorrecto. Pídelo con !tikland codigo');
    if (request.method === 'GET' && request.url === '/status') {
      return answer(200, ready()
        ? 'Bot conectado y listo para comentar.'
        : 'Bot conectado, pero falta la cuenta que comenta: npm run conectar-tiktok');
    }
    if (request.method !== 'POST' || request.url !== '/comment') return answer(404, 'No existe.');
    let raw = '';
    for await (const chunk of request) {
      raw += chunk;
      if (raw.length > 2000) return answer(413, 'Texto demasiado largo.');
    }
    let body;
    try { body = JSON.parse(raw); } catch { return answer(400, 'Datos no válidos.'); }
    return answer(...await comment(body.username, body.text));
  }

  function start(port = PORT) {
    if (server) return Promise.resolve(server);
    server = http.createServer((request, response) => {
      handle(request, response).catch(() => { response.destroy(); });
    });
    return new Promise((resolve, reject) => {
      server.once('error', (error) => { server = null; reject(error); });
      server.listen(port, '127.0.0.1', () => { server.unref(); resolve(server); });
    });
  }

  function stop() {
    server?.close();
    server = null;
  }

  // Al arrancar el bot: solo escucha si ya se pidió un código.
  const resume = () => { if (savedCode()) start().catch(() => {}); };

  return { start, stop, resume, code };
}

module.exports = { createTiklandServer, tiklandServer: createTiklandServer() };
