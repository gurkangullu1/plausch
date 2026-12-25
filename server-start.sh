#!/bin/bash
# Beim Anlegen eines Ubuntu-24.04-Servers in das Feld "Cloud-Config" einfügen.
# Vorher die drei Zeilen anpassen.
REPO=https://github.com/gurkangullu1/plausch.git
DOMAIN=deine-adresse.duckdns.org
INVITE_CODE=dein-einladungscode
set -eu
export DEBIAN_FRONTEND=noninteractive HOME=/root
apt-get update
apt-get install -y git docker.io docker-compose-v2 docker-buildx
[ -d /opt/plausch ] || git clone "$REPO" /opt/plausch
(umask 077; printf 'DOMAIN=%s\nINVITE_CODE=%s\n' "$DOMAIN" "$INVITE_CODE" > /opt/plausch/.env)
sh /opt/plausch/install.sh
# Jede Nacht neue Versionen holen, nur wenn es welche gibt
cat > /etc/cron.d/plausch <<'C'
PATH=/usr/sbin:/usr/bin:/sbin:/bin
23 4 * * * root cd /opt/plausch && git fetch -q && [ "$(git rev-parse HEAD)" != "$(git rev-parse @{u})" ] && git pull -q --ff-only && sh install.sh >/var/log/plausch-update.log 2>&1
C
