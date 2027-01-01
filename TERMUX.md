# BotStickers-Landy-actualizado en Termux para Android

## Requisitos

Instala Termux desde F-Droid o desde el repositorio oficial de GitHub. Después ejecuta:

```bash
pkg update -y && pkg upgrade -y
pkg install -y git nodejs-lts ffmpeg
```

## Descargar desde GitHub

Usa el repositorio de Landy:

```bash
cd ~
git clone https://github.com/islandimoracabrera-cmd/BotStickers-Landy-actualizado.git
cd BotStickers-Landy-actualizado
```

El repositorio es público; no necesitas autenticación para clonarlo. También puedes descargar el ZIP desde GitHub y descomprimirlo en Termux.

## Crear una segunda, tercera o más instancias

Cada copia necesita su propia carpeta y su propia sesión de WhatsApp. Usa un
número diferente para cada bot y no copies `baileys_auth_info`, `config`, `data`
ni `logs` de la primera carpeta. Si conectas varias copias del mismo número a
los mismos grupos, pueden responder duplicado o reemplazarse la conexión.

Para crear el segundo bot:

```bash
git clone https://github.com/islandimoracabrera-cmd/BotStickers-Landy-actualizado.git "$HOME/BotStickers-Landy-2"
cd "$HOME/BotStickers-Landy-2" && bash start.sh
```

Para crear el tercero:

```bash
git clone https://github.com/islandimoracabrera-cmd/BotStickers-Landy-actualizado.git "$HOME/BotStickers-Landy-3"
cd "$HOME/BotStickers-Landy-3" && bash start.sh
```

Para cada bot adicional, cambia `4` por un número que aún no uses:

```bash
N=4
DIR="$HOME/BotStickers-Landy-$N"
git clone https://github.com/islandimoracabrera-cmd/BotStickers-Landy-actualizado.git "$DIR" && cd "$DIR" && bash start.sh
```

Completa el vínculo de WhatsApp y el número del dueño al iniciar cada copia.
Deja cada instancia en su propia carpeta y ejecútala desde esa carpeta.

## Instalar y arrancar

```bash
npm install
bash start.sh
```

El script comprueba Node.js 20+, ffmpeg con soporte WebP, la fuente para stickers
y las dependencias de Node. También intenta instalar automáticamente `yt-dlp` e
`instaloader`, necesarios para las descargas. Luego permite vincular el número del
bot con QR o código de vinculación, solicita el número del dueño y pregunta por
cuántos días se podrá usar la cuenta (de 1 a 2000). El plazo empieza cuando
WhatsApp confirma la conexión.

Si eliges código, escribe el número del bot con código de país, solo dígitos y sin
`+`, espacios ni guiones. Después de ingresar el número del dueño y los días de
uso, espera a que Termux muestre el código de 8 caracteres y escríbelo
inmediatamente, sin guion. En el teléfono del bot abre WhatsApp, entra
en **Ajustes > Dispositivos vinculados > Vincular un dispositivo > Vincular con el
número de teléfono**. No uses el número del dueño: el número solicitado debe ser
el de la cuenta que funcionará como bot.

Al vencer el plazo, el bot intenta cerrar la sesión de WhatsApp, elimina sus
credenciales locales y no se reinicia automáticamente. Si Termux estuvo cerrado
cuando venció, elimina también el dispositivo anterior desde WhatsApp >
Dispositivos vinculados antes de volver a enlazarlo.

Si WhatsApp rechaza el código, no lo reutilices. Detén el bot con `Ctrl+C`, borra
solo la sesión incompleta y vuelve a intentarlo:

```bash
rm -rf ~/BotStickers-Landy-actualizado/baileys_auth_info
rm -f ~/BotStickers-Landy-actualizado/qr.txt
cd ~/BotStickers-Landy-actualizado && bash start.sh
```

El código es temporal y no debe compartirse. Si el problema continúa, consulta las
últimas líneas de `logs/error.log` sin publicar números, códigos, JID ni archivos
de `baileys_auth_info`.

Para comprobar el proyecto antes de vincular WhatsApp:

```bash
npm test
```

El bot aplica internamente a las solicitudes de integrantes un límite antispam
de 160 mensajes por hora. En grupos con más de 50 integrantes aplica además un
máximo de 80 mensajes por hora. Las acciones del dueño tienen prioridad interna
y no consumen esta cuota. Estos límites no aparecen como comandos públicos ni
como información del menú.

`!perfil` muestra el nombre, número, usuario etiquetado, XP, monedas, inventario
y foto pública cuando WhatsApp lo permite. El estado y algunos datos pueden no
estar disponibles si la persona tiene privacidad activada, usa un LID o WhatsApp
no entrega ese dato a la cuenta del bot; el bot no puede saltarse esas restricciones.

Si el arranque no pudo instalar las herramientas de enlaces, ejecuta manualmente:

```bash
pkg install -y yt-dlp python
python -m pip install --upgrade instaloader
```

`!perfilinfo <link o @usuario>` y `!videoinfo <link>` consultan información pública sin
iniciar sesión ni usar cookies de TikTok o YouTube. Para obtener métricas de
YouTube, mantén `yt-dlp` actualizado; `start.sh` lo instala si falta, pero no
actualiza una versión que ya esté instalada. Actualízalo con:

```bash
pkg update -y && pkg install -y yt-dlp
```

TikTok solo permite mostrar datos que la página pública devuelva. Si TikTok dice
que no encuentra el perfil/video, o es privado o fue eliminado, no hay datos que
el bot pueda consultar anónimamente; comprueba que el enlace y el `@usuario` sean
correctos.

Con esas herramientas, `!dcg <link> [duración]` descarga videos de YouTube,
TikTok, Pinterest y otros enlaces públicos que yt-dlp pueda procesar; la compatibilidad
varía por sitio y puede cambiar. Si omites la duración, intenta bajar el video completo.
`!dcg` usa un máximo de 720p y baja a una resolución menor cuando el origen no
ofrece esa calidad; cada video descargado tiene un máximo de 1024 MiB (1 GiB).
La descarga y normalización usan hasta 2 GiB de espacio temporal; `!ytmp3`
descarga audio. El envío depende de la conexión y de los límites de WhatsApp. En Instagram se
aceptan publicaciones y reels públicos; no se incluyen historias ni cuentas privadas.

Los convertidores disponibles son:

```text
!toimg       Responde a un sticker para convertirlo en imagen
!mp4         Responde a un sticker animado para convertirlo en video MP4
!recortar    Responde a un video para convertirlo a formato 1:1
!tomp3       Responde a un video o audio (máximo 80 MiB; timeout de 90 s) para extraer MP3
```

## Mantenerlo activo

Concede a Termux permiso de batería sin restricciones desde los ajustes de Android. Para mantener la CPU activa mientras el bot corre:

```bash
termux-wake-lock
```

Para detener solo esta instancia, presiona `Ctrl+C` y escribe `salir` cuando el
script pregunte si quieres reiniciarla. Para volver a iniciarla después:

```bash
cd ~/BotStickers-Landy-actualizado
bash start.sh
```

## Actualizar una instancia

Si el bot está abierto en una terminal interactiva, `Ctrl+C` activa la búsqueda
de actualizaciones y el reinicio de esa misma copia. También puedes detener esa
instancia y actualizarla manualmente. Reemplaza `BotStickers-Landy-actualizado`
por `BotStickers-Landy-2`, `BotStickers-Landy-3` u otra carpeta:

```bash
cd "$HOME/BotStickers-Landy-actualizado" && git pull --ff-only origin main && npm install --omit=dev --no-audit --no-fund && bash start.sh
```

Repite la actualización por separado en cada carpeta. No ejecutes dos procesos
desde la misma carpeta; cada copia guarda su propia sesión y ajustes.

## Iniciar automáticamente al encender Android (opcional)

Primero inicia el bot manualmente y termina la vinculación desde Termux. Para
mantenerlo activo, instala **Termux:Boot** y **Termux:API** desde la misma fuente
que Termux; abre ambas apps una vez. Después, en Termux instala el paquete cliente:

```bash
pkg install -y termux-api
mkdir -p ~/.termux/boot
cat > ~/.termux/boot/start-bot <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
cd "$HOME/BotStickers-Landy-actualizado"
bash start.sh >> "$HOME/BotStickers-Landy-actualizado-boot.log" 2>&1
EOF
chmod +x ~/.termux/boot/start-bot
```

En Ajustes de Android, permite que Termux y Termux:Boot se ejecuten en segundo
plano y exclúyelos de la optimización de batería. Android y algunos fabricantes
pueden detener procesos en segundo plano; si ocurre, abre Termux y ejecuta
`cd ~/BotStickers-Landy-actualizado && bash start.sh`.

## Datos que no deben subirse

No publiques ni compartas:

- `baileys_auth_info/`
- `config/owners.json`
- `config/settings.json`
- `data/`
- `logs/`

El `.gitignore` ya excluye esos datos. Nunca subas la carpeta de sesión a GitHub: permite acceder a la cuenta de WhatsApp vinculada.

## Comandos principales

Usa `!comandos` para ver los comandos públicos (una vez por hora). Los menús completos son solo para
el dueño; la guía completa está en `COMANDOS_NUEVOS.md`.
