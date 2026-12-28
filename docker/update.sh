#!/bin/sh
# Installs or updates SuperStationAutomation² (Docker): latest GitHub release, or the tag given as argument
# (e.g. ./update.sh v1.2.0, or ./update.sh master for the development state). Writes SSA_VERSION (and TZ on the
# first run) into .env next to compose.yml, builds the image from the Git tag and restarts the container.
# The data volume (ssa-data) is kept.
set -eu
cd "$(dirname "$0")"
REPO=dm5xx/superstationautomation2

fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL "$1"; else wget -qO- "$1"; fi
}

tag=${1:-}
if [ -z "$tag" ]; then
  tag=$(fetch "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1) || true
  if [ -z "$tag" ]; then
    echo "No release found on GitHub ($REPO). Use ./update.sh master for the development state." >&2
    exit 1
  fi
fi

touch .env
current=$(sed -n 's/^SSA_VERSION=//p' .env | tail -n 1)
if ! grep -q '^TZ=' .env; then
  tz=$( (cat /etc/timezone 2>/dev/null || readlink /etc/localtime 2>/dev/null | sed 's|.*/zoneinfo/||') | head -n 1)
  echo "TZ=${tz:-UTC}" >> .env
  echo "Time zone of the log and the daily counters: ${tz:-UTC} (change TZ in .env if wrong)"
fi
grep -v '^SSA_VERSION=' .env > .env.tmp || true
echo "SSA_VERSION=$tag" >> .env.tmp
mv .env.tmp .env

if [ "$tag" = "$current" ] && [ "$tag" != master ]; then
  echo "SSA² $tag is installed already; making sure it runs."
  docker compose up -d
  exit 0
fi
echo "Building SSA² $tag (was: ${current:-none}) ..."
docker compose build --pull
docker compose up -d
docker image prune -f --filter label=org.dm5xx.app=superstationautomation2 >/dev/null # only our old images
echo "SSA² $tag runs: http://<this host>:${SSA_PORT:-3000}"
