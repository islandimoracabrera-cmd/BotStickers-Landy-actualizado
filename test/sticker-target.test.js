'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getStickerTarget } = require('../utils/common');

test('encuentra un sticker propio dentro de wrappers de Baileys y conserva el mensaje normalizado', () => {
  const sticker = { stickerMessage: { mimetype: 'image/webp' } };
  const message = {
    key: { remoteJid: 'grupo@g.us', id: 'sticker-1' },
    message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: sticker } } } },
  };
  const target = getStickerTarget(message);
  assert.deepEqual(target.message, sticker);
  assert.deepEqual(target.key, message.key);
});

test('encuentra un sticker citado dentro de wrappers de Baileys', () => {
  const sticker = { stickerMessage: { mimetype: 'image/webp' } };
  const message = {
    key: { remoteJid: 'grupo@g.us', id: 'reply-1' },
    message: {
      documentWithCaptionMessage: {
        message: {
          extendedTextMessage: {
            text: '!mp4',
            contextInfo: {
              stanzaId: 'quoted-1',
              participant: '15551234567@s.whatsapp.net',
              quotedMessage: { ephemeralMessage: { message: { viewOnceMessage: { message: sticker } } } },
            },
          },
        },
      },
    },
  };
  const target = getStickerTarget(message);
  assert.deepEqual(target.message, sticker);
  assert.deepEqual(target.key, {
    remoteJid: 'grupo@g.us',
    id: 'quoted-1',
    fromMe: false,
    participant: '15551234567@s.whatsapp.net',
  });
});

test('no confunde una respuesta a texto con una respuesta a sticker', () => {
  const message = {
    key: { remoteJid: 'grupo@g.us', id: 'reply-2' },
    message: { extendedTextMessage: { contextInfo: { quotedMessage: { conversation: 'hola' } } } },
  };
  assert.equal(getStickerTarget(message), null);
});
