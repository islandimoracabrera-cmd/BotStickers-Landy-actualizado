'use strict';

const MAX_VIDEO_DOWNLOAD_BYTES = 1024 * 1024 * 1024;
const MAX_VIDEO_DOWNLOAD_SECONDS = 10 * 60;

function shouldNormalizeVideo(bytes, durationSeconds) {
  const size = Number(bytes);
  const duration = Number(durationSeconds);
  return !Number.isFinite(size) || size > MAX_VIDEO_DOWNLOAD_BYTES ||
    !Number.isFinite(duration) || duration <= 0 || duration > MAX_VIDEO_DOWNLOAD_SECONDS;
}

module.exports = {
  MAX_VIDEO_DOWNLOAD_BYTES,
  MAX_VIDEO_DOWNLOAD_SECONDS,
  shouldNormalizeVideo,
};
