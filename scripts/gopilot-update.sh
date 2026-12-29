#!/usr/bin/env bash
# Safe in-place updater for the installer-managed Go-pilot checkout.
set -euo pipefail

# Windows launchers installed before December 2026 set this to the Windows
# .claude folder. Nothing an update starts may write there.
unset CLAUDE_CONFIG_DIR

export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}/gopilot"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}/gopilot"
# Not /tmp: on current Ubuntu that is memory, which the sessions need.
CACHE_HOME="${XDG_CACHE_HOME:-$HOME/.cache}/gopilot"
CHANNEL_FILE="$CONFIG_HOME/update-channel"
STATE_FILE="$STATE_HOME/update-state.json"
CHANNEL=""
PENDING="$STATE_HOME/install-pending" # made and removed by install.sh
TRIED="$STATE_HOME/install-tried"
AUTO=0
ROLLBACK=0
REPAIR=0

log() { printf '[gopilot update] %s\n' "$*"; }
die() { log "ERROR: $*" >&2; exit "${2:-1}"; }

while (( $# > 0 )); do
  case "$1" in
    --channel)
      [[ $# -ge 2 ]] || die '--channel requires stable or nightly' 2
      CHANNEL="$2"; shift 2 ;;
    --auto) AUTO=1; shift ;;
    --rollback) ROLLBACK=1; shift ;;
    --repair) REPAIR=1; AUTO=1; shift ;;
    -h|--help)
      printf 'usage: %s [--channel stable|nightly] [--auto] [--rollback | --repair]\n' "$0"; exit 0 ;;
    *) die "unknown option: $1" 2 ;;
  esac
done

mkdir -p "$STATE_HOME" "$CONFIG_HOME"
# A second click on the icon while an update runs waits for it. (macOS has no flock.)
LOCKED=0
if command -v flock >/dev/null 2>&1; then
  exec 9>>"$STATE_HOME/update.lock"
  flock -w 1200 9 || die 'another update is still running; try again in a few minutes' 25
  LOCKED=1
fi
if [[ -z "$CHANNEL" ]]; then
  CHANNEL="$(cat "$CHANNEL_FILE" 2>/dev/null || printf stable)"
fi
[[ "$CHANNEL" == stable || "$CHANNEL" == nightly ]] || die "unsupported channel '$CHANNEL'" 2
printf '%s\n' "$CHANNEL" > "$CHANNEL_FILE"

command -v git >/dev/null 2>&1 || die 'git is required for updates'
command -v node >/dev/null 2>&1 || die 'node is required for updates'
# Whatever these start may outlive the update (git's clean-up, a server); it must
# not take the lock with it. install.sh below is started the same way.
git() { command git "$@" 9>&-; }
node() { command node "$@" 9>&-; }
git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$ROOT is not a Git checkout"

# Go-pilot opens with what is there: a command, Claude and Herdr, whatever version.
usable() {
  local program found
  [[ -x "$HOME/.local/bin/gopilot" ]] || return 1
  for program in claude herdr; do
    found="$(command -v "$program" || true)"
    [[ -n "$found" && "$found" != /mnt/* ]] || return 1
  done
}

online() {
  local site
  for site in https://registry.npmjs.org/ https://github.com/; do
    curl -sS -o /dev/null --connect-timeout 3 --max-time 5 "$site" 2>/dev/null 9>&- && return 0
  done
  return 1
}

run_install() { # words before the command, such as a time limit, are optional
  (cd "$ROOT" && "$@" bash install.sh --full 9>&-)
}

# An automatic start goes on when Go-pilot can open anyway.
not_finished() {
  if [[ "$AUTO" == 1 ]] && usable; then
    log "The last update is not finished: a download did not work. Go-pilot works, and tries again when you open it later."
    exit 0
  fi
  log 'WARNING: the installation is not finished. Check the internet connection, then open Go-pilot again.'
  exit 22
}

# Runs install.sh again when the last time ended before everything was there.
repair_if_pending() {
  [[ -f "$PENDING" ]] || return 0
  local limit=(env)
  if [[ "$AUTO" == 1 ]] && usable; then
    # The window waits for this, so not at every start and not without an end.
    if [[ -n "$(find "$TRIED" -mmin -30 2>/dev/null)" ]]; then
      log 'The last update is not finished yet. Go-pilot works; it tries again in half an hour.'
      return 0
    fi
    if ! online; then
      log 'The last update is not finished and there is no internet now. Go-pilot works, and tries again when you open it later.'
      return 0
    fi
    if command -v timeout >/dev/null 2>&1; then limit=(timeout -k 10 600); fi
  fi
  log 'finishing the last installation'
  if run_install "${limit[@]}"; then
    rm -f "$TRIED"
    log 'the installation is finished'
    return 0
  fi
  : > "$TRIED"
  not_finished
}

if [[ "$REPAIR" == 1 ]]; then
  repair_if_pending
  exit 0
fi

if ! git -C "$ROOT" diff --quiet || ! git -C "$ROOT" diff --cached --quiet; then
  repair_if_pending
  die 'tracked local changes detected; update refused to protect your work' 20
fi

validate_candidate() {
  local commit="$1" stage
  mkdir -p "$CACHE_HOME"
  if [[ "$LOCKED" == 1 ]]; then
    # Left by an update that was cut off. The lock says nobody uses them.
    rm -rf "$CACHE_HOME"/update.??????
    git -C "$ROOT" worktree prune
  fi
  stage="$(mktemp -d "$CACHE_HOME/update.XXXXXX")"
  if ! git -C "$ROOT" worktree add --quiet --detach "$stage" "$commit"; then
    rmdir "$stage" 2>/dev/null || true
    return 1
  fi
  # Joined with &&: inside `if`, set -e is off, and a failing test in the middle
  # would go unnoticed.
  if ! (cd "$stage" && node scripts/run-tests.mjs unit && node scripts/routing-consistency.mjs); then
    git -C "$ROOT" worktree remove --force "$stage" >/dev/null 2>&1 || true
    return 1
  fi
  git -C "$ROOT" worktree remove --force "$stage" >/dev/null
}

if [[ "$ROLLBACK" == 1 ]]; then
  [[ -f "$STATE_FILE" ]] || die 'no previous update state is available to roll back' 23
  previous_commit="$(STATE_FILE="$STATE_FILE" node -e '
    const s = JSON.parse(require("fs").readFileSync(process.env.STATE_FILE, "utf8"));
    if (!/^[0-9a-f]{40}$/.test(s.previousCommit || "")) process.exit(1);
    process.stdout.write(s.previousCommit);
  ')" || die 'previous update state is invalid' 23
  git -C "$ROOT" cat-file -e "$previous_commit^{commit}" 2>/dev/null || die 'previous commit is no longer available locally' 23
  log "validating rollback target ${previous_commit:0:12}"
  validate_candidate "$previous_commit" || die 'rollback target failed validation; current version retained' 24
  current_commit="$(git -C "$ROOT" rev-parse HEAD)"
  log "rolling back ${current_commit:0:12} -> ${previous_commit:0:12}"
  git -C "$ROOT" reset --hard "$previous_commit" >/dev/null
  CURRENT_COMMIT="$current_commit" TARGET_COMMIT="$previous_commit" STATE_FILE="$STATE_FILE" node -e '
    const fs = require("fs");
    fs.writeFileSync(process.env.STATE_FILE, JSON.stringify({
      previousCommit: process.env.CURRENT_COMMIT,
      installedCommit: process.env.TARGET_COMMIT,
      rolledBackAt: new Date().toISOString(),
    }, null, 2) + "\n", { mode: 0o600 });
  '
  run_install env || die 'rollback source activated, but dependency refresh needs attention' 22
  log 'rollback completed'
  exit 0
fi

service_unavailable() {
  log 'update service unavailable; continuing with installed version'
  repair_if_pending
  [[ "$AUTO" == 1 ]] && exit 0
  exit 1
}

log "checking $CHANNEL channel"
target_json="$(node "$ROOT/scripts/gopilot-update-target.mjs" "$CHANNEL")" || service_unavailable
target_ref="$(printf '%s' "$target_json" | node -e '
  let s=""; process.stdin.on("data", d => s += d).on("end", () => process.stdout.write(JSON.parse(s).ref));
')"
target_sha_api="$(printf '%s' "$target_json" | node -e '
  let s=""; process.stdin.on("data", d => s += d).on("end", () => process.stdout.write(JSON.parse(s).sha || ""));
')"

git -C "$ROOT" fetch --quiet --prune --tags origin || service_unavailable
if [[ "$CHANNEL" == nightly ]]; then
  target_commit="$(git -C "$ROOT" rev-parse 'origin/main^{commit}')"
  [[ "$target_commit" == "$target_sha_api" ]] || die 'origin/main does not match the commit whose CI result was verified'
else
  target_commit="$(git -C "$ROOT" rev-parse "$target_ref^{commit}")" || die "release tag '$target_ref' was not fetched"
fi
current_commit="$(git -C "$ROOT" rev-parse HEAD)"

if [[ "$current_commit" == "$target_commit" ]]; then
  log "already current ($CHANNEL ${current_commit:0:12})"
  repair_if_pending
  exit 0
fi
if ! git -C "$ROOT" merge-base --is-ancestor "$current_commit" "$target_commit"; then
  if git -C "$ROOT" merge-base --is-ancestor "$target_commit" "$current_commit"; then
    log "installed commit is newer than $CHANNEL target; no downgrade performed"
    repair_if_pending
    exit 0
  fi
  die 'installed checkout and update target have diverged; automatic merge refused' 21
fi

log "validating candidate ${target_commit:0:12} before activation"
if ! validate_candidate "$target_commit"; then
  repair_if_pending
  die 'update candidate failed validation; installed version retained' 24
fi

log "activating ${target_commit:0:12} (fast-forward only)"
git -C "$ROOT" merge --ff-only "$target_commit" >/dev/null

CURRENT_COMMIT="$current_commit" TARGET_COMMIT="$target_commit" UPDATE_CHANNEL="$CHANNEL" \
  TARGET_REF="$target_ref" STATE_FILE="$STATE_FILE" node -e '
    const fs = require("fs");
    fs.writeFileSync(process.env.STATE_FILE, JSON.stringify({
      previousCommit: process.env.CURRENT_COMMIT,
      installedCommit: process.env.TARGET_COMMIT,
      channel: process.env.UPDATE_CHANNEL,
      target: process.env.TARGET_REF,
      installedAt: new Date().toISOString(),
    }, null, 2) + "\n", { mode: 0o600 });
  '

# Refresh user-local shims/config from the newly activated source. The updater
# candidate already passed unit + routing gates, so a refresh failure is
# reported but never destroys the known-runnable checkout.
rm -f "$TRIED"
run_install env || not_finished
log "updated successfully: ${current_commit:0:12} -> ${target_commit:0:12}"
