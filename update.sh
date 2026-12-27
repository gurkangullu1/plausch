#!/bin/sh
# Holt neue Versionen und installiert sie. Läuft stündlich (siehe install.sh).
# Eine fehlgeschlagene Installation wird beim nächsten Mal wiederholt.
{
  set -eu
  cd "$(dirname "$0")"
  git pull -q --ff-only
  [ "$(git rev-parse HEAD)" = "$(cat .installed 2>/dev/null || true)" ] || sh install.sh
  exit
}
