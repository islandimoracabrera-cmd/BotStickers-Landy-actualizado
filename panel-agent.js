'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const ROOT = __dirname;
const CONFIG_FILE = path.join(ROOT, '.landy-control.json');
const STATE_FILE = path.join(ROOT, '.landy-agent-state.json');
const AGENT_LOCK_FILE = path.join(ROOT, '.landy-agent.lock');
const AUTH_DIR = path.join(ROOT, 'baileys_auth_info');
const LICENSE_FILE = path.join(ROOT, 'config', 'session-license.json');
const STATUS_FILE = path.join(ROOT, 'config', 'panel-status.json');
const QR_FILE = path.join(ROOT, 'qr.txt');
const SESSION_EXPIRED_FILE = path.join(ROOT, 'config', 'session-expired');
const AGENT_VERSION = '1.0.0';
const MIN_DAYS = 1;
const MAX_DAYS = 2000;

let localConfig = null;
let botChild = null;
let agentLockFd = null;
let shuttingDown = false;
let lastHeartbeatAt = 0;
let lastAgentError = null;

function validateDays(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < MIN_DAYS || n > MAX_DAYS) {
    throw new RangeError(`El plazo debe ser un entero entre ${MIN_DAYS} y ${MAX_DAYS} días.`);
  }
  return n;
}

function normalizePanelUrl(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { throw new Error('Dirección del panel inválida.'); }
  const localHttp = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHttp)) {
    throw new Error('Por seguridad el agente solo admite HTTPS (excepto localhost para pruebas).');
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('La dirección del panel no puede incluir usuario, contraseña, consulta ni fragmento.');
  return url.origin;
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}

function loadConfig() {
  const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  if (!config || typeof config !== 'object' || !config.instanceId || !config.token || !config.baseUrl) {
    throw new Error('La configuración local del agente no es válida. Vuelve a vincularlo desde el panel.');
  }
  config.baseUrl = normalizePanelUrl(config.baseUrl);
  return config;
}

async function requestJson(baseUrl, route, { token, body } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `El panel respondió HTTP ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function enroll(enrollmentToken, baseUrl) {
  const serverUrl = normalizePanelUrl(baseUrl || process.env.BOT_PANEL_URL);
  const result = await requestJson(serverUrl, '/api/agent/enroll', { body: { enrollmentToken } });
  const config = {
    version: 1,
    baseUrl: serverUrl,
    instanceId: result.instanceId,
    token: result.token,
    licenseDays: validateDays(result.licenseDays || 365),
    desiredState: 'running',
    enrolledAt: new Date().toISOString(),
  };
  writeJsonAtomic(CONFIG_FILE, config);
  localConfig = config;
  console.log('Agente vinculado. El token de alta quedó consumido y solo se conserva localmente el token del agente.');
  return result;
}

function detectPlatform() {
  return process.env.PREFIX && process.env.PREFIX.includes('com.termux') ? 'termux' : 'linux';
}

function readLicense() {
  try {
    const store = require(path.join(ROOT, 'config', 'sessionLicense.js')).createSessionLicenseStore(LICENSE_FILE);
    const data = store.read();
    if (!data) return { days: localConfig?.licenseDays || 365, startedAt: null, expiresAt: null, error: null };
    return { days: data.days, startedAt: data.startedAt, expiresAt: data.expiresAt, error: null };
  } catch (error) {
    return { days: localConfig?.licenseDays || 365, startedAt: null, expiresAt: null, error: String(error?.message || error).slice(0, 300) };
  }
}

function readBotStatus() {
  try {
    const data = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
    return {
      state: typeof data.state === 'string' ? data.state : 'unknown',
      at: Number(data.at) || 0,
      code: Number.isFinite(Number(data.code)) ? Number(data.code) : null,
    };
  } catch {
    return { state: 'unknown', at: 0, code: null };
  }
}

function isBotProcessCommand(command) {
  return /(?:^|\s)(?:bash|sh)\s+.*start\.sh(?:\s|$)/.test(command)
    || /(?:^|\s)(?:node|nodejs)(?:\s+[^\s]+)*\s+index\.js(?:\s|$)/.test(command)
    || /(?:^|\s)node\s+.*\/index\.js(?:\s|$)/.test(command);
}

function findBotProcesses() {
  const records = new Map();
  let entries;
  try { entries = fs.readdirSync('/proc'); } catch {
    const lockPid = botLockPid();
    return lockPid && processAlive(lockPid) ? [lockPid] : [];
  }
  for (const item of entries) {
    if (!/^\d+$/.test(item) || Number(item) === process.pid) continue;
    const proc = `/proc/${item}`;
    try {
      const cwd = fs.realpathSync(path.join(proc, 'cwd'));
      const command = fs.readFileSync(path.join(proc, 'cmdline'), 'utf8').replace(/\0/g, ' ').trim();
      const stat = fs.readFileSync(path.join(proc, 'stat'), 'utf8');
      const close = stat.lastIndexOf(')');
      const fields = close < 0 ? [] : stat.slice(close + 1).trim().split(/\s+/);
      const parentPid = Number(fields[1]);
      records.set(Number(item), { cwd, command, parentPid: Number.isInteger(parentPid) ? parentPid : 0 });
    } catch {}
  }
  const selected = new Set();
  for (const [pid, record] of records) {
    if (record.cwd === ROOT && !record.command.includes('panel-agent.js') && isBotProcessCommand(record.command)) selected.add(pid);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [pid, record] of records) {
      if (!selected.has(pid) && selected.has(record.parentPid)) { selected.add(pid); changed = true; }
    }
  }
  const depth = (pid) => {
    let count = 0;
    let current = records.get(pid);
    while (current && selected.has(current.parentPid) && count < 64) { count += 1; current = records.get(current.parentPid); }
    return count;
  };
  const result = [...selected].sort((a, b) => depth(b) - depth(a));
  const lockPid = botLockPid();
  if (lockPid && processAlive(lockPid) && !result.includes(lockPid)) result.push(lockPid);
  return result;
}

function botLockPid() {
  try {
    const lock = path.join(ROOT, '.landy-bot.lock', 'pid');
    const pid = Number(fs.readFileSync(lock, 'utf8').trim());
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch { return null; }
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function isAgentProcess(pid) {
  if (!processAlive(pid)) return false;
  try {
    return fs.realpathSync(path.join('/proc', String(pid), 'cwd')) === ROOT
      && fs.readFileSync(path.join('/proc', String(pid), 'cmdline'), 'utf8').includes('panel-agent.js');
  } catch {
    return true;
  }
}

function acquireAgentLock() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(AGENT_LOCK_FILE, 'wx', 0o600);
      fs.writeFileSync(fd, `${process.pid}\n`);
      fs.fsyncSync(fd);
      agentLockFd = fd;
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let pid = null;
      try { pid = Number(fs.readFileSync(AGENT_LOCK_FILE, 'utf8').trim()); } catch {}
      if (Number.isInteger(pid) && pid > 1 && isAgentProcess(pid)) {
        throw new Error('Ya hay un agente de control ejecutándose en esta carpeta.');
      }
      try { fs.unlinkSync(AGENT_LOCK_FILE); } catch (unlinkError) {
        throw new Error(`No se pudo recuperar el lock del agente: ${unlinkError.message}`);
      }
    }
  }
  throw new Error('No se pudo adquirir el lock exclusivo del agente.');
}

function releaseAgentLock() {
  if (agentLockFd !== null) {
    try { fs.closeSync(agentLockFd); } catch {}
    agentLockFd = null;
  }
  try {
    if (Number(fs.readFileSync(AGENT_LOCK_FILE, 'utf8').trim()) === process.pid) fs.unlinkSync(AGENT_LOCK_FILE);
  } catch {}
}

function persistStoppedConfig(config = localConfig, file = CONFIG_FILE) {
  if (!config) return;
  config.desiredState = 'stopped';
  writeJsonAtomic(file, config);
}

function isBotRunning() {
  return Boolean(botChild && botChild.exitCode === null && botChild.signalCode === null) || findBotProcesses().length > 0;
}

function pidState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return null; }
}

function writeAgentState(pid, state) {
  writeJsonAtomic(STATE_FILE, { pid, state, at: Date.now(), cwd: ROOT });
}

function clearAgentState() {
  try { fs.unlinkSync(STATE_FILE); } catch {}
}

function expiredLicense(license = readLicense()) {
  return fs.existsSync(SESSION_EXPIRED_FILE) || Boolean(license.error)
    || (license.expiresAt !== null && Number.isFinite(license.expiresAt) && Date.now() >= license.expiresAt);
}

function ensureLocalLicense(days) {
  const licenseModule = require(path.join(ROOT, 'config', 'sessionLicense.js'));
  const store = licenseModule.createSessionLicenseStore(LICENSE_FILE);
  if (fs.existsSync(LICENSE_FILE)) {
    const existing = store.read();
    if (existing) return existing;
    throw new Error('No se pudo validar la licencia local existente.');
  }
  store.setDays(validateDays(days));
}

function spawnBot() {
  const existing = findBotProcesses();
  if (existing.length) {
    console.log('Ya hay un proceso del bot en esta carpeta; se evitará iniciar una copia duplicada.');
    return { started: false, existing: true };
  }
  const license = readLicense();
  if (license.error) throw new Error(`Licencia local inválida: ${license.error}`);
  if (expiredLicense(license)) throw new Error('La licencia local está vencida. Renuévala desde el panel antes de iniciar; puede requerir una nueva vinculación.');
  ensureLocalLicense(localConfig.licenseDays);
  console.log('Iniciando el bot local. QR y códigos, si hicieran falta, solo aparecerán en esta terminal.');
  const child = spawn('bash', ['start.sh'], {
    cwd: ROOT,
    detached: process.platform !== 'win32',
    env: { ...process.env, BOT_NO_UPDATE_CHECK: '1', BOT_PANEL_AGENT: '1' },
    stdio: [process.stdin.isTTY ? 'inherit' : 'ignore', 'inherit', 'inherit'],
    windowsHide: true,
  });
  botChild = child;
  writeAgentState(child.pid, 'running');
  child.once('error', (error) => {
    lastAgentError = `No se pudo iniciar el bot: ${error.message.slice(0, 250)}`;
    console.error(lastAgentError);
    botChild = null;
    clearAgentState();
  });
  child.once('exit', (code, signal) => {
    if (botChild === child) botChild = null;
    clearAgentState();
    console.log(`Proceso del bot finalizado (${signal || code || 0}). El agente seguirá reportando estado.`);
  });
  return { started: true, pid: child.pid };
}

async function stopBot() {
  const pids = findBotProcesses();
  if (botChild && botChild.exitCode === null && botChild.signalCode === null) {
    const child = botChild;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
    const completed = await Promise.race([exited.then(() => true), delay(20_000).then(() => false)]);
    if (!completed && child.exitCode === null) {
      try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
      await Promise.race([exited, delay(2_000)]);
    }
  } else if (pids.length) {
    // The user may have launched start.sh manually before registering the agent.
    for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
    await delay(2_000);
    for (const pid of pids) { if (processAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch {} } }
  }
  clearAgentState();
  return !isBotRunning();
}

function runGit(args, options = {}) {
  const result = spawnSync('git', ['-C', ROOT, ...args], {
    encoding: 'utf8',
    timeout: options.timeout || 180_000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || `Git terminó con código ${result.status}.`).trim().slice(0, 700));
  return result.stdout || '';
}

async function updateBot() {
  const status = runGit(['status', '--porcelain']);
  if (status.trim()) throw new Error('Hay cambios locales sin guardar. No se actualizará para no sobrescribirlos.');
  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  if (branch !== 'main') throw new Error(`La rama actual es ${branch}; cambia a main antes de usar el actualizador del panel.`);
  const previous = runGit(['rev-parse', 'HEAD']).trim();
  runGit(['fetch', '--quiet', 'origin', 'main']);
  const ahead = spawnSync('git', ['-C', ROOT, 'merge-base', '--is-ancestor', 'HEAD', 'FETCH_HEAD'], { encoding: 'utf8', timeout: 30_000 });
  if (ahead.status !== 0) throw new Error('La rama local no permite una actualización fast-forward segura. Revisa Git manualmente.');
  const changedFiles = runGit(['diff', '--name-only', 'HEAD', 'FETCH_HEAD']).split(/\r?\n/).filter(Boolean);
  runGit(['merge', '--ff-only', 'FETCH_HEAD']);
  if (changedFiles.includes('package-lock.json') || changedFiles.includes('package.json')) {
    const install = spawnSync('npm', ['--prefix', ROOT, 'install', '--omit=dev', '--no-audit', '--no-fund'], {
      encoding: 'utf8', timeout: 240_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    });
    if (install.error || install.status !== 0) {
      const cause = (install.stderr || install.error?.message || 'error npm').trim().slice(0, 450);
      try {
        runGit(['reset', '--hard', previous]);
        const restore = spawnSync('npm', ['--prefix', ROOT, 'install', '--omit=dev', '--no-audit', '--no-fund'], {
          encoding: 'utf8', timeout: 240_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
        });
        if (restore.error || restore.status !== 0) throw new Error((restore.stderr || restore.error?.message || 'falló npm al restaurar').trim().slice(0, 300));
      } catch (rollbackError) {
        throw new Error(`Falló npm install (${cause}) y también la recuperación local (${rollbackError.message}). Mantén el bot detenido y revisa el dispositivo.`);
      }
      throw new Error(`La actualización falló al instalar dependencias (${cause}). Se restauró el código a ${previous.slice(0, 8)} y se reinstalaron las dependencias anteriores.`);
    }
  }
  return `Actualizado desde la rama main (${previous.slice(0, 8)} → ${runGit(['rev-parse', '--short', 'HEAD']).trim()}).`;
}

async function applyCommand(command) {
  const payload = command.payload && typeof command.payload === 'object' ? command.payload : {};
  if (command.kind === 'start') {
    localConfig.desiredState = 'running';
    writeJsonAtomic(CONFIG_FILE, localConfig);
    const result = spawnBot();
    return { ok: true, message: result.existing ? 'El bot ya estaba en ejecución; no se abrió una segunda copia.' : 'El bot se inició en el dispositivo.' };
  }
  if (command.kind === 'stop') {
    localConfig.desiredState = 'stopped';
    writeJsonAtomic(CONFIG_FILE, localConfig);
    const stopped = await stopBot();
    return { ok: stopped, message: stopped ? 'Bot pausado; las credenciales locales se conservaron.' : 'No se pudo confirmar que el proceso se haya detenido.' };
  }
  if (command.kind === 'unlink') {
    localConfig.desiredState = 'disabled';
    writeJsonAtomic(CONFIG_FILE, localConfig);
    const stopped = await stopBot();
    if (!stopped) throw new Error('No se detuvo el bot; no se borraron credenciales.');
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    try { fs.unlinkSync(QR_FILE); } catch {}
    try { fs.unlinkSync(SESSION_EXPIRED_FILE); } catch {}
    writeJsonAtomic(STATUS_FILE, { state: 'unlinked', at: Date.now() });
    return { ok: true, message: 'Credenciales locales borradas. Para cerrar el dispositivo remoto, elimínalo también desde Dispositivos vinculados en WhatsApp.' };
  }
  if (command.kind === 'renew') {
    const days = validateDays(payload.days);
    const wasRunning = isBotRunning();
    if (wasRunning && !(await stopBot())) throw new Error('No se pudo pausar el bot; no se cambió la licencia.');
    const licenseModule = require(path.join(ROOT, 'config', 'sessionLicense.js'));
    const store = licenseModule.createSessionLicenseStore(LICENSE_FILE);
    store.setDays(days);
    try { fs.unlinkSync(SESSION_EXPIRED_FILE); } catch {}
    localConfig.licenseDays = days;
    writeJsonAtomic(CONFIG_FILE, localConfig);
    if (wasRunning && localConfig.desiredState === 'running') spawnBot();
    return { ok: true, message: `Plazo renovado a ${days} días desde la próxima conexión WhatsApp.${wasRunning ? ' El bot se reinició.' : ' La instancia sigue pausada.'}` };
  }
  if (command.kind === 'update') {
    const wasRunning = isBotRunning();
    if (wasRunning && !(await stopBot())) throw new Error('No se pudo pausar el bot; no se aplicó la actualización.');
    try {
      const message = await updateBot();
      if (wasRunning && localConfig.desiredState === 'running') spawnBot();
      return { ok: true, message: `${message}${wasRunning ? ' Se reinició el proceso.' : ' El proceso permanece detenido.'}` };
    } catch (error) {
      if (wasRunning && localConfig.desiredState === 'running') {
        try { spawnBot(); } catch {}
      }
      throw error;
    }
  }
  throw new Error('Tipo de orden no permitido.');
}

async function postCommandResult(commandId, ok, message) {
  return requestJson(localConfig.baseUrl, '/api/agent/command-result', {
    token: localConfig.token,
    body: { commandId, ok, message: String(message || '').slice(0, 1800) },
  });
}

async function heartbeat() {
  const license = readLicense();
  const status = readBotStatus();
  const processRunning = isBotRunning();
  const whatsappConnected = processRunning && status.state === 'online';
  const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return requestJson(localConfig.baseUrl, '/api/agent/heartbeat', {
    token: localConfig.token,
    body: {
      agentVersion: AGENT_VERSION,
      botVersion: String(packageJson.version || 'unknown').slice(0, 32),
      platform: detectPlatform(),
      processRunning,
      whatsappConnected,
      licenseDays: license.days,
      licenseStartedAt: license.startedAt,
      licenseExpiresAt: license.expiresAt,
      lastError: lastAgentError || license.error,
    },
  });
}

async function runAgent() {
  if (!localConfig) localConfig = loadConfig();
  try { ensureLocalLicense(localConfig.licenseDays); }
  catch (error) { lastAgentError = `Licencia local inválida: ${String(error.message).slice(0, 300)}`; }
  console.log(`Agente activo para la instancia ${localConfig.instanceId}. Mantén esta terminal abierta.`);
  console.log('Para detener el agente pulsa Ctrl+C; el proceso del bot también se pausará sin borrar su sesión.');

  while (!shuttingDown) {
    try {
      const state = await heartbeat();
      lastHeartbeatAt = Date.now();
      if (state.desiredState && localConfig.desiredState !== state.desiredState) {
        localConfig.desiredState = state.desiredState;
        writeJsonAtomic(CONFIG_FILE, localConfig);
      }
      if (localConfig.desiredState === 'running' && !isBotRunning() && !expiredLicense()) {
        try { spawnBot(); lastAgentError = null; } catch (error) { lastAgentError = String(error.message).slice(0, 400); }
      }
      const response = await requestJson(localConfig.baseUrl, '/api/agent/next-command', { token: localConfig.token });
      if (response.command) {
        let outcome;
        try { outcome = await applyCommand(response.command); }
        catch (error) { outcome = { ok: false, message: String(error?.message || error).slice(0, 1600) }; }
        if (!outcome.ok) lastAgentError = outcome.message;
        else lastAgentError = null;
        try { await postCommandResult(response.command.id, outcome.ok, outcome.message); }
        catch (error) { console.error(`No se pudo confirmar la orden en el panel: ${String(error.message).slice(0, 180)}`); }
      }
    } catch (error) {
      if (error.status === 401) {
        console.error('El agente fue revocado por el panel. Deteniendo el bot por seguridad.');
        persistStoppedConfig();
        try { await stopBot(); } catch {}
        process.exitCode = 1;
        return;
      }
      console.error(`No se pudo contactar el panel; se reintentará: ${String(error.message || error).slice(0, 200)}`);
    }
    await delay(5000);
  }
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal}: deteniendo agente y pausando el bot; las credenciales se conservan.`);
  await stopBot();
  process.exit(0);
}

async function main(argv) {
  acquireAgentLock();
  const enrollIndex = argv.indexOf('--enroll');
  const serverIndex = argv.indexOf('--server');
  const serverUrl = serverIndex >= 0 ? argv[serverIndex + 1] : process.env.BOT_PANEL_URL;
  if (enrollIndex >= 0) {
    const token = argv[enrollIndex + 1];
    if (!token || token.startsWith('--')) throw new Error('Uso: BOT_PANEL_URL=https://panel node panel-agent.js --enroll TOKEN_DE_UN_SOLO_USO');
    await enroll(token, serverUrl);
  }
  await runAgent();
}

if (require.main === module) {
  process.once('exit', releaseAgentLock);
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
  main(process.argv.slice(2)).catch((error) => {
    console.error(`No se pudo iniciar el agente: ${String(error.message || error).slice(0, 400)}`);
    releaseAgentLock();
    process.exitCode = 1;
  });
}

module.exports = { validateDays, normalizePanelUrl, readBotStatus, readLicense, isBotProcessCommand };
