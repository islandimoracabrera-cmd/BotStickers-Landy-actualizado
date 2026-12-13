'use strict';

function reportFinishFailure(onFinishError, error, groupJid, result, context) {
  try {
    Promise.resolve(onFinishError(error, groupJid, result, context)).catch(() => {});
  } catch {}
}

function notifyGroupFinish(onFinish, onFinishError, groupJid, result, context) {
  try {
    Promise.resolve(onFinish(groupJid, result, context)).catch((error) => {
      reportFinishFailure(onFinishError, error, groupJid, result, context);
    });
  } catch (error) {
    reportFinishFailure(onFinishError, error, groupJid, result, context);
  }
}

module.exports = { notifyGroupFinish };
