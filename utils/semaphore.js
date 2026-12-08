'use strict';

function createSemaphore(limit) {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError('El límite del semáforo debe ser un entero positivo.');
  }

  let active = 0;
  const waiters = [];

  function acquire() {
    return new Promise((resolve) => {
      const enter = () => {
        active += 1;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          active -= 1;
          const next = waiters.shift();
          if (next) next();
        });
      };

      if (active < limit) enter();
      else waiters.push(enter);
    });
  }

  return { acquire };
}

module.exports = { createSemaphore };
