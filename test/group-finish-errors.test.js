'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGroupQuizService } = require('../utils/groupQuiz');
const { createGroupRiddleService } = require('../utils/groupRiddle');
const { createGroupBingoService } = require('../utils/groupBingo');

const groupJid = 'finish-error-test@g.us';

test('quiz, acertijo y bingo reportan errores al anunciar el cierre', async () => {
  const cases = [
    {
      name: '!quiz',
      create: (options) => createGroupQuizService(options),
      finish: (service) => { service.start(groupJid); service.finish(groupJid); },
    },
    {
      name: '!acertijo',
      create: (options) => createGroupRiddleService(options),
      finish: (service) => { service.start(groupJid); service.close(groupJid); },
    },
    {
      name: '!bingo',
      create: (options) => createGroupBingoService(options),
      finish: (service) => { service.start(groupJid); service.close(groupJid); },
    },
  ];

  for (const [index, item] of cases.entries()) {
    const reported = [];
    const service = item.create({
      roundMs: 60_000,
      onFinish() {
        if (index % 2) throw new Error('fallo síncrono de envío');
        return Promise.reject(new Error('fallo asíncrono de envío'));
      },
      onFinishError(error, failedGroup) { reported.push({ error: error.message, group: failedGroup }); },
    });
    item.finish(service);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(reported, [{
      error: index % 2 ? 'fallo síncrono de envío' : 'fallo asíncrono de envío',
      group: groupJid,
    }], `${item.name} debe reportar el fallo`);
    service.dispose();
  }
});
