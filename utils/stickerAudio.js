'use strict';

const { execFile } = require('node:child_process');
const { resolveFfprobePath } = require('./ffmpegBin');

// Dos minutos es el máximo práctico reportado en pruebas; WhatsApp no publica un tope oficial.
const MAX_STICKER_AUDIO_SECONDS = 120;
const MAX_STICKER_VIDEO_SECONDS = 20;
const DEFAULT_STICKER_AUDIO_SECONDS = 12;

function resolveAudioDuration(measuredSeconds, hintedSeconds) {
  for (const value of [measuredSeconds, hintedSeconds]) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(seconds, MAX_STICKER_AUDIO_SECONDS);
    }
  }
  return DEFAULT_STICKER_AUDIO_SECONDS;
}

function requestedAudioDuration(hintedSeconds) {
  const seconds = Number(hintedSeconds);
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds, MAX_STICKER_AUDIO_SECONDS)
    : MAX_STICKER_AUDIO_SECONDS;
}

function probeMediaInfo(input) {
  return new Promise((resolve) => {
    execFile(resolveFfprobePath(), [
      '-v', 'error',
      '-show_entries', 'format=duration,start_time:stream=codec_type,duration,start_time',
      '-of', 'json', input,
    ], { timeout: 15000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) return resolve({ duration: 0, audioLead: 0 });
      try {
        const { streams = [], format = {} } = JSON.parse(stdout);
        const video = streams.find((stream) => stream.codec_type === 'video');
        const formatDuration = Number(format.duration);
        const videoDuration = Number(video?.duration);
        const duration = Number.isFinite(videoDuration) && videoDuration > 0
          ? videoDuration
          : Number.isFinite(formatDuration) && formatDuration > 0 ? formatDuration : 0;
        const videoStart = Number(video?.start_time);
        const audioStart = Number(streams.find((stream) => stream.codec_type === 'audio')?.start_time);
        const formatStart = Number(format.start_time) || 0;
        const audioLead = Number.isFinite(videoStart) && Number.isFinite(audioStart) && videoStart > audioStart
          ? Math.max(0, videoStart - formatStart)
          : 0;
        resolve({ duration, audioLead });
      } catch {
        resolve({ duration: 0, audioLead: 0 });
      }
    });
  });
}

module.exports = {
  MAX_STICKER_AUDIO_SECONDS,
  MAX_STICKER_VIDEO_SECONDS,
  DEFAULT_STICKER_AUDIO_SECONDS,
  resolveAudioDuration,
  requestedAudioDuration,
  probeMediaInfo,
};
