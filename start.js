'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

function getLaunchCommand(platform = process.platform) {
  if (platform === 'win32') {
    return { command: process.execPath, args: [path.join(__dirname, 'index.js')] };
  }
  return { command: 'bash', args: [path.join(__dirname, 'start.sh')] };
}

function start() {
  const target = getLaunchCommand();
  const child = spawn(target.command, target.args, {
    cwd: __dirname,
    stdio: 'inherit',
    windowsHide: true,
  });
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const forward = (signal) => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill(signal); } catch {}
    }
  };
  for (const signal of signals) process.on(signal, () => forward(signal));

  child.once('error', (error) => {
    console.error(`No se pudo iniciar el bot: ${error.message}`);
    process.exitCode = 1;
  });
  child.once('exit', (code, signal) => {
    process.exitCode = signal ? 1 : (code ?? 1);
  });
}

if (require.main === module) start();

module.exports = { getLaunchCommand };
