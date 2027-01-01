'use strict';

// Banco de acertijos de !acertijo: adivinanzas escritas a mano y, hasta
// completar TOTAL_RIDDLES, retos de números generados con respuesta calculada.
const TOTAL_RIDDLES = 5000;

const CLASSIC = `
Tengo agujas y no sé coser.|reloj|Mido el paso del tiempo.|Puedo estar en tu muñeca.
Cuanto más me quitas, más grande me vuelvo.|agujero,hoyo|No puedes guardarme.|Aparezco al cavar.
Tengo ciudades sin casas y ríos sin agua.|mapa|Puedes doblarme.|Ayudo a encontrar lugares.
Me rompo en cuanto dices mi nombre.|silencio|No hago ruido.|Me piden cuando hay bulla.
Tengo hojas y no soy árbol; tengo lomo y no soy animal.|libro|Cuento historias.|Mis hojas tienen palabras.
Siempre sube y nunca baja.|edad|Se cuenta en años.|Crece cada cumpleaños.
Tengo dientes y no como.|peine|Me usas en la cabeza.|Mis dientes están en fila.
Viajo por el mundo sin salir de mi esquina.|sello,estampilla|Voy pegado a un sobre.|Me usa el correo.
Blanca por dentro y verde por fuera; si quieres saberlo, espera.|pera|Soy una fruta.|Mi nombre está en la frase.
Oro parece, plata no es.|platano,banana|Soy una fruta.|Mi cáscara es amarilla.
Lana sube, lana baja.|navaja|Corto cosas.|Mi nombre se esconde en la frase.
Tengo cabeza y dientes, pero no como.|ajo|Doy sabor a la comida.|Espanto vampiros en los cuentos.
Soy una cajita blanca que se abre y no se vuelve a cerrar.|huevo|Vengo de un ave.|Se me puede freír.
Lloro sin tener ojos y alumbro mientras me acabo.|vela|Tengo una mecha.|Me soplan en los cumpleaños.
Vuelo sin alas y silbo sin boca.|viento|No me puedes ver.|Muevo las hojas.
Aparezco cuando hace calor y desaparezco cuando bebes agua.|sed|Se siente en la garganta.|El agua me quita.
Tengo cuello y no tengo cabeza.|botella,camisa|Me encuentras en casa.|Tengo una forma alargada o dos mangas.
Tengo cuatro patas y no puedo caminar.|mesa,silla|Soy un mueble.|Estoy en el comedor.
Cae del cielo y no se hace daño.|lluvia|Vengo de las nubes.|Mojo las calles.
Te sigue a todas partes de día y se esconde en la oscuridad.|sombra|Tiene tu forma.|Necesita luz.
Repito todo lo que dices sin tener lengua.|eco|Vivo en las montañas.|Soy un sonido que regresa.
Entre más seca, más mojada quedo.|toalla|Estoy en el baño.|Me usas después de bañarte.
Tengo teclas y no abro ninguna puerta.|piano,teclado|Puedo sonar o escribir.|Me tocan con los dedos.
Subo llena y bajo vacía; si no me apuro, la sopa se enfría.|cuchara|Soy un cubierto.|No pincho.
Un solo ojo tengo y no puedo ver.|aguja|Soy pequeña y delgada.|Por mi ojo pasa un hilo.
Redonda como un queso, brillo de noche y nadie me alcanza.|luna|Estoy en el cielo.|Cambio de forma.
Salgo de día, caliento todo y de noche me voy.|sol|Estoy en el cielo.|Soy una estrella.
Llevo mi casa a cuestas y camino sin pies.|caracol|Soy muy lento.|Dejo un rastro brillante.
Tengo trompa y grandes orejas.|elefante|Soy enorme.|Dicen que nunca olvido.
Salto en el charco y canto de noche.|rana,sapo|Fui renacuajo.|Soy verde o pardo.
Hago miel y tengo aguijón.|abeja|Visito flores.|Vivo en una colmena.
Tejo sin agujas y atrapo sin manos.|araña|Tengo ocho patas.|Hago telas.
Tengo llaves y no abro puertas, doy música.|piano,flauta|Soy un instrumento.|Estoy en conciertos.
`.trim().split('\n').map((line) => {
  const [prompt, answers, first, second] = line.split('|');
  return { prompt: `${prompt} ¿Qué soy?`, answers: answers.split(','), hints: [first, second] };
});

// Cada generador devuelve un acertijo distinto para cada índice.
function numberRiddle(prompt, answer, first) {
  const text = String(answer);
  const second = text.length === 1
    ? `Es un número ${answer % 2 ? 'impar' : 'par'}.`
    : `Tiene ${text.length} cifras y empieza por ${text[0]}.`;
  return { prompt: `${prompt} (Responde con un número)`, answers: [text], hints: [first, second] };
}

const GENERATORS = [
  (i) => {
    const n = 2 + (i % 59);
    const a = 2 + (Math.floor(i / 59) % 8);
    const b = 1 + Math.floor(i / 472);
    return numberRiddle(`Pienso en un número, lo multiplico por ${a}, le sumo ${b} y obtengo ${n * a + b}. ¿Qué número pensé?`,
      n, `Primero resta ${b}.`);
  },
  (i) => {
    const start = 1 + (i % 50);
    const step = 2 + Math.floor(i / 50);
    const list = [0, 1, 2, 3].map((k) => start + k * step).join(', ');
    return numberRiddle(`¿Qué número sigue? ${list}, ...`, start + 4 * step, 'Siempre se suma la misma cantidad.');
  },
  (i) => {
    const rabbits = 1 + (i % 30);
    const hens = 1 + Math.floor(i / 30);
    return numberRiddle(`En una granja hay ${rabbits + hens} animales entre gallinas y conejos, con ${rabbits * 4 + hens * 2} patas en total. ¿Cuántos conejos hay?`,
      rabbits, 'Imagina primero que todos son gallinas.');
  },
  (i) => {
    const small = 1 + (i % 40);
    const difference = 1 + Math.floor(i / 40);
    return numberRiddle(`Dos números suman ${small * 2 + difference} y se diferencian en ${difference}. ¿Cuál es el mayor?`,
      small + difference, 'Suma la diferencia al total y divide entre dos.');
  },
];

function buildRiddles(total = TOTAL_RIDDLES) {
  const riddles = CLASSIC.slice(0, total);
  for (let index = 0; riddles.length < total; index += 1) {
    const generator = GENERATORS[index % GENERATORS.length];
    riddles.push(generator(Math.floor(index / GENERATORS.length)));
  }
  return riddles;
}

module.exports = { buildRiddles, CLASSIC, TOTAL_RIDDLES };
