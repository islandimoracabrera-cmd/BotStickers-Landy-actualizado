#!/data/data/com.termux/files/usr/bin/bash
# Actualiza el bot desde GitHub y lo inicia. Uso: actualizar-bot  (o: bash actualizar.sh)
cd "$(dirname "$0")" || exit 1
[ -d .git ] || { echo "Esta carpeta no se instaló con git clone; no se puede actualizar."; exit 1; }

# Si hay una versión nueva y cambiaste archivos del bot, se guardan aparte para
# que no la bloqueen. La sesión y los ajustes no se tocan (Git los ignora).
if git fetch -q 2>/dev/null && [ "$(git rev-list --count 'HEAD..@{u}' 2>/dev/null)" != 0 ]; then
  cambios=(. ':(exclude).landy-bot.lock*')
  if [ -n "$(git status --porcelain -- "${cambios[@]}")" ]; then
    git stash push -q -u -m "antes de actualizar" -- "${cambios[@]}" || { echo "No pude guardar tus cambios; no actualizo."; exit 1; }
    echo "Guardé tus cambios aparte. Para verlos: git stash list"
  fi
fi

unset BOT_NO_UPDATE_CHECK
exec bash ./start.sh
