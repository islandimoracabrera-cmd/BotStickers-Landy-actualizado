'use strict';

const { isOwnerMessage } = require('../config/owner');

function canProcessManagedMessage({ isManagedAccount, isGroup, key, senderId, authDir }) {
  if (!isManagedAccount) return true;
  if (isGroup) return true;
  return isOwnerMessage(key, senderId, authDir);
}

module.exports = { canProcessManagedMessage };
