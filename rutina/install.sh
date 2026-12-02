#!/usr/bin/env bash
# rutina/install.sh — instala la rutina diaria + el tracker-server (+ bot Telegram si hay token).
#   bash rutina/install.sh --hora 06:00 --mocks 3        # Linux: systemd --user; macOS/otros: crontab
#   bash rutina/install.sh --uninstall
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; HORA="06:00"; MOCKS=3; UN=0
while [ $# -gt 0 ]; do case "$1" in --hora) HORA="$2"; shift 2;; --mocks) MOCKS="$2"; shift 2;; --uninstall) UN=1; shift;; *) echo "arg desconocido $1"; exit 1;; esac; done
NODE="$(command -v node)"; PY="$(command -v python3)"; PATHV="$(dirname "$NODE"):$(dirname "$(command -v claude)"):/usr/local/bin:/usr/bin:/bin"
HAS_TG=0; grep -q '^TELEGRAM_BOT_TOKEN=.\+' "$ROOT/tools/.env" 2>/dev/null && HAS_TG=1

if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  U="$HOME/.config/systemd/user"; mkdir -p "$U"
  if [ $UN = 1 ]; then systemctl --user disable --now trabajo-rutina.timer trabajo-tracker.service trabajo-telegram.service 2>/dev/null || true; rm -f "$U"/trabajo-{rutina.service,rutina.timer,tracker.service,telegram.service}; systemctl --user daemon-reload; echo "desinstalado"; exit 0; fi
  cat > "$U/trabajo-rutina.service" <<S
[Unit]
Description=Búsqueda laboral: rutina diaria (envíos, mocks, prospección)
After=network-online.target
[Service]
Type=oneshot
WorkingDirectory=$ROOT
Environment=PATH=$PATHV
Environment=HOME=$HOME
Environment=MOCKS=$MOCKS
ExecStart=/bin/bash $ROOT/rutina/daily.sh
TimeoutStartSec=7200
S
  cat > "$U/trabajo-rutina.timer" <<S
[Unit]
Description=Dispara la rutina de búsqueda laboral cada día
[Timer]
OnCalendar=*-*-* $HORA:00
Persistent=true
[Install]
WantedBy=timers.target
S
  cat > "$U/trabajo-tracker.service" <<S
[Unit]
Description=Tracker de puestos (http://localhost:8123/tracker.html)
After=network-online.target
[Service]
WorkingDirectory=$ROOT/pipeline
Environment=PATH=$PATHV
Environment=HOME=$HOME
Environment=PORT=8123
ExecStart=$PY $ROOT/pipeline/tracker-server.py
Restart=on-failure
[Install]
WantedBy=default.target
S
  systemctl --user daemon-reload; systemctl --user enable --now trabajo-rutina.timer trabajo-tracker.service
  if [ $HAS_TG = 1 ]; then
    cat > "$U/trabajo-telegram.service" <<S
[Unit]
Description=Bot Telegram de dudas del pipeline
After=network-online.target
[Service]
WorkingDirectory=$ROOT
Environment=PATH=$PATHV
Environment=HOME=$HOME
ExecStart=$NODE $ROOT/app/auto/telegram.mjs
Restart=always
RestartSec=10
[Install]
WantedBy=default.target
S
    systemctl --user daemon-reload; systemctl --user enable --now trabajo-telegram.service
  fi
  systemctl --user list-timers trabajo-rutina.timer --no-pager
else
  # ponytail: crontab sin tracker-server persistente; en macOS levantarlo a mano o con launchd si hace falta
  TAG="# trabajo-rutina"; H="${HORA%%:*}"; M="${HORA##*:}"
  (crontab -l 2>/dev/null | grep -v "$TAG" || true; [ $UN = 1 ] || echo "$M $H * * * cd $ROOT && PATH=$PATHV MOCKS=$MOCKS /bin/bash rutina/daily.sh >> app/data/cron.log 2>&1 $TAG") | crontab -
  [ $UN = 1 ] && echo "desinstalado" || { echo "crontab instalado a las $HORA. Tracker: python3 pipeline/tracker-server.py (dejarlo corriendo)"; }
fi
