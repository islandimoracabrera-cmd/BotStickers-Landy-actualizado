'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { installSoundStickerSupport } = require('../utils/soundSticker');

test('el protocolo Baileys conserva audio y metadata al codificar un sticker con sonido', async () => {
  const { proto } = await import('@whiskeysockets/baileys');
  installSoundStickerSupport(proto, { warn() {} });
  const original = {
    audioStickerMessage: {
      message: {
        stickerMessage: {
          isAnimated: true,
          audioMessage: {
            mimetype: 'audio/ogg; codecs=opus',
            seconds: 8,
            fileLength: 1234,
            mediaKey: Buffer.alloc(32, 7),
            fileSha256: Buffer.alloc(32, 1),
            fileEncSha256: Buffer.alloc(32, 2),
            waveform: Buffer.alloc(64, 3),
          },
        },
      },
    },
  };
  const encoded = proto.Message.encode(original).finish();
  const decoded = proto.Message.decode(encoded);
  const audio = decoded.stickerMessage?.audioMessage;
  assert.ok(decoded.stickerMessage);
  assert.ok(audio);
  assert.equal(audio.seconds, 8);
  assert.equal(audio.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(audio.mediaKey.length, 32);
  assert.equal(audio.waveform.length, 64);
});
