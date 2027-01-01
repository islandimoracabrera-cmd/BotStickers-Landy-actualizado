'use strict';

const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MAX_LISTED_CHANGES = 15;
// start.sh vuelve a cargarse por completo cuando el bot sale con este código.
const RESTART_EXIT_CODE = 44;

function runCommand(command, args, { cwd = ROOT, timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      cwd, timeout, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }, (error, stdout) => (error ? reject(error) : resolve(String(stdout).trim())));
  });
}

// Mismos pasos que "actualizar-bot" en Termux: buscar, guardar aparte los
// cambios propios, avanzar sin sobrescribir nada e instalar dependencias.
async function updateBot({ run = runCommand } = {}) {
  const git = (...args) => run('git', args);
  try { await git('rev-parse', '--git-dir'); }
  catch { return { status: 'no-git' }; }

  try { await git('-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=15', 'fetch', '-q'); }
  catch { return { status: 'offline' }; }

  const oldHead = await git('rev-parse', 'HEAD');
  if (await git('rev-list', '--count', 'HEAD..@{u}') === '0') return { status: 'up-to-date' };

  // npm reescribe package-lock.json solo; eso no debe bloquear la actualización.
  await git('checkout', '-q', '--', 'package-lock.json').catch(() => {});
  let stashed = false;
  const paths = ['.', ':(exclude).landy-bot.lock*'];
  if (await git('status', '--porcelain', '--', ...paths)) {
    await git('stash', 'push', '-q', '-u', '-m', 'antes de actualizar', '--', ...paths);
    stashed = true;
  }

  try { await git('merge', '--ff-only', '-q', '@{u}'); }
  catch { return { status: 'blocked', stashed }; }

  const range = `${oldHead}..HEAD`;
  const total = Number(await git('rev-list', '--count', '--no-merges', range));
  const log = await git('log', '--no-merges', '--format=%s', '-n', String(MAX_LISTED_CHANGES), range);
  const changes = log ? log.split('\n') : [];

  if (await git('diff', '--name-only', oldHead, 'HEAD', '--', 'package.json', 'package-lock.json')) {
    try { await run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { timeout: 10 * 60 * 1000 }); }
    catch {
      // Sin dependencias la versión nueva podría no arrancar: se vuelve atrás
      // para que el bot siga funcionando y se pueda reintentar.
      await git('reset', '-q', '--keep', oldHead);
      return { status: 'install-failed', stashed };
    }
  }
  return { status: 'updated', total, changes, stashed };
}

function formatUpdateResult(result, { canRestart = true } = {}) {
  const stash = result.stashed ? '\n\nHabía cambios propios en los archivos; se guardaron aparte (git stash list).' : '';
  switch (result.status) {
    case 'no-git': return 'No puedo actualizar: esta carpeta no se instaló con git clone.';
    case 'offline': return 'No se pudo conectar con GitHub. Sigo con la versión instalada.';
    case 'up-to-date': return 'No hay actualizaciones nuevas: ya tienes la última versión.';
    case 'blocked': return `No se pudo actualizar porque la copia local no coincide con GitHub. Revísalo en Termux.${stash}`;
    case 'install-failed': return `No se pudieron instalar las dependencias nuevas. Sigo con la versión anterior; revisa tu internet e inténtalo otra vez.${stash}`;
    default: {
      const list = result.changes.map((change) => `• ${change}`).join('\n');
      const more = result.total > result.changes.length ? `\n... y ${result.total - result.changes.length} cambios más.` : '';
      const restart = canRestart
        ? 'Reiniciando para aplicar los cambios, vuelvo en unos segundos.'
        : 'Reinicia el bot para aplicar los cambios.';
      return `✅ Bot actualizado. Novedades:\n${list}${more}${stash}\n\n${restart}`;
    }
  }
}

module.exports = { updateBot, formatUpdateResult, RESTART_EXIT_CODE };
