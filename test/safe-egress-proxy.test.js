'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const {
  resolvePublicAddresses,
  validatePublicDownloadUrl,
  startSafeEgressProxy,
  safeDownloaderArgs,
  proxyRunner,
  fetchPublicUrl,
  checkProxyTarget,
} = require('../utils/safeEgressProxy');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test('valida cada dirección DNS y rechaza respuestas mixtas público/privado', async () => {
  await assert.rejects(resolvePublicAddresses('rebind.example', {
    lookup: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.7', family: 4 },
    ],
  }), /host privado o reservado/);
  await assert.rejects(validatePublicDownloadUrl('https://media.example/video', {
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
  }), /host privado o reservado/);
});

test('validador limita URL a HTTP/HTTPS público y puertos normales', async () => {
  await assert.rejects(validatePublicDownloadUrl('ftp://example.com/x'), /URL no permitida/);
  await assert.rejects(validatePublicDownloadUrl('http://example.com:8080/x'), /puerto HTTP no permitido/);
  assert.throws(() => checkProxyTarget(new URL('https://example.com:80/x')), /destino HTTP no permitido/);
});

test('proxy rechaza solicitudes HTTP y CONNECT a loopback', async () => {
  const proxy = await startSafeEgressProxy();
  try {
    const status = await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: new URL(proxy.url).port,
        method: 'GET',
        path: 'http://127.0.0.1/private',
        headers: { host: '127.0.0.1' },
      }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      request.once('error', reject);
      request.end();
    });
    assert.equal(status, 403);

    const connectStatus = await new Promise((resolve, reject) => {
      const socket = net.connect(Number(new URL(proxy.url).port), '127.0.0.1');
      let data = '';
      const timer = setTimeout(() => reject(new Error('proxy CONNECT timeout')), 2000);
      socket.once('connect', () => socket.write('CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\n\r\n'));
      socket.on('data', (chunk) => {
        data += chunk.toString();
        if (data.includes('\r\n\r\n')) {
          clearTimeout(timer);
          socket.destroy();
          resolve(data.split('\r\n', 1)[0]);
        }
      });
      socket.once('error', (error) => { clearTimeout(timer); reject(error); });
    });
    assert.match(connectStatus, /^HTTP\/1\.1 403/);
  } finally {
    await proxy.close();
  }
});

test('el proxy cierra el upstream si el cliente aborta una respuesta HTTP en curso', async () => {
  let upstreamClosed = false;
  const upstreamServer = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.write('primer bloque\n');
    const interval = setInterval(() => response.write('siguiente bloque\n'), 10);
    response.on('close', () => {
      upstreamClosed = true;
      clearInterval(interval);
    });
  });
  const upstreamPort = await listen(upstreamServer);
  let proxy;
  let clientRequest;
  try {
    proxy = await startSafeEgressProxy({
      allowedHttpPorts: new Set([upstreamPort]),
      resolvePublicAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('proxy response timeout')), 2000);
      clientRequest = http.request({
        hostname: '127.0.0.1',
        port: Number(new URL(proxy.url).port),
        method: 'GET',
        path: `http://origin.example:${upstreamPort}/stream`,
        headers: { host: `origin.example:${upstreamPort}` },
      }, (response) => {
        response.once('error', () => {});
        response.once('data', () => {
          clearTimeout(timer);
          response.destroy();
          clientRequest.destroy();
          resolve();
        });
      });
      clientRequest.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      clientRequest.end();
    });

    const deadline = Date.now() + 2000;
    while (!upstreamClosed && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(upstreamClosed, true, 'el servidor de origen debe ver cerrada su conexión');
  } finally {
    clientRequest?.destroy();
    await proxy?.close();
    upstreamServer.closeAllConnections?.();
    await close(upstreamServer);
  }
});

test('fetch sigue redirects solo después de resolver y validar el nuevo host', async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(302, { location: 'http://127.0.0.1/private' });
    response.end();
  });
  const port = await listen(server);
  try {
    await assert.rejects(fetchPublicUrl(`http://origin.example:${port}/start`, {
      allowedHttpPorts: new Set([80, port]),
      resolvePublicAddresses: async (hostname) => {
        if (hostname === 'origin.example') return [{ address: '127.0.0.1', family: 4 }];
        throw new Error('host privado o reservado no permitido');
      },
    }), /host privado o reservado/);
  } finally {
    await close(server);
  }
});

test('argumentos seguros de yt-dlp ignoran la configuración del usuario y fijan el proxy', () => {
  assert.deepEqual(safeDownloaderArgs(['--no-playlist', '--', 'https://example.com/video'], 'http://127.0.0.1:1234'), [
    '--ignore-config', '--no-cookies', '--proxy', 'http://127.0.0.1:1234',
    '--no-playlist', '--', 'https://example.com/video',
  ]);
});

test('proxyRunner fuerza el entorno yt-dlp y neutraliza un NO_PROXY heredado', () => {
  let call;
  const proxyUrl = 'http://127.0.0.1:43210';
  const runner = (...args) => { call = args; };
  const callback = () => {};
  proxyRunner(runner, proxyUrl)('yt-dlp', safeDownloaderArgs(['--quiet'], proxyUrl), {
    timeout: 1000,
    env: { CUSTOM_VALUE: 'preserved', HTTPS_PROXY: 'http://untrusted:8080', NO_PROXY: '*' },
  }, callback);

  assert.equal(call[0], 'yt-dlp');
  assert.deepEqual(call[1], ['--ignore-config', '--no-cookies', '--proxy', proxyUrl, '--quiet']);
  assert.equal(call[2].timeout, 1000);
  assert.equal(call[2].env.CUSTOM_VALUE, 'preserved');
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    assert.equal(call[2].env[key], proxyUrl);
  }
  assert.equal(call[2].env.NO_PROXY, '');
  assert.equal(call[2].env.no_proxy, '');
  assert.equal(call[3], callback);
});
