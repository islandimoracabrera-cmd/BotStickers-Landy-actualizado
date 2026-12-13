'use strict';

const { notifyGroupFinish } = require('./groupFinish');

const ROUND_MS = 90 * 1000;
const COOLDOWN_MS = 10 * 60 * 1000;
const NUMBER_MAX = 75;
const TICKET_SIZE = 5;
const DRAW_SIZE = 5;
const MAX_TICKETS = 40;

function randomIndex(random, length) {
  return Math.min(length - 1, Math.max(0, Math.floor(random() * length)));
}

function randomInt(random, min, max) {
  return min + randomIndex(random, max - min + 1);
}

function isValidTicket(values) {
  return Array.isArray(values) && values.length === TICKET_SIZE
    && values.every((value) => Number.isInteger(value) && value >= 1 && value <= NUMBER_MAX)
    && new Set(values).size === TICKET_SIZE;
}

function drawNumbers(random, size = DRAW_SIZE) {
  const pool = Array.from({ length: NUMBER_MAX }, (_, index) => index + 1);
  const drawn = [];
  while (drawn.length < size) drawn.push(pool.splice(randomIndex(random, pool.length), 1)[0]);
  return drawn.sort((a, b) => a - b);
}

function createGroupBingoService(options = {}) {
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

  function close(groupJid) {
    const game = active.get(groupJid);
    if (!game) return null;
    active.delete(groupJid);
    if (game.timer) cancel(game.timer);
    const drawn = drawNumbers(random);
    const results = [...game.tickets.entries()].map(([jid, numbers]) => ({
      jid,
      numbers,
      hits: numbers.filter((number) => drawn.includes(number)).length,
    }));
    const highest = results.length ? Math.max(...results.map((item) => item.hits)) : 0;
    const tied = highest >= 3 ? results.filter((item) => item.hits === highest) : [];
    const winner = tied.length ? tied[randomIndex(random, tied.length)] : null;
    const rewardRange = highest >= 5 ? [30, 45] : highest === 4 ? [18, 29] : [10, 17];
    const result = {
      drawn,
      tickets: game.tickets.size,
      bestHits: highest,
      tiedWinners: tied.map((item) => item.jid),
      winnerJid: winner?.jid || '',
      matchedNumbers: winner ? winner.numbers.filter((number) => drawn.includes(number)) : [],
      rewardCoins: winner ? randomInt(random, rewardRange[0], rewardRange[1]) : 0,
    };
    game.tickets.clear();
    notifyGroupFinish(onFinish, onFinishError, groupJid, result, game.context);
    return result;
  }

  function start(groupJid, context) {
    if (typeof groupJid !== 'string' || !groupJid.endsWith('@g.us')) {
      return { ok: false, message: 'El bingo solo funciona dentro de un grupo.' };
    }
    const current = active.get(groupJid);
    if (current) {
      return { ok: false, active: true,
        message: `Ya hay un bingo activo con ${current.tickets.size} cartones. Registra el tuyo con !bingo <5 números del 1 al ${NUMBER_MAX}>.` };
    }
    for (const [jid, expiresAt] of cooldowns) {
      if (expiresAt <= now()) cooldowns.delete(jid);
    }
    const nextAt = cooldowns.get(groupJid) || 0;
    if (nextAt > now()) {
      const minutes = Math.ceil((nextAt - now()) / 60000);
      return { ok: false, message: `Este grupo podrá iniciar otro bingo en aproximadamente ${minutes} minuto${minutes === 1 ? '' : 's'}.` };
    }
    const game = { startedAt: now(), tickets: new Map(), context, timer: null };
    active.set(groupJid, game);
    cooldowns.set(groupJid, game.startedAt + cooldownMs);
    game.timer = schedule(() => { close(groupJid); }, roundMs);
    game.timer?.unref?.();
    return { ok: true,
      message: `BINGO DE GRUPO\nCada persona registra un cartón con !bingo 4, 18, 27, 39, 62. Usa cinco números distintos del 1 al ${NUMBER_MAX}. Hay ${Math.ceil(roundMs / 1000)} segundos para entrar y un cartón por persona. Se sortean cinco números; el mejor resultado con tres o más aciertos recibe un premio aleatorio.` };
  }

  function join(groupJid, userJid, numbers) {
    const game = active.get(groupJid);
    if (!game) return { ok: false, message: 'No hay un bingo activo. Escribe !bingo para iniciar uno.' };
    if (now() - game.startedAt >= roundMs) {
      close(groupJid);
      return { ok: false, message: 'El plazo terminó y el sorteo se cerró.' };
    }
    if (typeof userJid !== 'string' || !userJid || userJid === groupJid) {
      return { ok: false, message: 'No pude identificar tu cartón.' };
    }
    if (!isValidTicket(numbers)) {
      return { ok: false, message: `Escribe cinco números distintos del 1 al ${NUMBER_MAX}; por ejemplo: !bingo 4, 18, 27, 39, 62.` };
    }
    if (game.tickets.has(userJid)) return { ok: false, message: 'Ya registraste un cartón para esta ronda.' };
    if (game.tickets.size >= MAX_TICKETS) return { ok: false, message: `El bingo ya llegó al máximo de ${MAX_TICKETS} cartones.` };
    game.tickets.set(userJid, [...numbers]);
    return { ok: true, message: `Cartón registrado. Van ${game.tickets.size}/${MAX_TICKETS}. El sorteo se hará al terminar el tiempo.` };
  }

  function dispose() {
    for (const [groupJid, game] of active) {
      if (game.timer) cancel(game.timer);
      game.tickets.clear();
      active.delete(groupJid);
    }
    cooldowns.clear();
  }

  return { start, join, close, dispose, hasActive: (groupJid) => active.has(groupJid), isValidTicket };
}

module.exports = { createGroupBingoService, isValidTicket, drawNumbers, ROUND_MS, COOLDOWN_MS, NUMBER_MAX, TICKET_SIZE, DRAW_SIZE, MAX_TICKETS };
