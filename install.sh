#!/bin/sh
# Richtet Plausch auf einem Server mit Docker ein. Erneut ausführen = aktualisieren.
set -eu
cd "$(dirname "$0")"
docker compose version >/dev/null 2>&1 || { echo "Docker fehlt: https://docs.docker.com/engine/install/"; exit 1; }
if [ ! -f .env ]; then
  printf 'Domain (z. B. chat.example.de): '; read -r domain
  case "$domain" in ''|*[!a-zA-Z0-9.-]*) echo "Ungültige Domain"; exit 1;; esac
  code=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
  (umask 077; printf 'DOMAIN=%s\nINVITE_CODE=%s\n' "$domain" "$code" > .env)
fi
docker compose up -d --build --wait
docker image prune -f >/dev/null
git rev-parse HEAD > .installed 2>/dev/null || true
# Stündlich nach neuen Versionen sehen (nur auf Servern mit systemd, als root)
if [ -d /run/systemd/system ] && [ "$(id -u)" = 0 ] && [ -d .git ]; then
  cat > /etc/systemd/system/plausch-update.service <<U
[Unit]
Description=Plausch aktualisieren
After=network-online.target docker.service
Wants=network-online.target
[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=/bin/sh $PWD/update.sh
U
  cat > /etc/systemd/system/plausch-update.timer <<'U'
[Unit]
Description=Plausch stündlich aktualisieren
[Timer]
OnCalendar=hourly
Persistent=true
[Install]
WantedBy=timers.target
U
  rm -f /etc/cron.d/plausch
  systemctl daemon-reload
  systemctl enable --now plausch-update.timer
fi
. ./.env
echo "Fertig. Einladungslink: https://$DOMAIN/#einladung=$INVITE_CODE"
