'use strict';

const logger = require('./logger');
const { createStore } = require('./jsonStore');
const { loadAccount } = require('./tiktokAccount');

// Los avisos se agrupan para no mandar un mensaje por evento: 45 s son como
// mucho 80 mensajes por hora y así se reduce el riesgo de bloqueo en WhatsApp.
const FLUSH_MS = 45 * 1000;
const MAX_LINES = 25;
const MAX_SESSIONS = 3;
const WATCH_MS = 3 * 60 * 1000;
const MAX_WATCHES = 10;
// Agradecimientos: como mucho un comentario cada 25 s, con varios nombres.
const THANKS_MS = 25 * 1000;
const THANKS_MAX_LENGTH = 150;
const THANKS_MAX_QUEUE = 50;
const THANKS_MAX_FAILURES = 2;
const LIKE_GOALS = [10000, 50000, 100000];
// Un mínimo evita que las alertas inunden el chat y WhatsApp bloquee el número.
const MIN_GIFT_ALERT = 100;
const USAGE_WATCH = 'Uso: !livefv @usuario · !livefv lista · !livefv quitar @usuario';

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const goalName = (goal) => (goal % 1000 === 0 ? `${goal / 1000}k` : goal.toLocaleString('es-ES'));
const duration = (ms) => {
  const minutes = Math.floor(ms / 60000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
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
    username: info.user?.uniqueId,
    bio: info.user?.signature,
    verified: info.user?.verified,
    videos: stats.videoCount,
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
  const { apiKey } = loadAccount();
  return new TikTokLiveConnection(username, {
    processInitialData: false,
    ...(apiKey ? { apiKey } : {}),
  });
}

// Conexión aparte, solo para escribir: así la sesión de la cuenta no viaja
// con la conexión que lee el live.
async function createSender(username, account) {
  const { TikTokLiveConnection } = await import('tiktok-live-connector');
  const sender = new TikTokLiveConnection(username, {
    apiKey: account.apiKey,
    session: { cookie: { type: 'cookie', value: { sessionId: account.sessionId, ttTargetIdc: account.ttTargetIdc } } },
  });
  return async (content, roomId) => sender.sendMessage(content, roomId || await sender.fetchRoomId());
}

function thanksMessage(queue) {
  let text = '¡Gracias por seguirme';
  while (queue.length && `${text} @${queue[0]}!`.length <= THANKS_MAX_LENGTH) text += ` @${queue.shift()}`;
  return `${text}!`;
}

async function checkLive(username) {
  const connection = await createConnection(username);
  return connection.fetchIsLive();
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
  const isLive = options.checkLive || checkLive;
  const lastTops = new Map();
  const getAccount = options.loadAccount || loadAccount;
  const makeSender = options.createSender || createSender;
  let store = options.store || null;
  let watchTimer = null;
  let checking = false;
  const watchStore = () => (store ||= createStore('tiktok-watch.json', { watches: [] }));
  let socket = null;

  async function send(chatJid, text) {
    if (!socket) return false;
    try {
      await socket.sendMessage(chatJid, { text: `*[bot]* ${text}` });
      return true;
    } catch (error) {
      logger.warn(`TikTok LIVE: no se pudo enviar el aviso: ${error?.message || error}`);
      return false;
    }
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

  function topText(session) {
    const top = [...session.coinsByUser].sort((a, b) => b[1] - a[1]).slice(0, 10);
    if (!top.length) return `Todavía no hay regalos en el live de @${session.username}.`;
    return `🏆 Top regalos de @${session.username}\n${top.map(([user, coins], index) => `${index + 1}. ${session.names.get(user)}: ${format(coins)} monedas`).join('\n')}`;
  }

  async function close(session, notice) {
    if (sessions.get(session.chatJid) !== session) return false;
    sessions.delete(session.chatJid);
    lastTops.set(session.chatJid, topText(session));
    clearInterval(session.timer);
    stopThanks(session);
    try { await session.connection?.disconnect(); } catch {}
    await flush(session);
    if (notice) await send(session.chatJid, `${notice}\n${summary(session)}`);
    return true;
  }

  function stopThanks(session) {
    clearInterval(session.thanksTimer);
    session.thanks = null;
    session.queue.length = 0;
  }

  async function sendThanks(session) {
    const send_ = session.thanks;
    if (!send_ || !session.queue.length || session.sending) return;
    session.sending = true;
    try {
      await send_(thanksMessage(session.queue), session.roomId);
      session.failures = 0;
    } catch (error) {
      logger.warn(`TikTok LIVE @${session.username}: no se pudo comentar: ${error?.message || error}`);
      session.failures += 1;
      if (session.failures >= THANKS_MAX_FAILURES && session.thanks) {
        stopThanks(session);
        await send(session.chatJid, `Desactivé los agradecimientos: TikTok o Euler Stream rechazaron el comentario. ${error?.name === 'PremiumFeatureError' ? 'Tu clave de Euler Stream necesita un plan que permita enviar mensajes.' : 'Revisa la cuenta con npm run conectar-tiktok.'}`);
      }
    } finally {
      session.sending = false;
    }
  }

  async function setThanks(chatJid, input) {
    const session = sessions.get(chatJid);
    if (!session) return 'Primero conéctate con !liveconectar @usuario.';
    const value = String(input || '').trim().toLowerCase();
    if (value === 'off') {
      stopThanks(session);
      return 'Agradecimientos desactivados.';
    }
    if (value !== 'on') return `Agradecimientos: ${session.thanks ? 'activados' : 'desactivados'}. Usa !graciaslive on o !graciaslive off`;
    if (session.thanks) return 'Los agradecimientos ya están activados.';
    if ([...sessions.values()].some((other) => other.thanks)) return 'Ya están activados en otro chat. Solo puede haber uno a la vez para no saturar la cuenta.';
    const account = getAccount();
    if (!account.sessionId || !account.ttTargetIdc || !account.apiKey) {
      return 'Falta conectar la cuenta de TikTok. En Termux, detén el bot y ejecuta: npm run conectar-tiktok';
    }
    let sender;
    try { sender = await makeSender(session.username, account); }
    catch (error) {
      logger.warn(`TikTok LIVE: no se pudo preparar la cuenta: ${error?.message || error}`);
      return 'No pude preparar la cuenta de TikTok. Vuelve a ejecutar: npm run conectar-tiktok';
    }
    if (sessions.get(chatJid) !== session) return null;
    stopThanks(session);
    session.thanks = sender;
    session.failures = 0;
    session.thanksTimer = setInterval(() => { void sendThanks(session); }, options.thanksMs || THANKS_MS);
    session.thanksTimer.unref?.();
    return `✅ Agradeceré los nuevos seguidores en el live de @${session.username}, como máximo un comentario cada 25 s.\nÚsalo en tu propio live o con permiso del creador.`;
  }

  function status(chatJid) {
    const session = sessions.get(chatJid);
    if (!session) return 'Este chat no está conectado a ningún live. Usa !liveconectar @usuario.';
    return `📡 Estado del live de @${session.username}
⏱️ Conectado hace ${duration(Date.now() - session.startedAt)}
👀 Espectadores: ${format(session.viewers)} (máximo ${format(session.peak)})
👥 Vistas totales según TikTok: ${format(session.totalViewers)}
❤️ Likes del live: ${format(session.likes)}
🎁 Regalos: ${format(session.gifts)} (${format(session.coins)} monedas)
💬 Comentarios: ${session.minCoins === null ? 'apagados' : `desde ${format(session.minCoins)} monedas`}
🚨 Alerta de regalo: ${session.giftAlert ? `${format(session.giftAlert)} monedas` : 'apagada'}
🎯 Meta de likes: ${session.goals ? (session.goals.length ? `siguiente ${goalName(session.goals[0])}` : 'completada') : 'apagada'}
🙏 Agradecimientos: ${session.thanks ? 'activados' : 'apagados'}`;
  }

  function setGiftAlert(chatJid, input) {
    const session = sessions.get(chatJid);
    if (!session) return 'Primero conéctate con !liveconectar @usuario.';
    const value = String(input || '').trim().toLowerCase();
    if (value === 'off') {
      session.giftAlert = null;
      return 'Alerta de regalo desactivada.';
    }
    if (!/^\d{1,7}$/.test(value) || Number(value) < MIN_GIFT_ALERT) return `Uso: !alerta regalo <monedas, mínimo ${MIN_GIFT_ALERT}> o !alerta regalo off`;
    session.giftAlert = Number(value);
    return `🚨 Avisaré al momento cada regalo de ${format(session.giftAlert)} monedas o más.`;
  }

  // La meta se avisa en WhatsApp y, si hay cuenta conectada, también en el live.
  async function setLikeGoal(chatJid, input) {
    const session = sessions.get(chatJid);
    if (!session) return 'Primero conéctate con !liveconectar @usuario.';
    const value = String(input || '').trim().toLowerCase().replace(/[.,]/g, '');
    if (value === 'off') {
      session.goals = null;
      session.goalSender = null;
      return 'Meta de likes desactivada.';
    }
    const custom = value.match(/^(\d{1,9})(k?)$/);
    if (value && value !== 'on' && !custom) return 'Uso: !meta likes · !meta likes <cantidad> · !meta likes off';
    const goals = custom ? [Number(custom[1]) * (custom[2] ? 1000 : 1)] : LIKE_GOALS;
    let sender = null;
    const account = getAccount();
    // Solo un chat comenta por cada live, para no repetir el mensaje.
    const taken = [...sessions.values()].some((other) => other !== session && other.username === session.username && other.goalSender);
    if (!taken && account.sessionId && account.ttTargetIdc && account.apiKey) {
      try { sender = await makeSender(session.username, account); }
      catch (error) { logger.warn(`TikTok LIVE: no se pudo preparar la cuenta: ${error?.message || error}`); }
    }
    if (sessions.get(chatJid) !== session) return null;
    session.goals = goals.filter((goal) => goal > (session.likes || 0));
    session.goalSender = sender;
    if (!session.goals.length) return `El live ya lleva ${format(session.likes)} likes: esa meta ya se cumplió.`;
    return `🎯 Meta de likes activada: ${session.goals.map(goalName).join(', ')}.\n${sender ? 'Avisaré aquí y comentaré en el live.' : 'Avisaré aquí. No comentaré en el live porque no hay una cuenta de TikTok disponible.'}`;
  }

  async function onLikes(session, total) {
    const first = session.likes === undefined;
    session.likes = Math.max(session.likes || 0, total);
    if (!session.goals?.length) return;
    const reached = session.goals.filter((goal) => session.likes >= goal);
    if (!reached.length) return;
    session.goals = session.goals.filter((goal) => session.likes < goal);
    // Si la meta ya estaba superada al empezar a contar, no se anuncia.
    if (first) return;
    const text = `¡Llegamos a la meta de ${goalName(reached.at(-1))} likes! ❤️`;
    const comment = session.goalSender;
    await send(session.chatJid, `🎯 @${session.username}: ${text}`);
    if (!comment) return;
    try { await comment(text, session.roomId); }
    catch (error) {
      logger.warn(`TikTok LIVE @${session.username}: no se pudo comentar la meta: ${error?.message || error}`);
      await send(session.chatJid, 'No pude comentar la meta en el live. Revisa la cuenta o el plan de Euler Stream.');
    }
  }

  function listen(session) {
    const { connection } = session;
    const who = (user) => clean(user?.nickname || user?.displayId || 'Alguien', 40);
    const key = (user) => String(user?.id || user?.displayId || '');

    connection.on('gift', (data) => {
      const gift = data.gift || {};
      // Los regalos en racha avisan varias veces; solo se cuenta el final.
      if ((gift.type === 1 || gift.combo) && !data.repeatEnd) return;
      const count = Math.max(1, number(data.repeatCount));
      const coins = number(gift.diamondCount) * count;
      session.gifts += count;
      session.coins += coins;
      session.names.set(key(data.user), who(data.user));
      session.coinsByUser.set(key(data.user), (session.coinsByUser.get(key(data.user)) || 0) + coins);
      const detail = `${who(data.user)}: ${clean(gift.name, 40) || 'regalo'} x${count} (${format(coins)} monedas)`;
      if (session.giftAlert && coins >= session.giftAlert) void send(session.chatJid, `🚨 ¡REGALO GRANDE en @${session.username}!\n🎁 ${detail}`);
      else push(session, `🎁 ${detail}`);
    });
    connection.on('chat', (data) => {
      if (session.minCoins === null) return;
      const coins = session.coinsByUser.get(key(data.user)) || 0;
      const comment = clean(data.content);
      if (coins >= session.minCoins && comment) push(session, `💬 ${who(data.user)}: ${comment}`);
    });
    connection.on('roomUser', (data) => {
      session.viewers = number(data.total);
      session.peak = Math.max(session.peak || 0, session.viewers);
      if (number(data.totalUser)) session.totalViewers = number(data.totalUser);
    });
    connection.on('like', (data) => {
      const total = number(data.total);
      if (total) void onLikes(session, total);
    });
    connection.on('follow', (data) => {
      const name = String(data.user?.displayId || '');
      // Una sola vez por persona y por live.
      if (!session.thanks || !/^[\w.]{2,24}$/.test(name) || session.thanked.has(name)) return;
      if (session.queue.length >= THANKS_MAX_QUEUE) return;
      session.thanked.add(name);
      session.queue.push(name);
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

    const session = { chatJid, username, lines: [], skipped: 0, minCoins: null, coinsByUser: new Map(), names: new Map(), gifts: 0, coins: 0, thanks: null, queue: [], thanked: new Set(), failures: 0, giftAlert: null, goals: null, goalSender: null, startedAt: Date.now() };
    sessions.set(chatJid, session);
    let state;
    try {
      session.connection = await connect(username);
      listen(session);
      state = await session.connection.connect();
      session.roomId = state?.roomId || session.connection.roomId;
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

  function top(chatJid) {
    const session = sessions.get(chatJid);
    return session ? topText(session) : lastTops.get(chatJid) || 'Primero conéctate con !liveconectar @usuario.';
  }

  // !livefv: avisos de inicio de live, guardados para sobrevivir reinicios.
  function watch(chatJid, first, second) {
    const { data, save } = watchStore();
    const action = String(first || '').toLowerCase();
    const mine = data.watches.filter((item) => item.chatJid === chatJid);
    if (action === 'lista') {
      return mine.length ? `Avisos activos aquí:\n${mine.map((item) => `• @${item.username}`).join('\n')}` : 'No hay avisos activos en este chat.';
    }
    if (action === 'quitar' || action === 'off') {
      const username = parseUsername(second);
      if (!username) return USAGE_WATCH;
      const index = data.watches.findIndex((item) => item.chatJid === chatJid && item.username === username);
      if (index < 0) return `No había un aviso para @${username} en este chat.`;
      data.watches.splice(index, 1);
      save();
      return `Aviso de @${username} desactivado.`;
    }
    const username = parseUsername(first);
    if (!username) return USAGE_WATCH;
    if (mine.some((item) => item.username === username)) return `El aviso de @${username} ya está activo aquí.`;
    if (data.watches.length >= MAX_WATCHES) return `Ya hay ${MAX_WATCHES} avisos activos. Quita uno con !livefv quitar @usuario.`;
    data.watches.push({ chatJid, username, live: false });
    save();
    return `✅ Avisaré aquí cuando @${username} empiece un live. Reviso cada 3 minutos.`;
  }

  async function checkWatches() {
    if (checking || !socket) return;
    checking = true;
    try {
      const { data, save } = watchStore();
      for (const username of new Set(data.watches.map((item) => item.username))) {
        let live;
        try { live = await isLive(username); }
        catch (error) {
          logger.warn(`TikTok LIVE: no se pudo revisar @${username}: ${error?.message || error}`);
          continue;
        }
        for (const item of data.watches.filter((entry) => entry.username === username)) {
          if (!live) {
            // Dos revisiones seguidas sin live, para no repetir avisos por un corte.
            item.offline = (item.offline || 0) + 1;
            if (item.offline >= 2) item.live = false;
          } else {
            item.offline = 0;
            if (!item.live) {
              item.live = await send(item.chatJid, `🔴 @${username} está en vivo.\nhttps://www.tiktok.com/@${username}/live\nUsa !liveconectar @${username} para ver regalos y comentarios.`);
            }
          }
        }
      }
      save();
    } catch (error) {
      logger.warn(`TikTok LIVE: falló la revisión de avisos: ${error?.message || error}`);
    } finally {
      checking = false;
    }
  }

  function startWatching() {
    clearInterval(watchTimer);
    void checkWatches();
    watchTimer = setInterval(() => { void checkWatches(); }, options.watchMs || WATCH_MS);
    watchTimer.unref?.();
  }

  return { start, setComments, setThanks, status, setGiftAlert, setLikeGoal, stop, top, watch, checkWatches, startWatching, setSocket: (sock) => { socket = sock; } };
}

const tiktokLiveService = createTikTokLiveService();

module.exports = { createSender, createTikTokLiveService, tiktokLiveService, parseProfileHtml, parseUsername, fetchProfile };
