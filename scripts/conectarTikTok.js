'use strict';

// Asistente para Termux: guarda la cuenta de TikTok que comentará en los lives.
const readline = require('readline');
const { saveAccount, deleteAccount } = require('../utils/tiktokAccount');

const clean = (value) => String(value || '').trim().replace(/^["']|["';]+$/g, '');
const CHECKS = {
  sessionId: /^[\w%-]{16,200}$/,
  ttTargetIdc: /^[a-z0-9-]{3,40}$/i,
  apiKey: /^\S{8,300}$/,
};

async function run() {
  if (process.argv[2] === 'borrar') {
    console.log(deleteAccount() ? 'Cuenta de TikTok borrada de este teléfono.' : 'No había ninguna cuenta guardada.');
    return;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (question) => {
    process.stdout.write(question);
    const { value, done } = await lines.next();
    if (done) throw new Error('Cancelado.');
    return clean(value);
  };
  const askValid = async (question, check) => {
    for (;;) {
      const value = await ask(question);
      if (check.test(value)) return value;
      console.log('Ese valor no parece correcto. Cópialo completo e inténtalo otra vez (Ctrl+C para salir).');
    }
  };
  try {
    console.log(`
CONECTAR CUENTA DE TIKTOK PARA COMENTAR

Usa una cuenta SECUNDARIA, nunca la principal.
El "sessionid" vale como tu contraseña: no lo compartas con nadie.
Para enviar comentarios, el bot lo manda al servicio externo Euler Stream.
TikTok puede limitar o bloquear la cuenta por usar herramientas no oficiales.
`);
    if ((await ask('¿Continuar? (si/no): ')).toLowerCase().replace('í', 'i') !== 'si') return console.log('No se guardó nada.');
    console.log(`
Paso 1. En una computadora entra a tiktok.com con la cuenta secundaria.
Paso 2. Pulsa F12 > Application (o Almacenamiento) > Cookies > tiktok.com.
`);
    const sessionId = await askValid('Paso 3. Pega el valor de "sessionid": ', CHECKS.sessionId);
    const ttTargetIdc = await askValid('Paso 4. Pega el valor de "tt-target-idc": ', CHECKS.ttTargetIdc);
    const apiKey = await askValid('Paso 5. Pega tu clave de eulerstream.com: ', CHECKS.apiKey);
    saveAccount({ sessionId, ttTargetIdc, apiKey });
    console.clear();
    console.log('✅ Cuenta guardada en este teléfono. En WhatsApp usa !liveconectar @usuario y luego !graciaslive on.');
    console.log('Para quitarla: npm run conectar-tiktok borrar');
  } finally {
    rl.close();
  }
}

run().catch((error) => { console.error(error.message); process.exitCode = 1; });
