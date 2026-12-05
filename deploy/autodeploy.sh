#!/usr/bin/env bash
#
# autodeploy.sh — puts new code from GitHub live by itself.
#
#   bash deploy/autodeploy.sh --install   one time: deploy now, then check
#                                         GitHub every minute from cron
#   bash deploy/autodeploy.sh             what cron runs: deploy only if
#                                         origin/master has moved
#   bash deploy/autodeploy.sh --remove    stop checking
#
# Runs ./deploy.sh, so every deploy still builds in the spare slot and only
# switches over when the build succeeds. One deploy at a time (flock).
# Log: ~/ispman-autodeploy.log

set -uo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG="$HOME/ispman-autodeploy.log"
LOCK="/tmp/ispman-autodeploy.lock"
MARK="# ispman-autodeploy"

if [ "${1:-}" = "--install" ]; then
  # Cron has a bare PATH; keep the one that finds node, npm and pm2 now.
  line="* * * * * PATH=$PATH bash $APP_DIR/deploy/autodeploy.sh >> $LOG 2>&1 $MARK"
  ( crontab -l 2>/dev/null | grep -v "$MARK"; echo "$line" ) | crontab -
  echo "Auto-deploy on: GitHub is checked every minute. Log: $LOG"
  cd "$APP_DIR" && exec flock -n "$LOCK" ./deploy.sh
fi

if [ "${1:-}" = "--remove" ]; then
  crontab -l 2>/dev/null | grep -v "$MARK" | crontab -
  echo "Auto-deploy off."
  exit 0
fi

cd "$APP_DIR" || exit 1
exec 9>"$LOCK"
flock -n 9 || exit 0   # a deploy is already running

git fetch -q origin master || exit 0
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/master)" ] && exit 0

echo "=== $(date '+%F %T') deploying $(git rev-parse --short origin/master)"
./deploy.sh
