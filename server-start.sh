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
