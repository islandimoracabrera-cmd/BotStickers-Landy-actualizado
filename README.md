# botstickers con sonido

**Español** | [English](README.en.md)

Bot de WhatsApp para hacer stickers. Funciona en Termux y en Windows.

<details>
<summary><b>¿Es seguro este bot? (toca para ver)</b></summary>

Sí, no es un virus. Todo lo que trae son archivos de texto con código,
así que puedes abrirlos y leer lo que hacen.

#### Qué hace

- Se conecta a tu WhatsApp como dispositivo vinculado, igual que
  WhatsApp Web.
- Responde a comandos autorizados. También puede enviar bienvenidas,
  despedidas, saludos diarios o entregas programadas si el dueño activa
  esas funciones; no publica estados por su cuenta.
- Los comandos del dueño (!grupos, !activar, !desactivar, !privado, !limite,
  !stickers, !descargas, !saludo, !listagrupos, !permitir, !quitar,
  !dinamica y !paquete) solo funcionan con tu número personal. Si otra persona los
  manda, el bot no le contesta. `!sacar` y `!agregar` son la excepción: dentro de
  un grupo también los puede usar cualquier administrador de ese grupo, no solo
  el dueño.
- Desde el chat privado, el dueño puede gestionar hasta diez cuentas secundarias
  propias con !cuentas y !cuenta. Las secundarias ejecutan comandos públicos y
  automatizaciones en los grupos autorizados; el menú completo y la administración
  de cuentas quedan reservados al dueño desde la cuenta principal.
- El dueño puede registrar canales de WhatsApp que administra y permitir que
  integrantes de grupos publiquen en el canal activo con !cn, con un límite
  persistente de una publicación por remitente cada 24 horas.
- Convierte en stickers las fotos y videos que le mandan, y limpia los archivos
  temporales de trabajo; los adjuntos publicados con !cn se conservan en el
  archivo local hasta que el dueño use !bh.

#### Qué no hace

- No sube tus archivos a un servicio propio de análisis o almacenamiento.
  Al pedir stickers desde un enlace, consulta el sitio de origen; también
  se conecta a WhatsApp y consulta GitHub para las comprobaciones descritas abajo.
- No lee la agenda del teléfono ni archivos ajenos a la carpeta del bot.
- No pide contraseñas ni datos de pago.

#### A qué se conecta

- Al instalarse, descarga lo que necesita de Termux (pkg) y de npm, que
  son los sitios oficiales.
- `start.sh` detecta yt-dlp e instaloader. En Termux intenta instalarlos
  automáticamente desde los paquetes oficiales; fuera de Termux muestra el
  comando exacto si faltan.
- Al arrancar, consulta GitHub para conocer la versión actual de WhatsApp
  Web y, si hay una versión nueva del bot en GitHub, la instala
  automáticamente (desactívalo con `BOT_NO_UPDATE_CHECK=1`).
- Si alguien usa `!s <link>`, el bot baja ese video del sitio del link
  (TikTok, Facebook, X, YouTube o Pinterest con yt-dlp; Instagram con instaloader). Solo
  baja videos públicos y no pide tu cuenta de ninguno de esos sitios. Las
  fotos de Pinterest las baja el bot directo de los servidores de imágenes
  de Pinterest.

#### Dónde quedan tus datos

Tu sesión de WhatsApp se guarda en la carpeta `baileys_auth_info`, dentro
de la carpeta del bot, y no se sube a ningún lado.

Para borrarla en Android, detén el bot y escribe esto en Termux:

```bash
rm -rf ~/BotStickers-Landy-actualizado/baileys_auth_info
```

La carpeta está dentro del almacenamiento privado de Termux, así que no
aparece en el administrador de archivos y no se puede borrar desde ahí.
Si desinstalas Termux, también se borra.

En Windows, cierra el bot y borra la carpeta `baileys_auth_info` que está
dentro de la carpeta del bot.

También puedes cerrar la sesión desde WhatsApp, en Dispositivos
vinculados.

Las sesiones secundarias se guardan por separado en
`data/multi-accounts/<id>/auth`; el registro `data/multi-accounts.json` contiene
los números y el estado de conexión. `data/` está excluida del repositorio. No
compartas ni publiques esa carpeta: las credenciales permiten acceder a las
cuentas vinculadas. El código temporal de vinculación se entrega solo al chat
privado del dueño como un solo mensaje con el código y el QR de emparejamiento
temporal. No se guarda el código ni el QR en el registro o en los logs.

Para gestionar cuentas, usa los comandos en el chat privado del dueño. Cada cuenta muestra un número estable del 1 al 500 (el límite de cuentas secundarias); no hace falta copiar el ID interno. Al desconectar una cuenta, el número queda disponible para la siguiente cuenta agregada. Si una cuenta sigue esperando vinculación, `!cuenta codigo <número>` solicita un código nuevo; el código y el QR original se envían juntos al privado del dueño. Hay un límite de 30 segundos entre solicitudes. `!cuenta reconectar <número>` reinicia una sesión que no tiene un proceso activo.

El dueño configurado (según `OWNERS`) tiene permisos de dueño también al hablarle directamente a cualquier cuenta secundaria ya conectada —no solo mediante `!cuenta <número> <comando>` desde la cuenta principal—, excepto para los comandos de administración de cuentas (`!cuenta`, `!cuentas`) y `!bh`, que solo funcionan desde la cuenta principal.

Ten en cuenta que vincular cientos de cuentas desde un mismo dispositivo/IP puede hacer que WhatsApp las marque como sospechosas o las banee; vincula solo las cuentas que de verdad vayas a usar y espácialas en el tiempo.

```text
!cuentas
!cuenta conectar +<código de país y número>
!cuenta estado <número>
!cuenta reconectar <número>
!cuenta codigo <número>
!cuenta desconectar <número>
!cuenta desconectar <número> confirmar
!cuenta <número> <comando>
```

El control remoto acepta un comando en una sola línea, solo desde el privado del dueño y hacia una cuenta conectada. Ejemplo: `!cuenta 1 !listagrupos`. La respuesta llega al chat privado del dueño. No puede gestionar cuentas, usar `!bh` ni administrar canales. En el control remoto, los comandos de dueño se limitan a consultas sin argumentos; los comandos públicos se ejecutan en el privado de esa cuenta.

El dueño puede registrar canales de WhatsApp con un enlace de invitación o un
JID. La biblioteca no ofrece una enumeración fiable de todos los canales, por
lo que `!cns` muestra los canales registrados y vuelve a verificar el permiso
ADMIN/OWNER antes de activarlos o publicar.

```text
!registrarcanal <enlace o JID>
!cns
!activarcanal <número>
!desactivarcanal
!cn <texto>
```

`!cn` funciona en grupos y en el chat privado del dueño, no en privados de
otras personas. Acepta texto/enlaces, imagen, video, audio, documento, sticker
o contenido citado compatible con WhatsApp. No requiere aprobación del dueño
por cada envío; el canal activo es global. El contenido de cada publicación y
sus adjuntos quedan archivados localmente en `data/whatsapp-channels/`, y el
registro de comandos se guarda en `data/command-history.ndjson` sin argumentos
ni códigos de vinculación. Ambos persisten entre reinicios y no se suben al
repositorio. El archivo de publicaciones puede crecer con el tiempo y ocupar
espacio; el límite por archivo es 100 MiB. Para liberar espacio, elimina manualmente archivos de la carpeta local `data/whatsapp-channels/` cuando el bot esté detenido.

`!bh` es un asistente opcional para elegir si se vacía el historial local y se sale de los grupos, y si se desconectan todas las cuentas secundarias, ninguna o solo las seleccionadas por número. Usa `!bh grupos si/no`, `!bh cuentas no/todas/1,3` y finalmente `!bh ejecutar`; `!bh no` cancela. Las selecciones vencen a los dos minutos. `!bh` no desconecta la cuenta principal, no borra su configuración ni cierra el proceso del bot. No puede borrar mensajes de los teléfonos de otros participantes ni enumerar chats privados completos. Cada cierre secundario depende de la confirmación de WhatsApp; si falla, la sesión se conserva y el bot avisa en el chat del dueño.

El teléfono principal de WhatsApp puede estar desconectado temporalmente: los dispositivos vinculados se conectan de forma independiente. Aun así, WhatsApp indica que se debe volver a abrir la cuenta principal al menos cada 14 días para conservar los dispositivos vinculados; también puede desconectar un dispositivo tras 30 días de inactividad. WhatsApp documenta un máximo de cuatro dispositivos vinculados por cuenta, por lo que el límite de diez cuentas secundarias de este bot no está garantizado por WhatsApp. El servidor/PC o Android con Termux que ejecuta el bot debe permanecer encendido, con internet y con el proceso activo; si se detiene, el bot deja de responder. Si la sesión vinculada se cierra o se desvincula, hay que vincularla de nuevo. Baileys es una biblioteca de terceros no aprobada por WhatsApp, que advierte que el uso de aplicaciones no oficiales puede causar la suspensión temporal o permanente de la cuenta.

Fuentes oficiales: [Dispositivos vinculados](https://faq.whatsapp.com/378279804439436) y [vincular con número de teléfono](https://faq.whatsapp.com/1324084875126592).

La desconexión exige confirmación en un plazo de dos minutos. Los procesos
secundarios aíslan credenciales, datos de juegos y recordatorios por cuenta, y
no se inician si la licencia compartida del bot principal no está activa. La
lista de grupos autorizados y los ajustes generales se comparten entre cuentas.

Tu número de dueño se guarda en `config/owners.json`, y lo que eliges con
!grupos, !privado, !limite, !permitir y !paquete se guarda en `config/settings.json`. Los
dos archivos se quedan en tu teléfono o en tu PC.

#### Cosas a tener en cuenta

- WhatsApp no permite oficialmente bots en cuentas normales, así que
  hay un riesgo pequeño de que bloqueen el número. Si te preocupa, usa
  un número que no sea el principal.
- Lo mejor es que el bot lo uses solo tú o un grupo pequeño. Mientras
  menos gente mande comandos, menos riesgo hay. Con `!privado off` el
  bot deja de responder en chats privados, y con `!permitir` puedes
  dejarlo solo en los grupos que elijas.
- Escribe bien tu número de dueño. La persona que tenga ese número
  puede manejar los comandos del dueño y no tiene límites individuales;
  el límite global de 20 stickers por minuto sigue activo.
- Publicar el número del bot es un riesgo. Si mucha gente le escribe,
  el bot manda muchos mensajes seguidos, y WhatsApp puede tomarlo como
  spam y bloquear el número. Si además algunas personas lo reportan,
  el bloqueo es más probable. Por eso, si lo vas a publicar, usa un
  número aparte que no te importe perder.
- Descarga el bot solo de quien lo creó. Si alguien te pasa una copia
  modificada, ya no se puede asegurar que sea igual.
- Nunca compartas la carpeta `baileys_auth_info`: con ella alguien podría
  entrar a tu WhatsApp.

</details>

## Video tutorial que TikTok eliminó

https://github.com/user-attachments/assets/dbd03b35-76f3-4806-a1fa-f1958b2dbc60

## Comandos

Cuando un comando tarda, el bot muestra `Cargando…` y reacciona con `⏳`.
Al terminar edita ese mensaje a `Listo.` y reacciona con `✅`; si falla,
reacciona con `❌`.

| Comando | Qué hace |
| --- | --- |
| `!s` | Convierte una foto o video en sticker |
| `!s "hola"` | Sticker con el texto "hola" abajo al responder a una foto o video |
| `!s <link>` | Sticker desde un link (TikTok, Facebook, X, YouTube, Instagram o Pinterest), recortado cuadrado y centrado |
| `!s <link> completo` | Igual, pero con el video completo centrado (sin recortar) |
| `!s+a` | Sticker de video con sonido |
| `!s+a <link>` | Sticker con sonido desde un link |
| `!toimg` | Convierte un sticker respondido a imagen JPEG |
| `!mp4` | Convierte un sticker animado respondido a video MP4 |
| `!recortar [barras|blur]` | Convierte un video respondido a 1:1; recorta o conserva todo con barras/fondo difuminado |
| `!tomp3` | Extrae a MP3 el audio del video o audio respondido |
| `!s-name "paquete" "autor"` | Cambia el nombre y el autor de un sticker |
| `!s-name "paquete"` | Cambia el nombre de un sticker y lo deja sin autor |
| `!dcg <link> [duración]` | Descarga hasta 720p de un sitio público que yt-dlp pueda procesar; sin duración, baja el video completo |
| `!ytmp3 <link>` | Descarga audio MP3 desde un enlace público de un sitio admitido |
| `!perfil @usuario` | Foto pública, nombre, número, XP por mensajes, monedas e inventario |
| `!parejas` / `!ship` | Elige dos integrantes distintos y los etiqueta al azar |
| `!trabajar` | Gana monedas; cada cinco usos recibe un objeto emoji |
| `!car 1-5` | Carrera grupal con premio aleatorio |
| `!quiz` | Trivia grupal; sortea el premio entre las respuestas correctas |
| `!acertijo` | Acertijo cooperativo con pistas y premio sorteado entre participantes |
| `!bingo` | Cartón de cinco números y premio por el mejor resultado |
| `!ajustesgrupo` | Resume quién puede escribir, editar información y añadir miembros |
| `bb` / `amor` | Reacciona con 😏 en grupos si aparecen como palabras completas |
| `!comandos` | Muestra los comandos públicos; cada integrante puede usarlo una vez por hora |
| `!menu` / `!menú` / `!options` | Muestra el catálogo completo y los permisos de los comandos |

Todos los integrantes pueden usar los comandos públicos que aparecen en
`!comandos`. El menú completo y sus aliases `!menu`, `!menú`, `!ayuda`, `!help`
y `!options` están reservados al dueño en la cuenta principal. Los menús
especiales como `!menuowner` también quedan reservados.

### Administración de grupos

`!grupo`, `!admins`, `!reglas` y `!ajustesgrupo` son consultas. Los administradores
pueden usar `!tagall` y cambiar `!bienvenida`, `!despedida` y `!antilink`; para
activar `!antilink`, el bot también debe ser administrador.

`!eliminar` (respondiendo a un mensaje), `!fotogp`, `!sacar @usuario` y
`!agregar <número>` requieren que quien inicia la acción y el bot sean
administradores del grupo; los puede usar tanto el dueño como cualquier
administrador del grupo. Todas las acciones se ejecutan al momento, sin código
de confirmación.
`!agregar` intenta añadir directamente y lo anuncia mencionando al número (WhatsApp
muestra su nombre guardado cuando está disponible); si la privacidad del contacto
lo bloquea, le envía al privado un enlace de invitación al grupo (`https://chat.whatsapp.com/...`)
y avisa en el grupo que se le envió esa invitación.

Los cambios iniciados por el dueño con `!cerrarchat`, `!abrirchat`,
`!nombregp`, `!promover` o `!degradar` también requieren permisos administrativos
y son solo del dueño. Se ejecutan al momento. `!linkgrupo` requiere que el dueño
y el bot sean administradores.

### Descarga de video

El único comando para descargar videos es `!dcg <link> [duración]`. Acepta enlaces públicos de YouTube, TikTok, Pinterest y otros sitios que yt-dlp pueda procesar. La compatibilidad varía por sitio y puede cambiar; un extractor listado no garantiza que cada video funcione. Si omites
la duración (`!dcg <link>`), se descarga el video completo. También puedes indicar
`5 s`, `8 s`, `20 minutos`, `todo` o `completo`; si se omite la unidad numérica,
se interpreta en segundos. `todo` y `completo` solicitan el video entero. La
resolución máxima es 720p; si el origen ofrece menos, se descarga la mejor
resolución inferior disponible y no se amplía. Si el archivo no usa MP4/H.264/AAC
compatible, solo `!dcg` lo convierte a H.264/AAC conservando su resolución; esto
puede tardar y la recodificación no es idéntica bit a bit al original. La descarga y conversión temporal tienen
un máximo de 1024 MiB (1 GiB) por video descargado, además de un límite de
almacenamiento temporal de 2 GiB para descarga y normalización. El envío usa un stream para evitar cargar
todo el archivo en memoria, pero WhatsApp puede rechazar archivos que excedan
sus límites aplicables; deja espacio libre en Termux y usa una conexión estable.
Sin Internet no se puede descargar ni enviar hasta que vuelva la conexión.

Todos los comandos usan el prefijo `!`, incluidos los stickers `!s` y `!s+a`. Manda el comando junto con la foto o el video, o respondiendo a un mensaje. Para añadir texto al sticker, responde al medio con `!s "hola"`; los comandos retirados `!sticker`, `!stiker`, `!q`, `!qc`, `!qc2` y `!texto` ya no funcionan.

### Comandos para el dueño

El dueño es tu número personal. El bot te lo pide la primera vez que lo
inicias, después de elegir cómo vincularlo, y lo guarda en
`config/owners.json`. Solo ese número puede usar estos comandos. Si otra
persona los manda, el bot no le contesta.

En la primera configuración también te pregunta por cuántos días podrá usarse
la cuenta vinculada (de 1 a 2000). El plazo empieza cuando WhatsApp conecta.
Al vencer, el bot intenta cerrar la sesión, borra las credenciales locales y
detiene el reinicio automático. Si Termux estuvo apagado al llegar la fecha,
quita manualmente el dispositivo antiguo desde Dispositivos vinculados antes
de volver a vincularlo.

Al dueño el bot le funciona siempre, aunque esté apagado en grupos o en
chats privados.

| Comando | Qué hace |
| --- | --- |
| `!grupos on` / `!grupos off` | Deja que el bot funcione o no en grupos |
| `!privado on` / `!privado off` | Deja que el bot funcione o no en chats privados |
| `!limite on` / `!limite off` | Activa o quita el límite de comandos para todos |
| `!stickers` | `on`/`off`: activa o desactiva los stickers para los integrantes |
| `!descargas` | `on`/`off`: activa o desactiva las descargas para los integrantes |
| `!saludo on` / `!saludo off` | Activa o desactiva el saludo diario (se intenta entre las 8:00 AM y las 12:00 PM) |
| `!newactivar` / `!newdesactivar` | Activa o desactiva la bienvenida con perfil de nuevos integrantes en el grupo |
| `!listagrupos` | Muestra los grupos donde está el bot |
| `!permitir <número>` | Hace que el bot solo funcione en los grupos que permitas |
| `!quitar <número>` | Quita un grupo de los permitidos |
| `!cuentas` | Lista las cuentas secundarias y su estado |
| `!cuenta conectar <número>` | Inicia la vinculación de una cuenta propia (máximo diez secundarias) |
| `!cuenta estado <número>` / `!cuenta reconectar <número>` | Consulta o reinicia una sesión secundaria numerada del 1 al 500 |
| `!cuenta desconectar <número>` | Solicita confirmación privada antes de cerrar y borrar sus credenciales |
| `!cuenta <número> <comando>` | Ejecuta un comando en una secundaria conectada y envía la respuesta al privado del dueño; por ejemplo `!cuenta 1 !listagrupos` |
| `!registrarcanal <enlace o JID>` | Registra un canal en que la cuenta principal puede publicar |
| `!cns` | Enumera los canales registrados y verifica el permiso de publicación |
| `!activarcanal <número>` / `!desactivarcanal` | Selecciona o desactiva el destino global de `!cn` |
| `!cn <texto>` | Publica texto o contenido adjunto/citado en el canal activo; máximo una vez por persona cada 24 h |
| `!bh` | Asistente: elige salir o no de grupos y qué cuentas secundarias desconectar; `!bh ejecutar` confirma y `!bh no` cancela. El proceso y la cuenta principal permanecen activos |
| `!paquete "nombre" "autor"` | Cambia el paquete y el autor de los stickers que hace el bot |
| `!paquete "nombre" +n` | Cambia el paquete y deja como autor el nombre de quien hace el sticker |
| `!paquete "nombre"` | Cambia el paquete y deja los stickers sin autor |
| `!paquete reset` | Vuelve al paquete y al autor de siempre |
| `!sacar @usuario` | Expulsa al momento; lo usa el dueño o un admin del grupo, y requiere que el bot sea admin |

El número de `!permitir` y `!quitar` es el que aparece en `!listagrupos`.
También puedes mandar `!permitir` o `!quitar` dentro del grupo, sin número.
Si no hay grupos permitidos, el bot no responde en ningún grupo. Debes usar `!permitir` para activar cada grupo.

Si no usas `!paquete`, los stickers salen con el paquete OPglobalBOT y con el
nombre de quien los hizo como autor. Con `!paquete` todos salen con el
paquete y el autor que elijas. Los stickers que ya estaban hechos no cambian.

<details>
<summary><b>Límite de uso (toca para ver)</b></summary>

El bot limita cuántos comandos puede mandar cada persona y cada cuánto.
Así WhatsApp tiene menos motivos para tomarlo como spam y el teléfono no
se satura. También evita que una sola persona ocupe el bot todo el tiempo.

Estos límites sirven sobre todo si decides que más personas usen el bot,
por ejemplo en un grupo o si compartes su número. Si lo usas solo
tú o un grupo pequeño, casi no se notan, y puedes apagarlos
con `!limite off`.

| Límite | Qué pasa si alguien se pasa |
| --- | --- |
| 3 s entre un comando y otro | El bot ignora el comando |
| 15 s entre conversiones pesadas (`!s+a`, `!mp4`, `!recortar`, `!s <link>`) | El bot ignora el comando |
| 10 comandos cada 10 s por persona | Avisa cuánto falta |
| 3 conversiones pesadas por minuto | Avisa cuánto falta |
| 10 stickers por hora por persona | Avisa en cuántos minutos puede hacer más |
| 25 comandos cada 10 s en un mismo grupo | Avisa en el grupo cuánto falta |

El aviso sale una sola vez. Mientras tanto, el bot ignora los comandos de
esa persona sin contestar.

Al dueño no le aplica ningún límite, y sus comandos no cuentan para el
límite del grupo.

Con `!limite off` quitas estos límites para todos, y con `!limite on` los
vuelves a activar. Aunque estén apagados, el bot sigue dejando una pausa
corta entre cada mensaje y cada sticker que manda, y nunca envía más de
20 stickers por minuto. Eso no se puede apagar, porque es lo que más protege
el número de un bloqueo.

</details>

### Stickers desde links

Manda `!s` o `!s+a` seguido del link de un video, por ejemplo
`!s https://vm.tiktok.com/...`. El bot baja el video, le quita los bordes
negros y lo recorta en cuadrado. Si agregas `completo`, no lo recorta y el
video sale entero. Con `!s+a` el sticker lleva el sonido del video.

Con `!s+a`, el audio conserva la duración del video hasta un máximo práctico de
120 segundos; si el video es más largo, se recortan los primeros 120 segundos. La
animación visual del sticker usa como máximo los primeros 20 segundos. No hay
límite de duración de origen: también puedes usar videos largos y el bot solo
procesa esos primeros segmentos. Para `!s` desde un enlace, la fuente puede pesar
hasta 512 MiB. Para `!s+a`, la fuente tiene un límite de 80 MiB; el bot descarga
el video completo dentro de ese límite y FFmpeg
recorta localmente los primeros 120 segundos de audio y 20 segundos de imagen.
Si `!s+a` no puede extraer audio, avisa y no envía un sticker silencioso.

Solo acepta links de TikTok, Facebook, X (Twitter), YouTube, Instagram y Pinterest. Con
cualquier otro sitio responde que no está permitido.

De Instagram acepta posts y reels públicos. De un carrusel usa la
primera foto o video. Las historias y las cuentas privadas no funcionan
porque piden iniciar sesión.

De YouTube acepta videos y shorts, también los links `youtu.be`. Los canales
y las listas no.

De Pinterest acepta pines de video y de imagen, también los links cortos
`pin.it`. Los tableros completos no.

El sticker `!s` desde un enlace usa los primeros 20 segundos de imagen; `!s+a`
añade hasta 120 segundos del audio inicial y limita la fuente a 80 MiB.
WhatsApp no publica un máximo oficial para el audio
de este formato; la compatibilidad puede variar según la versión del cliente.

**Links:** `!s <link>` necesita [yt-dlp](https://github.com/yt-dlp/yt-dlp) para TikTok,
Facebook, X, YouTube y Pinterest, e [instaloader](https://instaloader.github.io/) para Instagram.
En Termux, `start.sh` intenta instalar ambos automáticamente; si la instalación falla,
el propio arranque y los comandos indican cómo corregirlo.

Copia y pega cada línea por separado. Los integrantes pueden usar siempre las descargas
y la creación de stickers, sujetos a los límites anti-spam y a las dependencias instaladas.

Termux (instalación manual si `start.sh` no pudo hacerlo):

```
pkg install -y yt-dlp python
```

```
python -m pip install --upgrade instaloader
```

Windows (cmd o PowerShell):

```
winget install yt-dlp.yt-dlp
pip install instaloader
```

Linux: instala el paquete `yt-dlp` con el gestor de tu sistema y luego:

```
pip install instaloader
```

También puedes poner los ejecutables en `bin/yt-dlp` y `bin/instaloader`,
o indicar sus rutas con las variables `YTDLP_PATH` e `INSTALOADER_PATH`.

## Rendimiento

<details>
<summary><b>Velocidad del bot (toca para ver)</b></summary>

El bot hace los stickers en el mismo teléfono o PC donde lo instalaste, así
que la velocidad depende de ese dispositivo. En un teléfono de gama baja los
stickers tardan más que en uno de gama alta o en una PC.

Las fotos salen rápido casi en cualquier dispositivo. Los videos tardan más,
porque el bot los convierte varias veces, bajando la calidad cada vez, hasta
que el sticker pesa lo que WhatsApp permite. `!s+a` tarda un poco más porque
también saca el audio. Con un link, primero tiene que bajar el video, así que
ahí también cuenta tu internet.

El bot convierte hasta 3 videos a la vez. Si llegan más, esperan su turno,
y el bot le avisa a cada uno cuántos archivos hay antes que el suyo.
Si una conversión tarda más de 2 minutos, el bot la cancela y avisa que
tardó demasiado. Si hay más de 30 esperando, reacciona con 🕐 y no hace ese sticker. Los
videos del dueño no hacen fila: pasan primero apenas se libera un espacio y
nunca reciben 🕐.

En Termux puedes cambiar cuántos convierte a la vez al iniciar el bot. En un
teléfono de gama alta puedes subirlo a 5:

```bash
cd ~/BotStickers-Landy-actualizado && FFMPEG_MAX_CONCURRENT=5 bash start.sh
```

Si tu teléfono es de gama baja y Termux se cierra solo mientras hace
stickers, bájalo a 1 con `FFMPEG_MAX_CONCURRENT=1`.

Para que vaya más rápido:

- Desactiva el ahorro de batería para Termux. Si está activado, Android
  puede frenar el bot o cerrarlo.

</details>

# El número debe llevar el código de país, sin espacios ni guiones, por ejemplo:
+50212345678
## Termux

### Instalar

Instala Termux desde [F-Droid](https://f-droid.org/packages/com.termux/),
[GitHub](https://github.com/termux/termux-app/releases) o la
[Play Store](https://play.google.com/store/apps/details?id=com.termux)
y escribe:

```bash
pkg update -y && pkg upgrade -y && pkg install -y git nodejs-lts ffmpeg
git clone https://github.com/islandimoracabrera-cmd/BotStickers-Landy-actualizado.git "$HOME/BotStickers-Landy-actualizado"
cd "$HOME/BotStickers-Landy-actualizado" && bash start.sh
```

La primera vez instala todo lo necesario y te pregunta cómo vincular el
bot: `1` con código o `2` con QR. Luego solicita el número del dueño y la
duración de uso de la cuenta, entre 1 y 2000 días. En ejecuciones sin terminal
interactiva usa 365 días por defecto; puedes cambiarlo con `BOT_SESSION_DAYS`.

Para vincular con código, escribe el número de la cuenta del bot con código de
país, solo dígitos, sin `+`, espacios ni guiones. Después de configurar el
número del dueño y los días de uso, cuando Termux muestre el código de 8
caracteres, introdúcelo inmediatamente **sin guion** en el teléfono del bot:
**WhatsApp > Ajustes > Dispositivos vinculados > Vincular un dispositivo >
Vincular con el número de teléfono**. El número del dueño, solicitado antes de
generar el código, es distinto del número de la cuenta del bot.

### Detener el bot

Presiona `CTRL` + `C` para actualizar y volver a conectar el bot sin cerrar
Termux. Cuando pregunte por la vigencia, escribe 1–2000 para cambiarla, presiona
Enter para mantenerla o escribe `salir` para detener el bot sin reconectarlo.

Para detener solo una instancia, vuelve a su sesión de Termux, presiona `Ctrl+C`
y escribe `salir` cuando pregunte si debe reiniciarse. El siguiente comando
detiene todas las copias que estén corriendo; úsalo solo si quieres apagar todos
los bots:

```bash
pkill -f start.sh; pkill -f "node index.js"
```

Para cerrar Termux por completo, escribe `exit` o toca "Exit" en la
notificación de Termux.

### Volver a iniciar el bot

```bash
cd ~/BotStickers-Landy-actualizado && npm start
```

No hace falta vincularlo de nuevo: la sesión queda guardada en la carpeta
`baileys_auth_info`.

`npm start` usa `start.sh` en Termux/Linux. Si el bot seguía abierto en
segundo plano desde esta misma carpeta, el script cierra esa copia antes de
iniciar para evitar dos conexiones con la misma sesión.

### Actualizar el bot

Con un solo comando (queda disponible tras iniciar el bot una vez):

```bash
actualizar-bot
```

Si hay una versión nueva, guarda aparte tus cambios locales, la instala,
muestra las novedades e inicia el bot.

El bot se actualiza solo al iniciarlo con `bash start.sh` o `npm start`. En
Termux, al pulsar Ctrl+C también detiene el proceso, busca cambios en GitHub y
los instala (solo avance rápido, sin sobrescribir tus cambios). La terminal
indica si hubo una actualización nueva y muestra la lista de cambios. Después
pregunta si quieres cambiar la vigencia: escribe un número entero de 1 a 2000
para contar ese plazo desde que WhatsApp vuelva a conectarse, presiona Enter
para conservar la fecha actual, o escribe `salir` para detenerlo. Luego reinicia el bot dentro del
mismo Termux y reconecta la sesión guardada; no hace falta volver a vincular la
cuenta. Cuando WhatsApp se conecte, el bot envía al dueño un aviso privado con
los días restantes y la fecha de vencimiento. Si no hay conexión o Git no puede
actualizar, intenta reiniciar la versión instalada sin descartar cambios locales.
Si falla la instalación de dependencias, revisa el mensaje y vuelve a iniciar
con `bash start.sh` cuando se resuelva.

Si el bot está detenido, puedes actualizarlo manualmente desde su carpeta:

```bash
cd "$HOME/BotStickers-Landy-actualizado" && git pull --ff-only origin main && npm install --omit=dev --no-audit --no-fund && bash start.sh
```

Si hay cambios locales, falta conexión a Internet o GitHub no está disponible,
el bot conserva esos archivos y vuelve a iniciar con la versión ya instalada.

No pierdes la sesión ni tus ajustes: la carpeta `baileys_auth_info`,
`config/owners.json` y `config/settings.json` no se tocan al actualizar.

### Crear un segundo, tercer o más bots

Cada bot debe vivir en una carpeta separada y tener una sesión de WhatsApp
propia. Usa un número distinto por instancia. No copies carpetas de sesión ni
ajustes de la primera instalación. Varias copias del mismo número pueden
duplicar respuestas o reemplazar la conexión.

Segundo bot:

```bash
git clone https://github.com/islandimoracabrera-cmd/BotStickers-Landy-actualizado.git "$HOME/BotStickers-Landy-2" && cd "$HOME/BotStickers-Landy-2" && bash start.sh
```

Tercer bot:

```bash
git clone https://github.com/islandimoracabrera-cmd/BotStickers-Landy-actualizado.git "$HOME/BotStickers-Landy-3" && cd "$HOME/BotStickers-Landy-3" && bash start.sh
```

Para cada bot adicional, cambia el número por uno que aún no uses:

```bash
N=4
DIR="$HOME/BotStickers-Landy-$N"
git clone https://github.com/islandimoracabrera-cmd/BotStickers-Landy-actualizado.git "$DIR" && cd "$DIR" && bash start.sh
```

Al actualizar, repite el comando de actualización dentro de cada carpeta,
cambiando `BotStickers-Landy-actualizado` por el nombre de esa instancia.

### Error 440 o problemas de conexión

El código 440 (`connectionReplaced`) significa que WhatsApp reemplazó esta
conexión porque otra instancia está usando la misma sesión. No borres
`baileys_auth_info` ni vuelvas a vincular por un 440. Detén las copias del bot
en todas las sesiones de Termux, carpetas y servidores; luego inicia una sola
vez desde la carpeta correcta:

```bash
cd ~/BotStickers-Landy-actualizado && npm start
```

El comando `npm start` ahora pasa por el supervisor que busca copias anteriores.
Si el 440 continúa, revisa los procesos con `ps -A | grep -E 'node|bash'` y
detén los procesos del bot que se estén ejecutando desde otras carpetas.

### Cierre de sesión o volver a vincular

Solo si WhatsApp indica que la sesión se cerró (por ejemplo, código 401) y ya
no está vinculada, borra la sesión y vuelve a vincularlo:

```bash
rm -rf ~/BotStickers-Landy-actualizado/baileys_auth_info
rm -f ~/BotStickers-Landy-actualizado/qr.txt
cd ~/BotStickers-Landy-actualizado && bash start.sh
```

No reutilices un código rechazado: los códigos son temporales. Si aparece el
código 405, revisa `tail -n 30 logs/error.log` sin compartir números, códigos,
JID ni la carpeta `baileys_auth_info`.

### Eliminar el bot por completo

1. Detén el bot.
2. Cierra la sesión en WhatsApp (los pasos están más abajo, en
   "Cerrar la sesión del dispositivo vinculado").
3. Borra la carpeta del bot:

   ```bash
   rm -rf ~/BotStickers-Landy-actualizado
   ```

4. Opcional: si no usas Node.js ni ffmpeg para otra cosa, también puedes
   quitarlos:

   ```bash
   pkg uninstall -y nodejs-lts ffmpeg
   ```


## Windows

### Instalar

1. Instala [Node.js](https://nodejs.org) (versión 20 o más nueva).
2. Instala ffmpeg. En PowerShell o CMD:

   ```
   winget install Gyan.FFmpeg
   ```

3. Descarga el bot en Code > Download ZIP y descomprímelo.
4. Abre `iniciar.bat`. La primera vez instala las dependencias y te
   pregunta cómo vincular el bot, igual que en Termux.

### Detener el bot

Cierra la ventana de `iniciar.bat`. También puedes presionar `Ctrl` + `C`
y, cuando pregunte "¿Desea terminar el trabajo por lotes?", escribir `S`
y Enter.

### Volver a iniciar el bot

Abre `iniciar.bat` otra vez. No hace falta vincularlo de nuevo.

### Actualizar el bot

Detén el bot, descarga otra vez el ZIP y descomprímelo. Copia a la
carpeta nueva la carpeta `baileys_auth_info` y los archivos
`config/owners.json`, `config/settings.json` y `config/session-license.json`
de la vieja si existen. Copia también `data/` si quieres conservar las cuentas
secundarias y sus datos. Mantén privadas esas carpetas y archivos. Luego abre
`iniciar.bat`. Si falta `config/session-license.json`, la vigencia local puede
configurarse otra vez al iniciar el bot.

### Problemas de conexión o volver a vincular

Si el bot no conecta, se desconecta todo el tiempo o cerraste la sesión
en WhatsApp, detén el bot, borra la carpeta `baileys_auth_info` y abre
`iniciar.bat` otra vez.

### Eliminar el bot por completo

1. Detén el bot.
2. Cierra la sesión en WhatsApp (los pasos están abajo).
3. Borra la carpeta donde descomprimiste el bot.
4. Opcional: si no usas Node.js ni ffmpeg para otra cosa, desinstala
   Node.js desde Configuración > Aplicaciones, y ffmpeg con:

   ```
   winget uninstall Gyan.FFmpeg
   ```

## Cerrar la sesión del dispositivo vinculado

Esto desconecta el bot de tu WhatsApp. Sirve si ya no lo vas a usar, si
crees que alguien más tiene tu sesión o si quieres vincular otro número.

1. Abre WhatsApp en tu teléfono.
2. En Android toca los tres puntos (⋮) arriba a la derecha. En iPhone
   ve a Configuración.
3. Entra en Dispositivos vinculados.
4. Toca el dispositivo del bot y luego Cerrar sesión.

Después de esto el bot ya no puede entrar. Si lo inicias, mostrará
"Sesión cerrada por WhatsApp". Para volver a usarlo, sigue los pasos de
"Problemas de conexión o volver a vincular" de Termux o de Windows.

Si cambias de teléfono o vuelves a vincular el bot, quita también el
dispositivo viejo desde Dispositivos vinculados.
