#!/usr/bin/env bash
# Root phase of the one-click Windows/WSL setup. Invoked from setup.cmd as
# `wsl -u root bash <this> <phase> [user]` — `wsl -u root` needs NO password,
# which is what makes the whole flow unattended. Everything that requires root
# lives here so the USER phase never touches sudo (fresh Ubuntu WSL prompts for
# a password on sudo, which killed the previous manual install).
#
# Phases:
#   provision <username>  apt basics + Node 22 + Docker engine + docker group +
#                         systemd-on-boot (wsl.conf). Idempotent.
#   post-restart          start/enable the Docker daemon (after `wsl --shutdown`
#                         has rebooted the distro with systemd active).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

log() { printf '\n\033[1;36m==> [root] %s\033[0m\n' "$*"; }

PHASE="${1:?usage: oneclick-root.sh <provision|post-restart> [user]}"

case "$PHASE" in
  provision)
    TARGET_USER="${2:?provision needs the WSL username}"
    id "$TARGET_USER" >/dev/null 2>&1 || { echo "unknown user: $TARGET_USER" >&2; exit 2; }

    log "apt basics (git, curl, ca-certificates)"
    apt-get update -y
    apt-get install -y ca-certificates curl git

    log "Node.js >= 22"
    node_major() { node -e 'process.stdout.write(process.versions.node.split(".")[0])' 2>/dev/null || echo 0; }
    if ! command -v node >/dev/null 2>&1 || [ "$(node_major)" -lt 22 ]; then
      curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
      apt-get install -y nodejs
    fi
    echo "node $(node -v 2>/dev/null || echo missing)"

    log "Docker engine + compose plugin (only for the optional Mem0 memory)"
    if apt-get install -y docker.io docker-compose-v2; then
      log "docker group for $TARGET_USER (takes effect after WSL restart)"
      usermod -aG docker "$TARGET_USER"
    else
      echo "Docker could not be installed. Setup goes on: sessions do not need it."
    fi

    log "systemd on boot (/etc/wsl.conf) so dockerd starts automatically"
    if ! grep -qs 'systemd=true' /etc/wsl.conf; then
      printf '\n[boot]\nsystemd=true\n' >> /etc/wsl.conf
      echo "systemd enabled — the caller must run 'wsl --shutdown' for it to apply"
    else
      echo "systemd already enabled"
    fi
    ;;

  post-restart)
    command -v docker >/dev/null 2>&1 || exit 0
    log "starting Docker daemon"
    if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files >/dev/null 2>&1; then
      systemctl enable --now docker || true
    else
      # systemd still not active (old WSL) — the classic service wrapper works.
      service docker start || true
    fi
    # Wait for the socket so the user phase's `docker compose up` never races it.
    for _ in $(seq 1 30); do
      docker info >/dev/null 2>&1 && { echo "docker daemon is up"; exit 0; }
      sleep 1
    done
    echo "Docker did not start within 30 seconds. Setup goes on: only the optional Mem0 memory needs it."
    ;;

  *)
    echo "unknown phase: $PHASE" >&2
    exit 2
    ;;
esac
