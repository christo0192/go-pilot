#!/usr/bin/env bash
# as-owner.sh <command...>: runs a command as the test user, inside that user's own systemd manager and memory limit,
# with a clean environment. The harness itself runs from a copy, so that an update or rollback cannot replace it.
set -euo pipefail
uid="$(id -u owner)"
exec sudo -u owner -H env -i HOME=/home/owner USER=owner LOGNAME=owner SHELL=/bin/bash LANG=C.UTF-8 TERM=xterm-256color \
  PATH=/home/owner/.local/bin:/home/owner/.npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" \
  E2E_SEED="${GITHUB_RUN_ID:-local}" E2E_OUT=/home/owner/e2e-out \
  bash -c 'cd /home/owner && exec "$@"' _ "$@"
