'use strict';

const { notifyGroupFinish } = require('./groupFinish');
const { hasPriority } = require('./ffmpegQueue');

const QUESTIONS = [
  { question: '¿Cuál es el planeta más grande del sistema solar?', options: ['Marte', 'Júpiter', 'Venus', 'Mercurio'], answer: 1 },
  { question: '¿Qué gas absorben las plantas durante la fotosíntesis?', options: ['Oxígeno', 'Helio', 'Dióxido de carbono', 'Hidrógeno'], answer: 2 },
  { question: '¿Cuántos lados tiene un hexágono?', options: ['Cinco', 'Seis', 'Siete', 'Ocho'], answer: 1 },
  { question: '¿En qué continente está Japón?', options: ['Asia', 'Europa', 'África', 'Oceanía'], answer: 0 },
  { question: '¿Cuál es el océano más grande?', options: ['Atlántico', 'Índico', 'Ártico', 'Pacífico'], answer: 3 },
  { question: '¿Qué instrumento mide la temperatura?', options: ['Barómetro', 'Termómetro', 'Cronómetro', 'Higrómetro'], answer: 1 },
  { question: '¿Cuántos minutos hay en dos horas?', options: ['90', '100', '120', '180'], answer: 2 },
  { question: '¿Qué animal es un mamífero?', options: ['Tiburón', 'Delfín', 'Tortuga', 'Pingüino'], answer: 1 },
  { question: '¿Cuál es la capital de Costa Rica?', options: ['San José', 'Managua', 'Tegucigalpa', 'San Salvador'], answer: 0 },
  { question: '¿Qué figura tiene tres lados?', options: ['Cuadrado', 'Pentágono', 'Triángulo', 'Círculo'], answer: 2 },
];

const LETTERS = ['A', 'B', 'C', 'D'];
const ROUND_MS = 90 * 1000;
const COOLDOWN_MS = 5 * 60 * 1000;

function createGroupQuizService(options = {}) {
  const questions = Array.isArray(options.questions) && options.questions.length ? options.questions : QUESTIONS;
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

  function finish(groupJid) {
    const game = active.get(groupJid);
    if (!game) return false;
    active.delete(groupJid);
    if (game.timer) cancel(game.timer);
    let correct = 0;
    const correctVoters = [];
    for (const [userJid, answer] of game.votes) {
      if (answer === game.question.answer) {
        correct += 1;
        correctVoters.push(userJid);
      }
    }
    const winnerJid = correctVoters.length
      ? correctVoters[Math.min(correctVoters.length - 1, Math.floor(random() * correctVoters.length))]
      : '';
    const result = {
      totalVotes: game.votes.size,
      correctVotes: correct,
      answer: LETTERS[game.question.answer],
      answerText: game.question.options[game.question.answer],
      winnerJid,
      rewardCoins: winnerJid ? 5 + Math.min(10, Math.floor(random() * 11)) : 0,
    };
    notifyGroupFinish(onFinish, onFinishError, groupJid, result, game.context);
    game.votes.clear();
    return true;
  }

  function start(groupJid, context) {
    if (typeof groupJid !== 'string' || !groupJid.endsWith('@g.us')) {
      return { ok: false, message: 'La trivia solo funciona dentro de un grupo.' };
    }
    if (active.has(groupJid)) return { ok: false, message: 'Ya hay una trivia activa en este grupo. Responde con !quiz A, B, C o D.' };
    for (const [jid, expiresAt] of cooldowns) {
      if (expiresAt <= now()) cooldowns.delete(jid);
    }
    const nextAt = cooldowns.get(groupJid) || 0;
    const waitMs = nextAt - now();
    if (waitMs > 0 && !hasPriority()) {
      const minutes = Math.ceil(waitMs / 60000);
      return { ok: false, message: `Este grupo podrá iniciar otra trivia en aproximadamente ${minutes} minuto${minutes === 1 ? '' : 's'}.` };
    }
    const index = Math.min(questions.length - 1, Math.floor(random() * questions.length));
    const question = questions[index];
    if (!question || typeof question.question !== 'string' || !Array.isArray(question.options)
        || question.options.length !== 4 || !Number.isInteger(question.answer) || question.answer < 0 || question.answer > 3) {
      return { ok: false, message: 'No hay una pregunta de trivia válida disponible.' };
    }
    const startedAt = now();
    const game = { question, votes: new Map(), context, startedAt, timer: null };
    active.set(groupJid, game);
    cooldowns.set(groupJid, startedAt + cooldownMs);
    game.timer = schedule(() => finish(groupJid), roundMs);
    game.timer?.unref?.();
    const choices = question.options.map((option, i) => `${LETTERS[i]}) ${option}`).join('\n');
    const seconds = Math.ceil(roundMs / 1000);
    return {
      ok: true,
      message: `TRIVIA COOPERATIVA\n${question.question}\n${choices}\n\nTienen ${seconds} segundos. Cada persona puede votar una vez con !quiz A, !quiz B, !quiz C o !quiz D. Al cierre se muestran solo los aciertos y el total de votos; no hay ranking personal.`,
    };
  }

  function answer(groupJid, userJid, value) {
    const game = active.get(groupJid);
    if (!game) return { ok: false, message: 'No hay una trivia activa en este grupo. Escribe !quiz para iniciar una.' };
    if (now() - game.startedAt >= roundMs && game.startedAt !== undefined) {
      finish(groupJid);
      return { ok: false, message: 'El tiempo de la trivia terminó.' };
    }
    const letter = String(value || '').trim().toUpperCase();
    const index = LETTERS.indexOf(letter);
    if (index < 0) return { ok: false, message: 'Usa !quiz A, !quiz B, !quiz C o !quiz D.' };
    if (typeof userJid !== 'string' || !userJid || userJid === groupJid) {
      return { ok: false, message: 'No pude identificar tu participación; vuelve a intentarlo.' };
    }
    if (game.votes.has(userJid)) return { ok: false, message: 'Ya registré tu voto para esta ronda.' };
    game.votes.set(userJid, index);
    return { ok: true, message: 'Voto registrado. El resultado se publica al cerrar la ronda.' };
  }

  function dispose() {
    for (const [groupJid, game] of active) {
      if (game.timer) cancel(game.timer);
      game.votes.clear();
      active.delete(groupJid);
    }
    cooldowns.clear();
  }

  return { start, answer, finish, dispose, hasActive: (groupJid) => active.has(groupJid) };
}

module.exports = { createGroupQuizService, QUESTIONS, ROUND_MS, COOLDOWN_MS };
