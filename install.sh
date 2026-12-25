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
. ./.env
echo "Fertig. Einladungslink: https://$DOMAIN/#einladung=$INVITE_CODE"
