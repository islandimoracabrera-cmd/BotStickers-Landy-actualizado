'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { lookup } = require('node:dns/promises');
const { isIP } = require('node:net');
const { Readable } = require('node:stream');

const ALLOWED_HTTP_PORTS = new Set([80]);
const ALLOWED_HTTPS_PORTS = new Set([443]);
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

function isPublicIpAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const [a, b, c] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 168)) return false;
    if (a === 192 && b === 88 && c === 99) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (version === 6) {
    const words = address.toLowerCase().split(':');
    const first = Number.parseInt(words[0] || '0', 16);
    const second = Number.parseInt(words[1] || '0', 16);
    return first >= 0x2000 && first <= 0x3fff
      && !(first === 0x2001 && (second <= 0x01ff || second === 0x0db8))
      && first !== 0x2002 && first !== 0x3fff;
  }
  return false;
}

function normalizeHost(value) {
  return String(value || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function pinnedLookup(address) {
  return (_hostname, optionsOrCallback, maybeCallback) => {
    const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
    const family = address.family || isIP(address.address);
    if (typeof optionsOrCallback === 'object' && optionsOrCallback?.all) {
      callback(null, [{ address: address.address, family }]);
      return;
    }
    callback(null, address.address, family);
  };
}

async function resolvePublicAddresses(hostname, options = {}) {
  const host = normalizeHost(hostname);
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('host local no permitido');
  }
  let addresses;
  if (isIP(host)) addresses = [{ address: host, family: isIP(host) }];
  else {
    try {
      addresses = await (options.lookup || lookup)(host, { all: true, verbatim: true });
    } catch {
      throw new Error('no se pudo resolver el host');
    }
  }
  if (!Array.isArray(addresses) || !addresses.length
      || addresses.some((entry) => !isPublicIpAddress(entry.address))) {
    throw new Error('host privado o reservado no permitido');
  }
  // Primero IPv4: en muchos teléfonos IPv6 no tiene salida y la conexión falla.
  return [...addresses].sort((a, b) => (isIP(a.address) === 4 ? 0 : 1) - (isIP(b.address) === 4 ? 0 : 1));
}

async function validateUrl(value, options = {}) {
  let url;
  try { url = new URL(value); } catch {
    throw Object.assign(new Error('Ese link no es válido.'), { userMsg: 'Ese link no es válido.' });
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw Object.assign(new Error('URL no permitida'), { userMsg: 'Usa un enlace público HTTP o HTTPS, sin usuario ni contraseña.' });
  }
  try { checkProxyTarget(url, options); } catch {
    throw Object.assign(new Error('puerto HTTP no permitido'), { userMsg: 'Por seguridad solo se admiten enlaces públicos HTTP o HTTPS en sus puertos normales.' });
  }
  const hostname = normalizeHost(url.hostname);
  return resolvePublicAddresses(hostname, options).then(() => undefined).catch((error) => {
    const userMsg = error.message === 'no se pudo resolver el host'
      ? 'No pude encontrar ese sitio. Revisa el enlace y prueba otra vez.'
      : 'Por seguridad solo se admiten enlaces a sitios públicos.';
    throw Object.assign(error, { userMsg });
  });
}

function checkProxyTarget(url, options = {}) {
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const allowedPorts = url.protocol === 'https:'
    ? (options.allowedHttpsPorts || ALLOWED_HTTPS_PORTS)
    : (options.allowedHttpPorts || ALLOWED_HTTP_PORTS);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !allowedPorts.has(port)) {
    throw new Error('destino HTTP no permitido');
  }
  return { hostname: normalizeHost(url.hostname), port };
}

function proxyFailure(response) {
  if (response.destroyed) return;
  if (response.headersSent) return response.destroy();
  response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
  response.end('Blocked by the local safe egress proxy.');
}

function startSafeEgressProxy(options = {}) {
  const resolve = options.resolvePublicAddresses || resolvePublicAddresses;
  const server = http.createServer((request, response) => {
    let clientClosed = false;
    let upstream;
    response.once('close', () => {
      clientClosed = true;
      if (!response.writableFinished) upstream?.destroy();
    });
    let target;
    try {
      target = new URL(request.url);
      checkProxyTarget(target, options);
    } catch {
      proxyFailure(response);
      return;
    }
    void (async () => {
      const { hostname, port } = checkProxyTarget(target, options);
      const addresses = await resolve(hostname);
      if (clientClosed || response.destroyed) return;
      const address = addresses[0];
      const transport = target.protocol === 'https:' ? https : http;
      const headers = { ...request.headers, host: target.host };
      delete headers['proxy-authorization'];
      delete headers['proxy-connection'];
      upstream = transport.request({
        protocol: target.protocol,
        hostname,
        port,
        method: request.method,
        path: `${target.pathname}${target.search}`,
        headers,
        agent: false,
        lookup: pinnedLookup(address),
      }, (upstreamResponse) => {
        upstreamResponse.on('error', () => proxyFailure(response));
        response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
        upstreamResponse.pipe(response);
      });
      upstream.on('error', () => proxyFailure(response));
      request.on('aborted', () => upstream.destroy());
      request.pipe(upstream);
    })().catch(() => proxyFailure(response));
  });

  server.on('connect', (request, client, head) => {
    void (async () => {
      const targetUrl = new URL(`https://${request.url}`);
      if (targetUrl.username || targetUrl.password || targetUrl.pathname !== '/') throw new Error('autoridad CONNECT inválida');
      const target = checkProxyTarget(targetUrl, options);
      const addresses = await resolve(target.hostname);
      const upstream = net.connect({ host: addresses[0].address, port: target.port });
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head?.length) upstream.write(head);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
      client.on('close', () => upstream.destroy());
    })().catch(() => {
      if (!client.destroyed) {
        client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      }
    });
  });

  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const address = server.address();
      resolvePromise({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((resolveClose, rejectClose) => {
          server.close((error) => error ? rejectClose(error) : resolveClose());
          server.closeAllConnections?.();
        }),
      });
    });
  });
}

function safeDownloaderArgs(args, proxyUrl) {
  return ['--ignore-config', '--no-cookies', '--proxy', proxyUrl, ...args];
}

function proxyRunner(runner, proxyUrl) {
  return (bin, args, execOptions, callback) => runner(bin, args, {
    ...execOptions,
    env: {
      ...process.env,
      ...(execOptions?.env || {}),
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      ALL_PROXY: proxyUrl,
      http_proxy: proxyUrl,
      https_proxy: proxyUrl,
      all_proxy: proxyUrl,
      NO_PROXY: '',
      no_proxy: '',
    },
  }, callback);
}

async function fetchPublicUrl(value, options = {}) {
  const maxRedirects = Number.isSafeInteger(options.maxRedirects) ? options.maxRedirects : 5;
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) ? options.timeoutMs : 30_000;
  let url;
  try { url = new URL(String(value)); } catch { throw new Error('URL no válida'); }
  let method = options.method || 'GET';
  const resolve = options.resolvePublicAddresses || resolvePublicAddresses;

  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const { hostname, port } = checkProxyTarget(url, options);
    const addresses = await resolve(hostname, options);
    const address = addresses[0];
    const transport = url.protocol === 'https:' ? https : http;
    const response = await new Promise((resolve, reject) => {
      const request = transport.request({
        protocol: url.protocol,
        hostname,
        port,
        method,
        path: `${url.pathname}${url.search}`,
        headers: { ...(options.headers || {}), host: url.host },
        agent: false,
        lookup: pinnedLookup(address),
      }, resolve);
      request.setTimeout(timeoutMs, () => request.destroy(new Error('request timeout')));
      request.once('error', reject);
      request.end();
    });

    const location = response.headers.location;
    if (REDIRECT_CODES.has(response.statusCode) && location) {
      response.resume();
      if (redirect === maxRedirects) throw new Error('demasiadas redirecciones');
      url = new URL(location, url);
      if (response.statusCode === 303 || ((response.statusCode === 301 || response.statusCode === 302) && method !== 'HEAD')) method = 'GET';
      continue;
    }
    const headers = {
      get(name) { return response.headers[String(name).toLowerCase()] ?? null; },
    };
    return {
      ok: response.statusCode >= 200 && response.statusCode < 300,
      status: response.statusCode,
      headers,
      body: response.statusCode === 204 || method === 'HEAD' ? null : Readable.toWeb(response),
      url: url.href,
    };
  }
  throw new Error('demasiadas redirecciones');
}

module.exports = {
  isPublicIpAddress,
  resolvePublicAddresses,
  validatePublicDownloadUrl: validateUrl,
  startSafeEgressProxy,
  safeDownloaderArgs,
  proxyRunner,
  fetchPublicUrl,
  checkProxyTarget,
};
