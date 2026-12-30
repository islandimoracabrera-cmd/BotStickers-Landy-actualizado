# Comandos actuales de BotStickers-Landy-actualizado

## Minijuego de carros

`!car` muestra cinco carros disponibles. Cada integrante elige una sola vez con `!car 1`, `!car 2`, `!car 3`, `!car 4` o `!car 5`; cada carro solo puede ser elegido por una persona. Cuando participan cinco integrantes, el bot sortea el carro ganador y publica un solo mensaje. La persona que eligió el carro ganador recibe entre 10 y 30 monedas, elegidas al azar. Si pasa un minuto sin un nuevo voto, la carrera se cancela sin etiquetar al grupo. Después de terminar, queda en espera durante 30 minutos por grupo.

## Trivia cooperativa

`!quiz` inicia una pregunta de opción múltiple en el grupo. Cada integrante puede votar una vez con `!quiz A`, `!quiz B`, `!quiz C` o `!quiz D`. La ronda dura 90 segundos; al cierre se publica la respuesta y el total agregado de aciertos. Se sortea entre las respuestas correctas a una persona ganadora, que recibe entre 5 y 15 monedas. No hay ranking personal ni invitaciones por privado. Los votos se guardan solo en memoria durante la ronda y se borran al finalizarla. Hay cinco minutos de espera entre rondas del mismo grupo.

## Acertijo cooperativo

`!acertijo` inicia una adivinanza grupal de hasta 90 segundos. Cada integrante puede probar hasta tres respuestas y pedir hasta dos pistas con `!acertijo pista`. Si el grupo lo resuelve, el bot sortea una persona entre quienes participaron y le entrega entre 10 y 25 monedas. Los intentos y participantes se guardan solo en memoria durante la ronda. Hay cinco minutos de espera entre rondas del mismo grupo.

## Bingo grupal

`!bingo` inicia una ronda de 90 segundos. Cada persona registra un solo cartón con cinco números distintos del 1 al 75, por ejemplo `!bingo 4, 18, 27, 39, 62`. Al cierre se sortean cinco números. El mejor resultado con tres o más aciertos gana: el premio es de 10 a 17 monedas con tres aciertos, de 18 a 29 con cuatro y de 30 a 45 con cinco. Si hay empate, se sortea una persona ganadora entre las personas empatadas. Se admiten hasta 40 cartones por ronda y hay diez minutos de espera entre rondas del mismo grupo.

El prefijo oficial es `!`. Los aliases antiguos con `#` ya no forman parte de la documentación ni de la configuración recomendada.

## Información y menús

`!comandos` es el menú público y cada integrante puede usarlo una vez por hora. `!menu`, `!menú`, `!ayuda`, `!help` y `!options` muestran el catálogo completo con los 90 comandos y aliases registrados y sus permisos. Los menús especiales `!menugrupo`, `!menuaudio`, `!menurpg`, `!menuowner` y `!menufree`, además de `!ping`, `!speedtest`, `!creador` y `!info`, son solo para el dueño.

En grupos, el bot reacciona con `😏` cuando un mensaje contiene `bb` o `amor` como palabras completas. Ignora esos términos dentro de otras palabras, los comandos y los mensajes enviados por el propio bot.

El límite horario de `!comandos` se conserva al reiniciar el bot. El menú completo agrupa los 90 comandos registrados según los permisos requeridos.

## Perfil, RPG y minijuegos

Todos los integrantes pueden usar los minijuegos; no necesitan `!stickers on` ni `!descargas on`.

- `!perfil` o `!perfil @usuario`: muestra foto pública, nombre, número, XP, monedas e inventario.
- `!aventura`, `!trabajar` e `!inventario`: acciones del RPG.
- `!quiz`: trivia cooperativa con sorteo entre quienes acierten.
- `!acertijo`: acertijo con pistas y sorteo entre participantes.
- `!bingo`: cartón grupal con premio variable según aciertos.
- `!car 1-5`: carrera grupal con premio aleatorio.
- `!verdad`, `!reto`, `!personalidad`, `!parejas`, `!ship`, `!kiss`, `!slap`, `!topkiss` y `!topslap`: juegos sociales.
- `!parejas` y `!ship` eligen dos integrantes distintos, los mencionan y muestran una relación aleatoria de amigos o novios con porcentaje aleatorio.
- Cada quinta ejecución de `!trabajar` entrega un objeto emoji y lo guarda en el inventario.

## Grupos

`!grupo`, `!admins`, `!reglas` y `!ajustesgrupo` son consultas disponibles dentro de grupos. `!ajustesgrupo` resume quién puede escribir, editar información y añadir miembros, y si las solicitudes para unirse requieren aprobación. Si WhatsApp no informa un ajuste, el resumen lo marca como no disponible.

`!tagall`, `!bienvenida`, `!despedida` y `!antilink` requieren que quien los usa sea administrador del grupo. Para activar `!antilink`, el bot también debe ser administrador. Si el bot no puede eliminar un enlace restringido, envía un aviso limitado a uno por grupo cada 60 segundos.

`!eliminar`, `!fotogp`, `!sacar @usuario` y `!agregar <número con código de país>` requieren que quien inicia la acción y el bot sean administradores del grupo; los puede usar tanto el dueño como cualquier administrador del grupo. Se ejecutan al momento, sin confirmación.

`!agregar` intenta añadir directamente y lo anuncia mencionando al número (WhatsApp muestra su nombre guardado cuando está disponible); si la privacidad del contacto lo bloquea, envía una invitación privada en su lugar.

`!newactivar` y `!newdesactivar` solo los puede usar el dueño dentro del grupo. Con `!newactivar`, cada nuevo integrante recibe una bienvenida con su mención, nombre visible, número de teléfono cuando WhatsApp lo permite y foto pública si está disponible.

## Stickers y conversiones

`!s` convierte una foto o un video en sticker y permite añadir texto con `!s "texto"`; `!s+a` crea un sticker de video con sonido. `!toimg` convierte un sticker a imagen; `!mp4` convierte un sticker animado a video; `!recortar [barras|blur]` crea video 1:1; `!tomp3` extrae audio. Los aliases duplicados `!sticker`, `!stiker`, `!q`, `!qc`, `!qc2`, `!texto`, `!tomp4`, `!tovideo`, `!gifvideo`, `!toaudio` y equivalentes ya no están registrados.

Los integrantes pueden usar `!s` y `!s+a` siempre. Estas funciones permanecen activas y solo siguen sujetas a los límites anti-spam del bot.

## Descargas

`!dcg <link> [duración]` es el único comando para descargar videos. Acepta duraciones como `5 s`, `20 minutos`, `todo` o `completo` y limita la resolución a un máximo de 720p; si el origen ofrece menos, usa la resolución menor disponible. Sin duración descarga el video completo; el archivo final no puede superar 1024 MiB (1 GiB). La descarga y normalización usan como máximo 2 GiB de espacio temporal; WhatsApp puede rechazar archivos demasiado grandes para enviarlos. `!ytmp3 <link>` se mantiene para audio solamente y solo acepta los sitios admitidos.

En Termux, `start.sh` intenta instalar automáticamente `yt-dlp` e `instaloader`. Si falla, ejecuta `pkg install -y yt-dlp python` y luego `python -m pip install --upgrade instaloader`. El bot valida enlaces, aplica límites de tamaño y elimina temporales al terminar. No se deben usar enlaces privados ni contenido que infrinja derechos.

## Controles exclusivos del dueño

```text
!limitesmensaje on/off  Activar o solicitar apagar el límite antispam
!límites si/no          Confirmar o cancelar el apagado solicitado
!grupos on/off          Activar o desactivar grupos
!activar                Reactivar el bot para los grupos permitidos
!desactivar             Desactivar el bot para integrantes de todos los grupos
!privado on/off         Activar o desactivar chats privados
!limite on/off          Activar o desactivar límites de uso
!stickers               on/off: stickers para integrantes
!descargas              on/off: descargas para integrantes
!saludo on/off          Activar o desactivar el saludo diario
!newactivar             Activar bienvenida con perfil en este grupo
!newdesactivar           Desactivar esa bienvenida en este grupo
!listagrupos             Listar grupos
!permitir <número>       Permitir un grupo
!quitar <número>         Quitar un grupo permitido
!dinamica norte/sur/us   Anunciar una dinámica y mencionar al grupo
!sacar @usuario          Expulsar al momento (dueño o admin del grupo)
!paquete ...             Cambiar paquete y autor de stickers
!cerrarchat / !abrirchat Cerrar o abrir la escritura para integrantes
!nombregp <nombre>       Cambiar el nombre del grupo
!promover / !degradar    Cambiar el rol de un integrante
!linkgrupo               Consultar el enlace del grupo
!bh                      Preparar vaciado de historiales locales
```

Las acciones `!cerrarchat`, `!abrirchat`, `!nombregp`, `!promover` y `!degradar` son solo del dueño y requieren que el bot y el grupo tengan los permisos necesarios; se ejecutan al momento. `!sacar` y `!agregar` también los puede usar cualquier administrador del grupo, no solo el dueño. `!linkgrupo` requiere que el dueño y el bot sean administradores, pero no modifica el grupo. `!bh` se confirma en el chat privado del bot y vacía historiales locales; no borra los mensajes de los teléfonos de los demás integrantes.

El límite antispam está activado por defecto para las acciones solicitadas por integrantes: permite hasta 160 mensajes por hora y hasta 80 mensajes por hora en grupos de más de 50 integrantes. Las respuestas generadas por comandos del dueño tienen prioridad interna y no consumen esta cuota. WhatsApp conserva sus propios controles externos para todas las cuentas.

`!limitesmensaje off` no lo apaga directamente; primero muestra una advertencia de posible restricción o baneo y exige responder `!límites si`. Con `!límites no` se cancela. El dueño es responsable de cualquier envío realizado con el límite desactivado.

El saludo diario se intenta desde las 8:00 AM hasta antes del mediodía, usando la zona horaria de Termux/Android. Si el bot se reconecta durante esa ventana, recupera el saludo pendiente; no debe enviarlo dos veces el mismo día.

No se incluyen comandos de ventas, facturas, catálogos ni archivos de ventas.

Durante una acción lenta el bot envía `Cargando…` y reacciona una vez con `⏳`. Al terminar edita ese mensaje a `Listo.` y reacciona con `✅`; si falla, reacciona con `❌`.
