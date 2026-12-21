'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const { createReadStream } = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createStore } = require('./jsonStore');
const { downloadContentFromMessage } = require('./baileys');
const { MAX_VIDEO_DOWNLOAD_BYTES } = require('./videoDownloadLimits');
const loggerDefault = require('./logger');

const MAX_VIDEO_BYTES = MAX_VIDEO_DOWNLOAD_BYTES;
const MAX_CAPTION_LENGTH = 1024;
const MAX_PENDING_JOBS = 20;
const RETRY_DELAY_MS = 5 * 60 * 1000;
const MAX_DELIVERY_ATTEMPTS = 5;
const captionLength = (caption) => Array.from(caption).length;
const ALLOWED_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'webm']);
const MIME_BY_EXTENSION = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

function validateState(data) {
  if (!Array.isArray(data.jobs)) throw new TypeError('jobs debe ser una lista');
  for (const job of data.jobs) {
    if (!job || typeof job !== 'object'
      || !/^[a-f0-9-]{36}$/i.test(job.id || '')
      || !/^\d{8,15}@s\.whatsapp\.net$/.test(job.ownerJid || '')
      || typeof job.caption !== 'string' || captionLength(job.caption) > MAX_CAPTION_LENGTH
      || !Number.isFinite(Date.parse(job.scheduledAt))
      || !/^[a-f0-9-]{36}\.(mp4|m4v|mov|webm)$/i.test(job.fileName || '')
      || (job.nextAttemptAt && !Number.isFinite(Date.parse(job.nextAttemptAt)))) {
      throw new TypeError('hay una entrega programada inválida');
    }
  }
}

function extensionFrom(nameOrMime) {
  const value = String(nameOrMime || '').toLowerCase();
  const ext = path.extname(value).replace(/^\./, '');
  if (ALLOWED_EXTENSIONS.has(ext)) return ext;
  if (value.includes('video/webm')) return 'webm';
  if (value.includes('video/quicktime')) return 'mov';
  if (value.includes('video/mp4')) return 'mp4';
  throw new Error('Formato no compatible. Envía el video en MP4, MOV o WebM.');
}

function createScheduledOwnerVideoService(options = {}) {
  const dataDir = options.directory || path.join(__dirname, '..', 'data');
  const mediaDir = path.join(dataDir, 'scheduled-owner-videos');
  const store = createStore(options.fileName || 'scheduled-owner-videos.json', { jobs: [] }, {
    directory: dataDir,
    validate: validateState,
  });
  const now = options.now || Date.now;
  const logger = options.logger || loggerDefault;
  const maxBytes = options.maxBytes || MAX_VIDEO_BYTES;
  const maxDeliveryAttempts = Number.isInteger(options.maxDeliveryAttempts) ? Math.max(1, options.maxDeliveryAttempts) : MAX_DELIVERY_ATTEMPTS;
  const downloadIncoming = options.downloadIncoming || downloadContentFromMessage;
  let sock = null;
  let timer = null;
  let processing = false;
  let pendingReservations = 0;

  function mediaPath(fileName) {
    return path.join(mediaDir, fileName);
  }

  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function arm() {
    clearTimer();
    if (!sock || processing || !store.data.jobs.length) return;
    const earliest = Math.min(...store.data.jobs.map((job) => Date.parse(job.nextAttemptAt || job.scheduledAt)));
    const delay = Math.max(0, earliest - now());
    timer = setTimeout(() => { void processDue(); }, Math.min(delay, 0x7fffffff));
    timer.unref?.();
  }

  function removeJob(id) {
    const oldJobs = store.data.jobs;
    store.data.jobs = oldJobs.filter((job) => job.id !== id);
    try {
      store.save();
      return true;
    } catch (error) {
      store.data.jobs = oldJobs;
      throw error;
    }
  }

  async function processDue() {
    if (!sock || processing) return;
    processing = true;
    try {
      const dueJobs = [...store.data.jobs]
        .filter((job) => Date.parse(job.nextAttemptAt || job.scheduledAt) <= now())
        .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
      for (const job of dueJobs) {
        const currentSock = sock;
        let stream;
        try {
          const file = mediaPath(job.fileName);
          const stat = await fsp.stat(file);
          if (stat.size <= 0 || stat.size > maxBytes) throw new Error('El archivo programado no existe o supera el límite permitido.');
          stream = createReadStream(file);
          await currentSock.sendMessage(job.ownerJid, {
            video: { stream },
            mimetype: MIME_BY_EXTENSION[path.extname(job.fileName).slice(1).toLowerCase()],
            ...(job.caption ? { caption: job.caption } : {}),
          });
          removeJob(job.id);
          await fsp.unlink(file).catch(() => {});
          logger.info(`Video programado entregado al dueño (${job.id}).`);
        } catch (error) {
          stream?.destroy();
          const current = store.data.jobs.find((item) => item.id === job.id);
          if (current) {
            current.attempts = (Number(current.attempts) || 0) + 1;
            if (current.attempts >= maxDeliveryAttempts) {
              try {
                removeJob(job.id);
                await fsp.unlink(mediaPath(job.fileName)).catch(() => {});
                logger.error(`Se retiró el video programado ${job.id} tras ${current.attempts} intentos fallidos; se liberó su plaza.`);
                try {
                  await currentSock.sendMessage(job.ownerJid, { text: `No pude entregar tu video programado (ID ${job.id.slice(0, 8)}) después de ${current.attempts} intentos. La programación fue retirada y se liberó su espacio. Comprueba la conexión y vuelve a programarlo con !subir tiktok.` });
                } catch (notifyError) {
                  logger.warn(`No se pudo avisar al dueño sobre la programación retirada ${job.id}: ${notifyError?.message || notifyError}`);
                }
              } catch (removeError) {
                current.nextAttemptAt = new Date(now() + RETRY_DELAY_MS).toISOString();
                try { store.save(); }
                catch (saveError) { logger.error(`No se pudo actualizar el estado final ${job.id}: ${saveError.message}`); }
                logger.error(`No se pudo retirar el video programado ${job.id}: ${removeError.message}`);
              }
            } else {
              current.nextAttemptAt = new Date(now() + RETRY_DELAY_MS).toISOString();
              try { store.save(); }
              catch (saveError) { logger.error(`No se pudo guardar el reintento ${job.id}: ${saveError.message}`); }
            }
          }
          if (current && current.attempts < maxDeliveryAttempts) logger.warn(`No se pudo entregar el video programado ${job.id}; se reintentará: ${error?.message || error}`);
        }
      }
    } finally {
      processing = false;
      arm();
    }
  }

  async function persistJob({ ownerJid, caption, scheduledAt, extension, writeMedia }) {
    if (!/^\d{8,15}@s\.whatsapp\.net$/.test(String(ownerJid || ''))) throw new Error('No pude identificar el WhatsApp privado del dueño.');
    if (typeof caption !== 'string' || captionLength(caption) > MAX_CAPTION_LENGTH) throw new Error(`La descripción no puede superar ${MAX_CAPTION_LENGTH} caracteres.`);
    const when = Date.parse(scheduledAt);
    if (!Number.isFinite(when) || when <= now()) throw new Error('La hora programada debe estar en el futuro.');
    if (store.data.jobs.length + pendingReservations >= MAX_PENDING_JOBS) throw new Error(`Ya hay ${MAX_PENDING_JOBS} videos pendientes. Espera a que se entreguen antes de programar otro.`);
    pendingReservations++;
    try {
      await fsp.mkdir(mediaDir, { recursive: true, mode: 0o700 });
      const id = crypto.randomUUID();
      const fileName = `${id}.${extension}`;
      const file = mediaPath(fileName);
      try {
        const size = await writeMedia(file);
        if (!Number.isFinite(size) || size <= 0 || size > maxBytes) throw new Error(`El video debe pesar como máximo ${Math.floor(maxBytes / (1024 * 1024))} MB.`);
        const job = {
          id,
          ownerJid,
          caption: Array.from(caption).slice(0, MAX_CAPTION_LENGTH).join(''),
          scheduledAt: new Date(when).toISOString(),
          fileName,
          attempts: 0,
        };
        store.data.jobs.push(job);
        try { store.save(); }
        catch (error) {
          store.data.jobs = store.data.jobs.filter((item) => item.id !== id);
          throw error;
        }
        arm();
        return job;
      } catch (error) {
        await fsp.unlink(file).catch(() => {});
        throw error;
      }
    } finally {
      pendingReservations--;
    }
  }

  async function scheduleLocalFile({ sourceFile, ownerJid, caption, scheduledAt }) {
    const extension = extensionFrom(sourceFile);
    const sourceStat = await fsp.stat(sourceFile);
    if (sourceStat.size <= 0 || sourceStat.size > maxBytes) throw new Error(`El video debe pesar como máximo ${Math.floor(maxBytes / (1024 * 1024))} MB.`);
    return persistJob({
      ownerJid, caption, scheduledAt, extension,
      writeMedia: async (destination) => {
        await fsp.copyFile(sourceFile, destination, fs.constants.COPYFILE_EXCL);
        await fsp.chmod(destination, 0o600);
        return (await fsp.stat(destination)).size;
      },
    });
  }

  async function scheduleMessageVideo({ media, type, ownerJid, caption, scheduledAt }) {
    if (!media || !['video', 'document'].includes(type)) throw new Error('No encontré un video adjunto ni respondido.');
    const declaredSize = Number(media.fileLength) || 0;
    if (declaredSize > maxBytes) throw new Error(`El video debe pesar como máximo ${Math.floor(maxBytes / (1024 * 1024))} MB.`);
    const extension = extensionFrom(media.fileName || media.mimetype || 'video/mp4');
    return persistJob({
      ownerJid, caption, scheduledAt, extension,
      writeMedia: async (destination) => {
        const input = await downloadIncoming(media, type);
        const file = await fsp.open(destination, 'wx', 0o600);
        let size = 0;
        try {
          for await (const chunk of input) {
            size += chunk.length;
            if (size > maxBytes) throw new Error(`El video debe pesar como máximo ${Math.floor(maxBytes / (1024 * 1024))} MB.`);
            await file.write(chunk);
          }
          await file.sync();
          return size;
        } finally {
          await file.close();
        }
      },
    });
  }

  function setSocket(nextSock) {
    sock = nextSock || null;
    if (!sock) {
      clearTimer();
      return;
    }
    void processDue();
  }

  function stop() {
    sock = null;
    clearTimer();
  }

  return {
    scheduleLocalFile,
    scheduleMessageVideo,
    setSocket,
    processDue,
    stop,
    list: () => store.data.jobs.map((job) => ({ ...job })),
  };
}

const scheduledOwnerVideoService = createScheduledOwnerVideoService();

module.exports = {
  MAX_VIDEO_BYTES,
  MAX_CAPTION_LENGTH,
  captionLength,
  MAX_PENDING_JOBS,
  MAX_DELIVERY_ATTEMPTS,
  extensionFrom,
  createScheduledOwnerVideoService,
  scheduledOwnerVideoService,
};
