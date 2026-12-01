'use strict';

function createSingleFlight(task) {
  let pending = null;
  return (...args) => {
    if (pending) return pending;
    pending = Promise.resolve()
      .then(() => task(...args))
      .finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { createSingleFlight };
