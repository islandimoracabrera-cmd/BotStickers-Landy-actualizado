# Comandos actuales de BotStickers-Landy-actualizado

## Minijuego de carros

`!car` muestra cinco carros disponibles. Cada integrante puede elegir un carro
una sola vez con `!car 1`, `!car 2`, `!car 3`, `!car 4` o `!car 5`; cada carro
solo puede ser elegido por una persona. Cuando participan cinco integrantes,
el bot sortea el carro ganador, actualiza el mensaje durante un minuto y entrega
20 monedas al integrante que eligió el carro ganador. Después de terminar,
la carrera queda en espera durante 30 minutos por grupo.

El prefijo oficial es `!`. Los aliases antiguos con `#` ya no forman parte de la documentación ni de la configuración recomendada.

## Información y menús

`!cm1`, `!ping`, `!speedtest`, `!creador` y `!info` son públicos. `!menu`, `!ayuda`, `!help` y todos los comandos `!menu...` solo los puede usar el dueño.

`!cm1` muestra los comandos que pueden usar los integrantes del grupo. Cada usuario puede ejecutarlo una vez cada hora; el límite se guarda para no reiniciarse al reiniciar el bot.

## Perfil, RPG y minijuegos

Todos los integrantes del grupo pueden usar los minijuegos; no necesitan `!stickers on` ni `!descargas on`.

- `!perfil` o `!perfil @usuario`: muestra foto pública, nombre, número, usuario etiquetado, XP (mensajes enviados en el grupo), monedas e inventario contado.
- `!aventura`, `!trabajar`, `!inventario`.
- `!verdad`, `!reto`, `!personalidad`, `!parejas`, `!ship`, `!kiss`, `!slap`, `!topkiss`, `!topslap`.
- `!parejas` y `!ship` eligen dos integrantes distintos al azar, los mencionan y muestran una relación aleatoria de amigos o novios con porcentaje aleatorio.
- Cada quinta ejecución de `!trabajar` entrega un objeto emoji y lo guarda en el inventario.

## Grupos

`!grupo`, `!admins` y `!reglas` son públicos. `!tagall` solo lo pueden usar administradores del grupo. `!bienvenida`, `!despedida` y `!antilink` son controles del dueño.

El dueño también puede usar `!cerrarchat`, `!abrirchat`, `!nombregp <nombre>`,
`!promover @usuario`, `!degradar @usuario` y `!linkgrupo`; el bot debe ser
administrador para ejecutar cambios del grupo.

`!sacar @integrante` solo lo puede usar el dueño. El bot debe ser administrador del grupo.

`!newactivar` y `!newdesactivar` solo los puede usar el dueño dentro del grupo. Con `!newactivar`, cada nuevo integrante recibe una bienvenida con su mención, nombre visible, número de teléfono cuando WhatsApp lo permite, usuario etiquetado y foto pública si está disponible. `!newdesactivar` apaga esta función para ese grupo.

## Stickers y conversiones

`!s` convierte foto o video en sticker y permite añadir texto con `!s "texto"`; `!s+a` crea un sticker de video con sonido. `!toimg` convierte un sticker a imagen; `!mp4` convierte sticker animado a video; `!recortar [barras|blur]` crea video 1:1; `!tomp3` extrae audio. Los aliases duplicados `!sticker`, `!stiker`, `!q`, `!qc`, `!qc2`, `!texto`, `!tomp4`, `!tovideo`, `!gifvideo`, `!toaudio` y equivalentes ya no están registrados.

Los integrantes pueden usar `!s` y `!s+a` siempre. Estas funciones permanecen activas y solo siguen sujetas a los límites anti-spam del bot.

## Descargas

`!dcg <link> <duración>` es el único comando para descargar videos. Acepta
duraciones como `5 s`, `20 minutos`, `todo` o `completo` y conserva la mejor
calidad/resolución disponible. `!ytmp3` se mantiene para audio solamente.

En Termux, `start.sh` intenta instalar automáticamente `yt-dlp` e `instaloader`.
Si falla, ejecuta `pkg install -y yt-dlp python` y luego
`python -m pip install --upgrade instaloader`. El bot valida enlaces, aplica
límites de tamaño y elimina temporales al terminar. No se deben usar enlaces
privados ni contenido que infrinja derechos.

## Controles exclusivos del dueño

```text
!limitesmensaje on/off  Activar o solicitar apagar el límite antispam
!límites si/no          Confirmar o cancelar el apagado solicitado
!grupos on/off       Activar o desactivar grupos
!activar             Reactivar el bot para los grupos permitidos anteriormente
!desactivar          Desactivar el bot para los integrantes de todos los grupos
!privado on/off      Activar o desactivar chats privados
!limite on/off       Activar o desactivar límites de uso
!stickers             Ver aviso: stickers siempre activos
!descargas            Ver aviso: descargas siempre activas
!saludo on/off       Activar o desactivar el saludo diario (8:00 AM a 12:00 PM)
!newactivar          Activar bienvenida con información de perfil en este grupo
!newdesactivar       Desactivar esa bienvenida en este grupo
!listagrupos         Listar grupos
!permitir <número>   Permitir un grupo
!quitar <número>     Quitar un grupo permitido
!dinamica norte/sur/us  Anunciar una dinámica y mencionar a todos
!sacar @usuario      Expulsar un integrante; el bot debe ser administrador
!paquete ...         Cambiar paquete y autor de stickers
```

El límite antispam está activado por defecto para las acciones solicitadas por
integrantes: permite hasta 160 mensajes por hora y hasta 80 mensajes por hora
en grupos de más de 50 integrantes. Las respuestas generadas por comandos del
dueño tienen prioridad interna y no consumen esta cuota. WhatsApp conserva sus
propios controles externos para todas las cuentas.
`!limitesmensaje off` no lo apaga directamente; primero muestra una advertencia
de posible restricción o baneo y exige responder `!límites si`. Con `!límites no`
se cancela. El dueño es responsable de cualquier envío realizado con el límite
desactivado.

El saludo diario se intenta desde las 8:00 AM hasta antes del mediodía, usando la zona horaria de Termux/Android. Si el bot se reconecta durante esa ventana, recupera el saludo pendiente; no debe enviarlo dos veces el mismo día.

No se incluyen comandos de ventas, facturas, catálogos ni archivos de ventas.

Durante una acción lenta el bot reacciona una vez con `⏳`; al terminar reacciona con `✅` o `❌` si falla. No se editan mensajes ni se anima la carga.
