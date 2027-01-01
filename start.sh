#!/data/data/com.termux/files/usr/bin/bash
cd "$(dirname "$0")" || exit 1

LOCK_DIR="$(pwd -P)/.landy-bot.lock"
acquire_bot_lock() {
  local attempt pid stale_dir moved_pid temp_pid
  for attempt in 1 2 3; do
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      temp_pid="$LOCK_DIR/pid.tmp.$$"
      if ! printf '%s\n' "$$" > "$temp_pid" || ! mv "$temp_pid" "$LOCK_DIR/pid"; then
        rm -f "$temp_pid"
        rmdir "$LOCK_DIR" 2>/dev/null || true
        echo "No se pudo registrar el PID de esta instancia."
        return 1
      fi
      return 0
    fi
    [ -d "$LOCK_DIR" ] || continue
    pid=$(cat "$LOCK_DIR/pid" 2>/dev/null)
    case "$pid" in ''|*[!0-9]*)
      echo "El lock existente no tiene un PID válido; no lo borraré para evitar detener otra instancia."
      return 1 ;;
    esac
    if [ "$pid" = "$$" ]; then
      return 0
    fi
    if [ "$pid" -gt 1 ] && kill -0 "$pid" 2>/dev/null; then
      echo "Ya hay un bot en ejecución en esta carpeta (PID $pid)."
      return 1
    fi
    stale_dir="${LOCK_DIR}.stale.$$.$attempt"
    mv "$LOCK_DIR" "$stale_dir" 2>/dev/null || continue
    moved_pid=$(cat "$stale_dir/pid" 2>/dev/null)
    if [ "$moved_pid" = "$pid" ] && ! kill -0 "$moved_pid" 2>/dev/null; then
      rm -rf "$stale_dir" 2>/dev/null || return 1
      continue
    fi
    if [ ! -e "$LOCK_DIR" ]; then mv "$stale_dir" "$LOCK_DIR" 2>/dev/null || true; fi
    echo "El lock cambió mientras se comprobaba; no lo borraré."
    return 1
  done
  echo "No se pudo adquirir el lock de esta instancia."
  return 1
}
release_bot_lock() {
  local pid
  pid=$(cat "$LOCK_DIR/pid" 2>/dev/null)
  [ "$pid" = "$$" ] && rm -rf -- "$LOCK_DIR"
}
STOP_REQUESTED=0
STOP_AFTER_INTERRUPT=0
handle_stop_signal() {
  STOP_REQUESTED=1
}
# Descarga la última versión de GitHub. Nunca sobrescribe cambios propios:
# si chocan con la actualización, git se niega y se conserva lo instalado.
BOT_UPDATED=0
update_bot() {
  BOT_UPDATED=0
  [ -d .git ] || { echo "No puedo actualizar: esta carpeta no se instaló con git clone."; return 1; }
  command -v git >/dev/null || { echo "Falta Git. Instálalo con: pkg install git"; return 1; }
  local old_head new_head
  local git_net=(git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=15)
  local limit=()
  command -v timeout >/dev/null && limit=(timeout 45s)

  echo "Buscando actualizaciones en GitHub..."
  GIT_TERMINAL_PROMPT=0 "${limit[@]}" "${git_net[@]}" fetch -q || {
    echo "No se pudo conectar con GitHub. Sigo con la versión instalada."
    return 1
  }
  old_head=$(git rev-parse HEAD 2>/dev/null) || return 1
  if [ "$(git rev-list --count 'HEAD..@{u}' 2>/dev/null)" = 0 ]; then
    echo "No hay actualizaciones nuevas: ya tienes la última versión."
    return 0
  fi
  # npm reescribe package-lock.json solo; eso no debe bloquear la actualización.
  git checkout -q -- package-lock.json 2>/dev/null
  if ! git merge --ff-only -q '@{u}'; then
    echo "No se pudo actualizar porque hay cambios locales en los archivos de arriba."
    echo "Para guardarlos aparte y actualizar: git stash -u && git pull --ff-only"
    return 1
  fi
  new_head=$(git rev-parse HEAD)
  BOT_UPDATED=1
  if ! git diff --quiet "$old_head" "$new_head" -- package.json package-lock.json; then
    echo "Instalando dependencias nuevas..."
    npm install --omit=dev --no-audit --no-fund || echo "No se pudieron instalar las dependencias. Revisa tu internet."
  fi
  local total news
  total=$(git rev-list --count --no-merges "$old_head..$new_head")
  news=$(git log --no-merges --format='  - %s' -n 15 "$old_head..$new_head")
  [ "$total" -gt 15 ] && news="$news
  ... y $((total - 15)) cambios más."
  # Se guarda para volver a mostrarlo después de limpiar la pantalla.
  export BOT_UPDATE_SUMMARY="✅ Se instaló una actualización nueva. Novedades:
$news"
  echo ""
  echo "$BOT_UPDATE_SUMMARY"
  echo ""
  return 0
}
update_after_interrupt() {
  [ "$IS_TERMUX" = 1 ] || { echo "Bot detenido. La actualización automática al salir solo está habilitada en Termux."; return 1; }
  update_bot
}
ask_restart_session_days() {
  [ "$IS_TERMUX" = 1 ] && [ -t 0 ] || { echo "No hay terminal interactiva; conservaré la vigencia actual."; return 0; }
  local answer
  while true; do
    printf "\n¿Quieres cambiar la vigencia? Escribe 1–2000 días, Enter para mantener la fecha actual, o 'salir' para detener el bot: "
    if ! IFS= read -r answer; then answer=""; fi
    case "$answer" in
      ""|m|M|mantener|Mantener|MANTENER)
        echo "Se mantiene la vigencia y la fecha de vencimiento actuales."
        return 0 ;;
      salir|Salir|SALIR|exit|EXIT)
        STOP_AFTER_INTERRUPT=1
        echo "Se detendrá el bot sin volver a conectarlo."
        return 0 ;;
      *[!0-9]*)
        echo "Escribe un número entero entre 1 y 2000, o presiona Enter para mantener." ;;
      *)
        if BOT_SESSION_RESTART_DAYS="$answer" node -e '
          const days = Number(process.env.BOT_SESSION_RESTART_DAYS);
          if (!Number.isSafeInteger(days) || days < 1 || days > 2000) process.exit(1);
          require("./config/sessionLicense").setSessionDays(days);
        '; then
          echo "Nueva vigencia guardada: $answer días desde que WhatsApp vuelva a conectarse."
          return 0
        fi
        echo "El plazo debe ser un número entero entre 1 y 2000. Inténtalo otra vez." ;;
    esac
  done
}
acquire_bot_lock || exit 1
trap release_bot_lock EXIT
trap handle_stop_signal INT TERM HUP

IS_TERMUX=0
[ -n "$PREFIX" ] && [ "${PREFIX#*com.termux}" != "$PREFIX" ] && IS_TERMUX=1

HERE=$(pwd -P)
if [ "$IS_TERMUX" = 1 ] && case "$HERE" in /storage/*|/sdcard/*|/mnt/*) true;; *) false;; esac; then
  DEST="$HOME/$(basename "$HERE")"
  if [ -e "$DEST" ]; then
    echo "Ya existe $DEST. Usa: cd $DEST && bash start.sh"
    exit 1
  fi
  mkdir -p "$DEST" && cp -r . "$DEST"/ && rm -rf "$DEST/node_modules" || { echo "No se pudo mover la carpeta."; exit 1; }
  echo "La carpeta se movió a $DEST"
  exec bash "$DEST/start.sh"
fi

stop_old_copy() {
  [ -d /proc ] || return
  local here dir pid cmd found="" alive=""
  here=$(pwd -P)
  for dir in /proc/[0-9]*; do
    pid=${dir#/proc/}
    [ "$pid" = "$$" ] || [ "$pid" = "$PPID" ] && continue
    [ "$(readlink "$dir/cwd" 2>/dev/null)" = "$here" ] || continue
    cmd=$(tr '\0' ' ' < "$dir/cmdline" 2>/dev/null)
    case "$cmd" in
      *node*" index.js"*|*"bash "*"start.sh"*) found="$found $pid" ;;
    esac
  done
  [ -n "$found" ] || return
  echo "El bot ya estaba abierto. Cerrando la copia anterior..."
  kill $found 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    alive=""
    for pid in $found; do kill -0 "$pid" 2>/dev/null && alive="$alive $pid"; done
    [ -z "$alive" ] && break
    sleep 1
  done
  [ -n "$alive" ] && kill -9 $alive 2>/dev/null
}
stop_old_copy

if [ "$IS_TERMUX" = 1 ]; then
  NEED=""
  command -v node >/dev/null || NEED="$NEED nodejs-lts"
  command -v ffmpeg >/dev/null || NEED="$NEED ffmpeg"
  [ -f "$PREFIX/share/fonts/TTF/DejaVuSans-Bold.ttf" ] || NEED="$NEED ttf-dejavu"
  if [ -n "$NEED" ]; then
    echo "Instalando$NEED"
    pkg update -y && pkg upgrade -y && pkg install -y $NEED || { echo "No se pudo instalar:$NEED"; exit 1; }
  fi
else
  command -v node >/dev/null || { echo "Falta Node.js 20 o más nuevo."; exit 1; }
  command -v ffmpeg >/dev/null || { echo "Falta ffmpeg."; exit 1; }
fi

if ! node -v >/dev/null 2>&1; then
  echo "Node.js está instalado pero no arranca."
  if [ "$IS_TERMUX" = 1 ]; then
    echo "Ejecuta: pkg update && pkg upgrade -y"
    echo "Después vuelve a abrir el bot con: bash start.sh"
  fi
  exit 1
fi

if ! ffmpeg -version >/dev/null 2>&1; then
  echo "ffmpeg está instalado pero no arranca."
  [ "$IS_TERMUX" = 1 ] && echo "Ejecuta: pkg update && pkg upgrade -y"
  exit 1
fi

# Actualiza solo al iniciar (desactívalo con BOT_NO_UPDATE_CHECK=1).
if [ -z "$BOT_NO_UPDATE_CHECK" ] && [ -t 0 ]; then
  update_bot
  [ "$BOT_UPDATED" = 1 ] && BOT_NO_UPDATE_CHECK=1 exec bash ./start.sh
fi

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Se necesita Node.js 20 o más nuevo."
  [ "$IS_TERMUX" = 1 ] && echo "Usa: pkg upgrade -y nodejs-lts"
  exit 1
fi

if ! ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libwebp; then
  echo "ffmpeg no tiene libwebp, los stickers no van a funcionar."
fi

if ! command -v yt-dlp >/dev/null && [ ! -x bin/yt-dlp ] && [ ! -x "$HOME/.local/bin/yt-dlp" ] && [ -z "$YTDLP_PATH" ]; then
  if [ "$IS_TERMUX" = 1 ]; then
    echo "Falta yt-dlp. Intentando instalarlo para activar las descargas..."
    pkg install -y yt-dlp >/dev/null 2>&1 || {
      pkg install -y python >/dev/null 2>&1 && python -m pip install --upgrade yt-dlp || true
    }
  else
    echo "Aviso: falta yt-dlp. Instálalo con el gestor de tu sistema o: python3 -m pip install --user yt-dlp"
  fi
fi

if ! command -v instaloader >/dev/null && [ ! -x bin/instaloader ] && [ ! -x "$HOME/.local/bin/instaloader" ] && [ -z "$INSTALOADER_PATH" ]; then
  if [ "$IS_TERMUX" = 1 ]; then
    echo "Falta instaloader. Intentando instalarlo para activar Instagram..."
    pkg install -y python >/dev/null 2>&1 && python -m pip install --upgrade instaloader || true
  else
    echo "Aviso: falta instaloader para Instagram. Instálalo con: python3 -m pip install --user instaloader"
  fi
fi

echo "Diagnóstico de descargas:"
if command -v yt-dlp >/dev/null || [ -x bin/yt-dlp ] || [ -x "$HOME/.local/bin/yt-dlp" ]; then
  echo "  yt-dlp: OK"
else
  echo "  yt-dlp: FALTA (TikTok, Facebook, X, YouTube y Pinterest no funcionarán)"
fi
if command -v instaloader >/dev/null || [ -x bin/instaloader ] || [ -x "$HOME/.local/bin/instaloader" ]; then
  echo "  instaloader: OK"
else
  echo "  instaloader: FALTA (Instagram no funcionará)"
fi

MISSING=$(node -e '
  const deps = Object.keys(require("./package.json").dependencies || {});
  const fs = require("fs");
  console.log(deps.filter((d) => !fs.existsSync(`node_modules/${d}/package.json`)).join(" "));
')
if [ -n "$MISSING" ]; then
  echo "Instalando dependencias..."
  npm install --omit=dev --no-audit --no-fund || { echo "No se pudieron instalar las dependencias. Revisa tu internet."; exit 1; }
fi

command -v termux-wake-lock >/dev/null && termux-wake-lock

export FFMPEG_MAX_CONCURRENT="${FFMPEG_MAX_CONCURRENT:-3}"

# Crea el comando "actualizar-bot". Si ya apunta a otra copia del bot, se respeta.
install_update_command() {
  [ "$IS_TERMUX" = 1 ] && [ -d "$PREFIX/bin" ] || return 0
  local command_file="$PREFIX/bin/actualizar-bot" target
  if [ -f "$command_file" ]; then
    target=$(sed -n 's/^# destino=//p' "$command_file")
    [ -n "$target" ] && [ "$target" != "$HERE" ] && [ -f "$target/actualizar.sh" ] && return 0
  fi
  printf '#!%s/bin/bash\n# destino=%s\nexec bash %q\n' "$PREFIX" "$HERE" "$HERE/actualizar.sh" > "$command_file" &&
    chmod +x "$command_file"
}
install_update_command

[ -t 1 ] && { clear 2>/dev/null || printf '\033c'; }
if [ -n "$BOT_UPDATE_SUMMARY" ]; then
  echo "$BOT_UPDATE_SUMMARY"
  echo ""
  unset BOT_UPDATE_SUMMARY
fi
while true; do
  if [ "$STOP_REQUESTED" -eq 1 ]; then
    update_after_interrupt
    if [ "$IS_TERMUX" = 1 ]; then
      ask_restart_session_days
      [ "$STOP_AFTER_INTERRUPT" -eq 1 ] && break
      STOP_REQUESTED=0
      export BOT_NO_UPDATE_CHECK=1
      echo "Volviendo a iniciar el bot con la sesión guardada; Termux permanecerá abierto."
      exec bash ./start.sh
    fi
    break
  fi
  BOT_SUPERVISED=1 node index.js
  exit_code=$?
  if [ "$STOP_REQUESTED" -eq 1 ] || [ "$exit_code" -eq 130 ] || [ "$exit_code" -eq 143 ]; then
    update_after_interrupt
    if [ "$IS_TERMUX" = 1 ]; then
      ask_restart_session_days
      [ "$STOP_AFTER_INTERRUPT" -eq 1 ] && break
      STOP_REQUESTED=0
      export BOT_NO_UPDATE_CHECK=1
      echo "Volviendo a iniciar el bot con la sesión guardada; Termux permanecerá abierto."
      exec bash ./start.sh
    fi
    break
  fi
  # !actualizar ya descargó la versión nueva: se recarga todo, también start.sh.
  if [ "$exit_code" -eq 44 ]; then
    export BOT_NO_UPDATE_CHECK=1
    exec bash ./start.sh
  fi
  if [ -f config/session-expired ]; then
    echo "El plazo de uso terminó. El bot quedó desconectado y no se reiniciará automáticamente."
    echo "Para volver a vincular una cuenta, inicia de nuevo con: npm start"
    break
  fi
  if [ "$exit_code" -eq 42 ]; then
    echo "El plazo de uso terminó. El bot quedó desconectado y no se reiniciará automáticamente."
    echo "Para volver a vincular una cuenta, inicia de nuevo con: npm start"
    break
  fi
  if [ "$exit_code" -eq 43 ]; then
    echo "El bot se detuvo por un error que requiere revisión manual. Corrige el problema y vuelve a iniciarlo."
    break
  fi
  echo "El bot se cerró. Reiniciando en 5 s (Ctrl+C para actualizar y reconectar)."
  sleep 5
done
