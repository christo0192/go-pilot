#!/usr/bin/env bash
# Persistent Go-pilot lifecycle.
#
# The Herdr server is always a named, detached/headless process. The visible
# Herdr TUI is only a client, so closing Windows Terminal does not kill panes,
# Claude sessions or Pi. Herdr keeps the layout on disk; after a restart
# `gopilot restore` reopens the Claude sessions and Home shows them.
#
# The server and everything it starts live in the systemd slice gopilot.slice,
# which has a memory ceiling, so that no program can stop all of Linux.
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"

# An older launcher passes the Windows Claude folder. Nothing here may use it.
unset CLAUDE_CONFIG_DIR
if [[ -z "${XDG_RUNTIME_DIR:-}" && -d "/run/user/$(id -u)" ]]; then
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
fi
if [[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" && -S "${XDG_RUNTIME_DIR:-}/bus" ]]; then
  export DBUS_SESSION_BUS_ADDRESS="unix:path=${XDG_RUNTIME_DIR%/}/bus"
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SESSION="${GOPILOT_HERDR_SESSION:-gopilot}"
WORKSPACE_LABEL="${GOPILOT_WORKSPACE_LABEL:-Home}"
STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}/gopilot"
SERVER_LOG="$STATE_HOME/herdr-server.log"

log() { printf '[gopilot] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

require_runtime() {
  command -v node >/dev/null 2>&1 || die "node is missing; re-run Go-pilot setup"
  command -v herdr >/dev/null 2>&1 || die "herdr is missing; re-run Go-pilot setup"
}

# 0 = running, 1 = not running, 2 = Herdr did not answer.
session_running() {
  herdr session list --json 2>/dev/null | SESSION_NAME="$SESSION" node -e '
    let s = "";
    process.stdin.on("data", d => s += d).on("end", () => {
      try {
        const found = JSON.parse(s).sessions?.find(x => x.name === process.env.SESSION_NAME);
        process.exit(found?.running ? 0 : 1);
      } catch { process.exit(2); }
    });
  '
}

# The memory limits for the server, one word per array element; empty when this
# computer has no limits. Only the real session gets them: a test session must
# never stop or replace the unit of the owner's server.
server_limits() {
  limits=()
  [[ "$SESSION" == gopilot && -z "${GOPILOT_MANAGED_COMMAND:-}" ]] || return 0
  local word
  while IFS= read -r -d '' word; do limits+=("$word"); done \
    < <(node "$ROOT/bin/gopilot.mjs" _scope herdr 2>>"$SERVER_LOG" || true)
}

# Starting stops what an earlier server left behind, so be sure it is gone.
server_is_stopped() {
  local _ answer
  for _ in 1 2 3 4 5; do
    answer=0
    session_running || answer=$?
    case "$answer" in 0) return 1 ;; 1) return 0 ;; esac
    sleep 0.5
  done
  die "Herdr does not answer. Try again, or run: gopilot doctor"
}

start_server() {
  mkdir -p "$STATE_HOME"
  # Two launches at the same moment must not start two servers.
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$STATE_HOME/server.lock"
    flock -w 60 9 || die "another start of Go-pilot is stuck; close it and try again"
  fi
  if server_is_stopped; then launch_server; fi
  exec 9>&-
}

launch_server() {
  log "starting headless Herdr session '$SESSION'"
  local limits
  server_limits
  if (( ${#limits[@]} > 0 )); then
    nohup setsid "${limits[@]}" herdr --session "$SESSION" server >>"$SERVER_LOG" 2>&1 </dev/null 9>&- &
    wait_for_server "$!" && return 0
    # Working without a limit is better than not working.
    log "the memory limits did not work here; starting without them"
  fi
  if command -v setsid >/dev/null 2>&1; then
    nohup setsid herdr --session "$SESSION" server >>"$SERVER_LOG" 2>&1 </dev/null 9>&- &
  else
    nohup herdr --session "$SESSION" server >>"$SERVER_LOG" 2>&1 </dev/null 9>&- &
  fi
  wait_for_server "$!" && return 0
  tail -n 30 "$SERVER_LOG" >&2 2>/dev/null || true
  die "headless Herdr server did not become ready"
}

# Waits until the server answers. Fails at once when its process has ended.
wait_for_server() {
  local pid="$1" _
  for _ in $(seq 1 150); do
    session_running && return 0
    kill -0 "$pid" 2>/dev/null || return 1
    sleep 0.1
  done
  die "the Herdr server started but does not answer. Try again, or run: gopilot doctor"
}

workspace_named() {
  herdr --session "$SESSION" workspace list 2>/dev/null | WANTED="$1" node -e '
    let s = "";
    process.stdin.on("data", d => s += d).on("end", () => {
      try {
        const xs = JSON.parse(s).result?.workspaces ?? [];
        const w = xs.find(x => x.label === process.env.WANTED);
        if (w) process.stdout.write(w.workspace_id);
      } catch {}
    });
  '
}

root_pane() {
  local workspace_id="$1"
  herdr --session "$SESSION" pane list --workspace "$workspace_id" 2>/dev/null | node -e '
    let s = "";
    process.stdin.on("data", d => s += d).on("end", () => {
      try {
        const result = JSON.parse(s).result ?? {};
        const panes = result.panes ?? result.pane_list?.panes ?? [];
        if (panes[0]?.pane_id) process.stdout.write(panes[0].pane_id);
      } catch {}
    });
  '
}

create_workspace() {
  herdr --session "$SESSION" workspace create --cwd "$ROOT" --label "$1" --no-focus \
    | node -e '
      let s = "";
      process.stdin.on("data", d => s += d).on("end", () => {
        const pane = JSON.parse(s).result?.root_pane?.pane_id;
        if (!pane) process.exit(1);
        process.stdout.write(pane);
      });
    '
}

pane_is_idle_shell() {
  local pane_id="$1"
  herdr --session "$SESSION" pane process-info --pane "$pane_id" 2>/dev/null | node -e '
    let s = "";
    process.stdin.on("data", d => s += d).on("end", () => {
      try {
        const ps = JSON.parse(s).result?.process_info?.foreground_processes ?? [];
        const shells = new Set(["bash", "zsh", "fish", "sh", "dash"]);
        process.exit(ps.length === 0 || ps.every(p => shells.has(p.name)) ? 0 : 1);
      } catch { process.exit(1); }
    });
  '
}

# ensure_workspace <label> <command>: the workspace exists and runs the command.
# Prints the workspace id.
ensure_workspace() {
  local label="$1" command="$2" workspace_id pane_id=""
  workspace_id="$(workspace_named "$label")"
  [[ -z "$workspace_id" ]] || pane_id="$(root_pane "$workspace_id")"
  if [[ -z "$pane_id" ]]; then
    log "creating managed workspace '$label'"
    pane_id="$(create_workspace "$label")" || true
    workspace_id="${pane_id%%:*}"
  fi
  [[ -n "$pane_id" ]] || die "could not resolve the managed workspace pane"

  if pane_is_idle_shell "$pane_id"; then
    log "starting $label in $pane_id"
    herdr --session "$SESSION" pane run "$pane_id" "$command" >/dev/null
  else
    log "managed pane $pane_id is already active; leaving it untouched"
  fi
  printf '%s' "$workspace_id"
}

# In a subshell, so that the lock ends with it: two launches make one Home.
ensure_home() (
  if command -v flock >/dev/null 2>&1; then exec 8>"$STATE_HOME/home.lock"; flock -w 30 8 || true; fi
  printf -v script '%q' "$ROOT/scripts/gopilot-session.sh"
  ensure_workspace "$WORKSPACE_LABEL" "${GOPILOT_MANAGED_COMMAND:-bash $script home}"
)

# Runs inside the Home window. Home ends with 0 only when the owner leaves it; it
# comes back after a crash and after an update of Go-pilot.
home_screen() {
  trap : INT # Ctrl+C ends what Home has started, not Home
  until node "$ROOT/bin/gopilot.mjs" home; do sleep 1 || true; done
}

open_pi() {
  local label=Pi old script
  # Before Home existed, Pi ran in a workspace called Go-pilot.
  old="$(workspace_named Go-pilot)"
  if [[ -n "$old" ]] && ! pane_is_idle_shell "$(root_pane "$old")"; then label=Go-pilot; fi
  printf -v script '%q' "$ROOT/scripts/pi-resume.sh"
  herdr --session "$SESSION" workspace focus "$(ensure_workspace "$label" "bash $script")" >/dev/null
}

# Brings back the Claude sessions that were open; $1 = wait or later.
restore_sessions() {
  [[ -z "${GOPILOT_MANAGED_COMMAND:-}" ]] || return 0
  if [[ "$1" == wait ]]; then
    node "$ROOT/bin/gopilot.mjs" restore >&2 || log "not every session came back; Home shows which"
  else
    # The window opens at once; Home shows how the sessions come back.
    nohup node "$ROOT/bin/gopilot.mjs" restore >"$STATE_HOME/restore.log" 2>&1 </dev/null &
  fi
}

status() {
  require_runtime
  if ! session_running; then
    printf 'Go-pilot session: stopped\n'
    return 1
  fi
  printf 'Go-pilot session: running (headless server, session=%s)\n' "$SESSION"
  herdr --session "$SESSION" workspace list
}

main() {
  local action="${1:-attach}"
  require_runtime
  case "$action" in
    server)
      start_server
      ;;
    start)
      start_server
      ensure_home >/dev/null
      restore_sessions wait
      log "headless runtime ready"
      ;;
    attach)
      start_server
      home_id="$(ensure_home)"
      herdr --session "$SESSION" workspace focus "$home_id" >/dev/null 2>&1 || true
      restore_sessions later
      exec herdr --session "$SESSION"
      ;;
    home)
      home_screen
      ;;
    pi)
      start_server
      open_pi
      ;;
    status)
      status
      ;;
    snapshot)
      start_server
      herdr --session "$SESSION" api snapshot
      ;;
    stop)
      # Stop is explicit. Closing the TUI must never call this action.
      if session_running; then herdr session stop "$SESSION" --json; fi
      ;;
    restart)
      if session_running; then herdr session stop "$SESSION" --json >/dev/null; fi
      start_server
      ensure_home >/dev/null
      restore_sessions wait
      ;;
    *)
      die "usage: $0 {attach|start|server|pi|status|snapshot|stop|restart}"
      ;;
  esac
}

main "$@"
