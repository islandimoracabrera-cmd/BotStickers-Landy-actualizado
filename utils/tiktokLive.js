'use strict';

const logger = require('./logger');

// Los avisos se agrupan para no mandar un mensaje por evento: 45 s son como
// mucho 80 mensajes por hora y así se reduce el riesgo de bloqueo en WhatsApp.
const FLUSH_MS = 45 * 1000;
const MAX_LINES = 25;
const MAX_SESSIONS = 3;

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const format = (value) => (value === undefined || value === null ? 'no disponible' : number(value).toLocaleString('es-ES'));
const clean = (value, max = 200) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);

function parseUsername(value) {
  const text = String(value || '').trim();
  const fromUrl = text.match(/tiktok\.com\/@([\w.]+)/i);
  const name = fromUrl ? fromUrl[1] : text.replace(/^@/, '');
  return /^[\w.]{2,24}$/.test(name) ? name.toLowerCase() : null;
}

// Datos públicos de la página del perfil (incluye el total de "me gusta").
function parseProfileHtml(html) {
  const match = String(html).match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;
  let info;
  try { info = JSON.parse(match[1])?.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo; }
  catch { return null; }
  const stats = info?.statsV2 || info?.stats;
  if (!stats) return null;
  return {
    nickname: info.user?.nickname,
    followers: stats.followerCount,
    following: stats.followingCount,
    likes: stats.heartCount ?? stats.heart,
  };
}

async function fetchProfile(username) {
  const response = await fetch(`https://www.tiktok.com/@${username}`, {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36', 'accept-language': 'es' },
    signal: AbortSignal.timeout(15000),
  });
  return response.ok ? parseProfileHtml(await response.text()) : null;
}

async function createConnection(username) {
  const { TikTokLiveConnection } = await import('tiktok-live-connector');
  return new TikTokLiveConnection(username, {
    processInitialData: false,
    ...(process.env.TIKTOK_API_KEY ? { apiKey: process.env.TIKTOK_API_KEY } : {}),
  });
}

function profileFromRoom(state) {
  const owner = state?.roomInfo?.data?.owner || state?.roomInfo?.owner;
  return {
    nickname: owner?.nickname,
    followers: owner?.follow_info?.follower_count,
    following: owner?.follow_info?.following_count,
  };
}

function createTikTokLiveService(options = {}) {
  const connect = options.createConnection || createConnection;
  const getProfile = options.fetchProfile || fetchProfile;
  const flushMs = options.flushMs || FLUSH_MS;
  const sessions = new Map();
  let socket = null;

  async function send(chatJid, text) {
    try { await socket?.sendMessage(chatJid, { text: `*[bot]* ${text}` }); }
    catch (error) { logger.warn(`TikTok LIVE: no se pudo enviar el aviso: ${error?.message || error}`); }
  }

  function push(session, line) {
    if (session.lines.length < MAX_LINES) session.lines.push(line);
    else session.skipped += 1;
  }

  async function flush(session) {
    if (!session.lines.length) return;
    const lines = session.lines.splice(0);
    const extra = session.skipped ? `\n... y ${session.skipped} avisos más.` : '';
    session.skipped = 0;
    const viewers = session.viewers === undefined ? '' : ` · 👀 ${format(session.viewers)} viendo`;
    await send(session.chatJid, `🔴 LIVE @${session.username}${viewers}\n${lines.join('\n')}${extra}`);
  }

  function summary(session) {
    return `📊 Resumen de @${session.username}\n👀 Espectadores: ${format(session.viewers)} (máximo ${format(session.peak)})\n👥 Vistas totales según TikTok: ${format(session.totalViewers)}\n🎁 Regalos: ${format(session.gifts)} (${format(session.coins)} monedas)`;
  }

  async function close(session, notice) {
    if (sessions.get(session.chatJid) !== session) return false;
    sessions.delete(session.chatJid);
    clearInterval(session.timer);
    try { await session.connection?.disconnect(); } catch {}
    await flush(session);
    if (notice) await send(session.chatJid, `${notice}\n${summary(session)}`);
    return true;
  }

  function listen(session) {
    const { connection } = session;
    const who = (user) => clean(user?.nickname || user?.uniqueId || 'Alguien', 40);
    const key = (user) => String(user?.userId || user?.uniqueId || '');

    connection.on('gift', (data) => {
      const gift = data.giftDetails || {};
      // Los regalos en racha avisan varias veces; solo se cuenta el final.
      if ((gift.giftType === 1 || gift.combo) && !data.repeatEnd) return;
      const count = Math.max(1, number(data.repeatCount));
      const coins = number(gift.diamondCount) * count;
      session.gifts += count;
      session.coins += coins;
      session.coinsByUser.set(key(data.user), (session.coinsByUser.get(key(data.user)) || 0) + coins);
      push(session, `🎁 ${who(data.user)}: ${clean(gift.giftName, 40) || 'regalo'} x${count} (${format(coins)} monedas)`);
    });
    connection.on('chat', (data) => {
      if (session.minCoins === null) return;
      const coins = session.coinsByUser.get(key(data.user)) || 0;
      const comment = clean(data.comment);
      if (coins >= session.minCoins && comment) push(session, `💬 ${who(data.user)}: ${comment}`);
    });
    connection.on('roomUser', (data) => {
      session.viewers = number(data.viewerCount);
      session.peak = Math.max(session.peak || 0, session.viewers);
      if (number(data.totalUser)) session.totalViewers = number(data.totalUser);
    });
    connection.on('streamEnd', () => { void close(session, 'El live terminó.'); });
    connection.on('disconnected', () => { void close(session, 'Se perdió la conexión con el live. Usa !liveconectar para volver.'); });
    connection.on('error', (error) => logger.warn(`TikTok LIVE @${session.username}: ${error?.info || error?.message || error}`));
  }

  async function start(chatJid, input) {
    const username = parseUsername(input);
    if (!username) return 'Uso: !liveconectar @usuario';
    const current = sessions.get(chatJid);
    if (current) return `Este chat ya está conectado a @${current.username}. Usa !livedesconectar primero.`;
    if (sessions.size >= MAX_SESSIONS) return `Ya hay ${MAX_SESSIONS} lives conectados. Desconecta uno primero.`;

    const session = { chatJid, username, lines: [], skipped: 0, minCoins: null, coinsByUser: new Map(), gifts: 0, coins: 0 };
    sessions.set(chatJid, session);
    let state;
    try {
      session.connection = await connect(username);
      listen(session);
      state = await session.connection.connect();
    } catch (error) {
      sessions.delete(chatJid);
      logger.warn(`TikTok LIVE @${username}: ${error?.stack || error}`);
      if (error?.name === 'UserOfflineError') return `@${username} no está en vivo ahora mismo.`;
      return `No pude conectar con el live de @${username}. Revisa el usuario, espera unos minutos e inténtalo otra vez.`;
    }
    if (sessions.get(chatJid) !== session) {
      try { await session.connection.disconnect(); } catch {}
      return null;
    }
    session.timer = setInterval(() => { void flush(session); }, flushMs);
    session.timer.unref?.();

    const room = profileFromRoom(state);
    const page = await getProfile(username).catch(() => null);
    const profile = { ...room, ...page };
    return `✅ Conectado al live de @${username}${profile.nickname ? ` (${clean(profile.nickname, 40)})` : ''}\n👥 Seguidores: ${format(profile.followers)}\n➡️ Siguiendo: ${format(profile.following)}\n❤️ Me gusta del perfil: ${format(profile.likes)}\n\nAvisaré aquí los regalos. Para los comentarios usa !comentarios <monedas mínimas>.`;
  }

  function setComments(chatJid, input) {
    const session = sessions.get(chatJid);
    if (!session) return 'Primero conéctate con !liveconectar @usuario.';
    const value = String(input || '').trim().toLowerCase();
    if (value === 'off') {
      session.minCoins = null;
      return 'Comentarios desactivados. Sigo avisando los regalos.';
    }
    if (!/^\d{1,7}$/.test(value)) return 'Uso: !comentarios <monedas mínimas> (0 = todos) o !comentarios off';
    session.minCoins = Number(value);
    return session.minCoins === 0
      ? 'Enviaré todos los comentarios.'
      : `Enviaré los comentarios de quienes hayan regalado ${format(session.minCoins)} monedas o más desde que me conecté.`;
  }

  async function stop(chatJid) {
    const session = sessions.get(chatJid);
    if (!session) return 'Este chat no está conectado a ningún live.';
    await close(session, 'Me salí del live.');
    return null;
  }

  return { start, setComments, stop, setSocket: (sock) => { socket = sock; } };
}

const tiktokLiveService = createTikTokLiveService();

module.exports = { createTikTokLiveService, tiktokLiveService, parseProfileHtml, parseUsername };
