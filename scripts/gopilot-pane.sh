#!/usr/bin/env bash
# Runs one Claude session in a visible window: gopilot-pane.sh <session name>
# Go-pilot decides what to run; this script only runs it and reports the end.
# Its process number is the lock that keeps a conversation from opening twice.
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
name="${1:-}"

if [[ -z "${XDG_RUNTIME_DIR:-}" && -d "/run/user/$(id -u)" ]]; then
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
fi
if [[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" && -S "${XDG_RUNTIME_DIR:-}/bus" ]]; then
  export DBUS_SESSION_BUS_ADDRESS="unix:path=${XDG_RUNTIME_DIR%/}/bus"
fi

# When this window is closed or stopped, wait for Claude and report its end.
stopped=0
trap 'stopped=1' TERM HUP

plan=()
while IFS= read -r -d '' part; do plan+=("$part"); done \
  < <(node "$ROOT/bin/gopilot.mjs" _plan "$name" "$$")

if [[ "${plan[0]:-}" != ok ]]; then
  printf '\n%s\n' "${plan[0]:-Go-pilot could not start this session. To see what is wrong, run: gopilot doctor}"
  exit 4
fi

code=0
if (( stopped )); then
  code=143
elif cd -- "${plan[1]}"; then
  "${plan[@]:2}" || code=$?
else
  code=1
fi

# Stopped from outside, however cleanly Claude took it: the session comes back.
if (( stopped && code == 0 )); then code=143; fi

# A killed Claude leaves the window in its own drawing mode: undo that. Never
# jump in the window: when Claude did not start, its reason stands just above.
if (( code > 128 )) && [[ -t 1 ]]; then
  stty sane 2>/dev/null || true
  printf '\033[?1000l\033[?1002l\033[?1003l\033[?1004l\033[?1006l\033[?2004l\033[?47l\033[?25h\033[<u\033[0m'
fi
node "$ROOT/bin/gopilot.mjs" _ended "$name" "$code" "$$" || true
exit "$code"
