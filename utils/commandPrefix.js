'use strict';

// Tolera un espacio entre el prefijo (! o #) y el nombre del comando, por
// ejemplo "! agregar" o "!  sacar". Los teclados de teléfono a veces insertan
// ese espacio solos (autocorrección/autoespaciado). Solo se toca el prefijo;
// el resto del mensaje (argumentos, texto citado, etc.) queda igual.
function normalizeCommandSpacing(body) {
  if (typeof body !== 'string') return body;
  if (!/^[!#]\s+\S/.test(body)) return body;
  return body.replace(/^([!#])\s+/, '$1');
}

module.exports = { normalizeCommandSpacing };
