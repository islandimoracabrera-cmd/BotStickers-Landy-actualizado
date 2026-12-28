'use strict';

const { notifyGroupFinish } = require('./groupFinish');
const { hasPriority } = require('./ffmpegQueue');

const RIDDLES = [
  { prompt: 'Tengo agujas y no sé coser. ¿Qué soy?', answers: ['reloj'], hints: ['Mido el paso del tiempo.', 'Puedo estar en la pared o en tu muñeca.'] },
  { prompt: 'Cuanto más me quitas, más grande me vuelvo. ¿Qué soy?', answers: ['agujero', 'hoyo'], hints: ['No soy un objeto que puedas guardar.', 'Puedo aparecer al cavar la tierra.'] },
  { prompt: 'Tengo ciudades sin casas, montañas sin árboles y agua sin peces. ¿Qué soy?', answers: ['mapa', 'un mapa'], hints: ['Puedes doblarme o abrirme en una pantalla.', 'Ayudo a encontrar lugares.'] },
  { prompt: 'Me rompo en cuanto dices mi nombre. ¿Qué soy?', answers: ['silencio', 'el silencio'], hints: ['No hago ningún sonido.', 'Muchas personas piden que vuelva cuando hay ruido.'] },
  { prompt: 'Tengo hojas, pero no soy árbol; tengo lomo, pero no soy animal. ¿Qué soy?', answers: ['libro', 'un libro'], hints: ['Puedo contar una historia.', 'Mis hojas tienen palabras.'] },
  { prompt: 'Siempre sube y nunca baja. ¿Qué es?', answers: ['edad', 'la edad'], hints: ['Se cuenta en años.', 'Aumenta cada cumpleaños.'] },
  { prompt: 'Tiene dientes y no come. ¿Qué es?', answers: ['peine', 'un peine'], hints: ['Se usa en el cabello.', 'Sus dientes están en una fila.'] },
  { prompt: 'Viaja por el mundo sin salir de una esquina. ¿Qué es?', answers: ['sello', 'un sello', 'estampilla'], hints: ['Puede ir pegado a un sobre.', 'La oficina postal lo usa.'] },
];

const ROUND_MS = 90 * 1000;
const COOLDOWN_MS = 5 * 60 * 1000;
const MAX_HINTS = 2;
const MAX_ATTEMPTS = 3;
const MAX_PARTICIPANTS = 20;

function normalizeAnswer(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function randomIndex(random, length) {
  return Math.min(length - 1, Math.max(0, Math.floor(random() * length)));
}

function randomInt(random, min, max) {
  return min + randomIndex(random, max - min + 1);
}

function createGroupRiddleService(options = {}) {
  const riddles = Array.isArray(options.riddles) && options.riddles.length ? options.riddles : RIDDLES;
  const now = options.now || Date.now;
  const schedule = options.setTimeout || setTimeout;
  const cancel = options.clearTimeout || clearTimeout;
  const random = options.random || Math.random;
  const roundMs = Number.isSafeInteger(options.roundMs) && options.roundMs > 0 ? options.roundMs : ROUND_MS;
  const cooldownMs = Number.isSafeInteger(options.cooldownMs) && options.cooldownMs >= 0 ? options.cooldownMs : COOLDOWN_MS;
  const onFinish = options.onFinish || (() => {});
  const onFinishError = options.onFinishError || (() => {});
  const active = new Map();
  const cooldowns = new Map();

  function close(groupJid, solvedBy = '') {
    const game = active.get(groupJid);
    if (!game) return null;
    active.delete(groupJid);
    if (game.timer) cancel(game.timer);
    const contributors = [...game.contributors];
    const winnerJid = solvedBy && contributors.length
      ? contributors[randomIndex(random, contributors.length)]
      : '';
    const rewardCoins = winnerJid ? randomInt(random, 10, 25) : 0;
    const result = {
      solved: !!winnerJid,
      answer: game.riddle.answers[0],
      winnerJid,
      rewardCoins,
      hintsUsed: game.hintsUsed,
      participants: contributors.length,
    };
    game.contributors.clear();
    game.attempts.clear();
    notifyGroupFinish(onFinish, onFinishError, groupJid, result, game.context);
    return result;
  }

  function start(groupJid, context) {
    if (typeof groupJid !== 'string' || !groupJid.endsWith('@g.us')) {
      return { ok: false, message: 'El acertijo solo funciona dentro de un grupo.' };
    }
    const current = active.get(groupJid);
    if (current) {
      return { ok: false, active: true,
        message: `Ya hay un acertijo activo: ${current.riddle.prompt}\nResponde con !acertijo <respuesta> o pide una pista con !acertijo pista.` };
    }
    for (const [jid, expiresAt] of cooldowns) {
      if (expiresAt <= now()) cooldowns.delete(jid);
    }
    const nextAt = cooldowns.get(groupJid) || 0;
    if (nextAt > now() && !hasPriority()) {
      const minutes = Math.ceil((nextAt - now()) / 60000);
      return { ok: false, message: `Este grupo podrá jugar otro acertijo en aproximadamente ${minutes} minuto${minutes === 1 ? '' : 's'}.` };
    }
    const riddle = riddles[randomIndex(random, riddles.length)];
    if (!riddle || typeof riddle.prompt !== 'string' || !Array.isArray(riddle.answers)
        || !riddle.answers.length || !Array.isArray(riddle.hints) || riddle.hints.length < MAX_HINTS) {
      return { ok: false, message: 'No hay un acertijo válido disponible.' };
    }
    const game = { riddle, startedAt: now(), contributors: new Set(), attempts: new Map(), hintsUsed: 0, context, timer: null };
    active.set(groupJid, game);
    cooldowns.set(groupJid, game.startedAt + cooldownMs);
    game.timer = schedule(() => { close(groupJid); }, roundMs);
    game.timer?.unref?.();
    return { ok: true,
      message: `ACERTIJO COOPERATIVO\n${riddle.prompt}\n\nCada integrante puede colaborar. Usa !acertijo <respuesta> para probar o !acertijo pista para pedir una de las dos pistas. Tienen ${Math.ceil(roundMs / 1000)} segundos. Si el grupo lo resuelve, se sortea un premio variable entre quienes participaron.` };
  }

  function hint(groupJid, userJid) {
    const game = active.get(groupJid);
    if (!game) return { ok: false, message: 'No hay un acertijo activo. Escribe !acertijo para iniciar uno.' };
    if (now() - game.startedAt >= roundMs) {
      close(groupJid);
      return { ok: false, message: 'El tiempo terminó; el acertijo se cerró sin premio.' };
    }
    if (typeof userJid !== 'string' || !userJid || userJid === groupJid) {
      return { ok: false, message: 'No pude identificar a quien pidió la pista.' };
    }
    if (game.hintsUsed >= MAX_HINTS) return { ok: false, message: 'Ya se mostraron las dos pistas de este acertijo.' };
    if (game.contributors.size < MAX_PARTICIPANTS || game.contributors.has(userJid)) game.contributors.add(userJid);
    const clue = game.riddle.hints[game.hintsUsed];
    game.hintsUsed += 1;
    return { ok: true, message: `Pista ${game.hintsUsed}/${MAX_HINTS}: ${clue}` };
  }

  async function answer(groupJid, userJid, value) {
    const game = active.get(groupJid);
    if (!game) return { ok: false, message: 'No hay un acertijo activo. Escribe !acertijo para iniciar uno.' };
    if (now() - game.startedAt >= roundMs) {
      close(groupJid);
      return { ok: false, message: 'El tiempo terminó; el acertijo se cerró sin premio.' };
    }
    if (typeof userJid !== 'string' || !userJid || userJid === groupJid) {
      return { ok: false, message: 'No pude identificar tu respuesta.' };
    }
    const answerText = normalizeAnswer(value);
    if (!answerText) return { ok: false, message: 'Escribe una respuesta después de !acertijo.' };
    if (!game.contributors.has(userJid) && game.contributors.size >= MAX_PARTICIPANTS) {
      return { ok: false, message: `Ya participan ${MAX_PARTICIPANTS} personas en el sorteo de este acertijo.` };
    }
    const attempts = game.attempts.get(userJid) || 0;
    if (attempts >= MAX_ATTEMPTS) return { ok: false, message: 'Ya usaste tus tres intentos en este acertijo.' };
    game.contributors.add(userJid);
    const matches = game.riddle.answers.some((candidate) => normalizeAnswer(candidate) === answerText);
    if (!matches) {
      game.attempts.set(userJid, attempts + 1);
      return { ok: false, message: `Esa no es la respuesta. Te quedan ${MAX_ATTEMPTS - attempts - 1} intento${MAX_ATTEMPTS - attempts - 1 === 1 ? '' : 's'}.` };
    }
    const result = close(groupJid, userJid);
    return { ok: true, solved: true, result, message: '¡Respuesta correcta! El grupo resolvió el acertijo; el resultado del sorteo se anunciará aquí.' };
  }

  function dispose() {
    for (const [groupJid, game] of active) {
      if (game.timer) cancel(game.timer);
      game.contributors.clear();
      game.attempts.clear();
      active.delete(groupJid);
    }
    cooldowns.clear();
  }

  return { start, hint, answer, close, dispose, hasActive: (groupJid) => active.has(groupJid) };
}

module.exports = { createGroupRiddleService, normalizeAnswer, RIDDLES, ROUND_MS, COOLDOWN_MS, MAX_HINTS, MAX_ATTEMPTS };
