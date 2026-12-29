#!/usr/bin/env bash
# Launch a DeepSeek or Kimi ORCHESTRATOR in Pi that delegates subtasks to
# workhorse panes via herdr (scripts/pi-delegate.sh). To let Claude orchestrate,
# open a normal Go-pilot session instead.
#
# Requires: the Ikey provider registered (scripts/pi-ikey.sh installs it) for the
# workers, and herdr for the worker panes.
#
# BILLING: a Claude model inside Pi is billed as "extra usage", beyond the plan.
# This launcher therefore refuses Claude models.
#
# Usage:
#   ./scripts/pi-orchestrate.sh                     # DeepSeek (default)
#   GOPILOT_ORCH_MODEL=ikey/test/kimi-k2.5 ./scripts/pi-orchestrate.sh
#   ./scripts/pi-orchestrate.sh "Build X: <multi-step task>"   # seed a task
set -euo pipefail

MODEL="${GOPILOT_ORCH_MODEL:-ikey/test/deepseek-v4-pro}"
case "$(printf '%s' "$MODEL" | tr '[:upper:]' '[:lower:]')" in
  *claude*|*anthropic*|*opus*|*sonnet*|*haiku*|*fable*)
    echo "Claude inside Pi costs extra. Open a normal Claude session with 'gopilot' instead." >&2
    exit 1 ;;
esac

export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"                        # loads .pi/skills + extensions

command -v pi >/dev/null 2>&1 || { echo "pi not found. npm i -g --ignore-scripts @earendil-works/pi-coding-agent" >&2; exit 1; }
if ! command -v herdr >/dev/null 2>&1; then
  echo "WARNING: herdr not found — delegation (scripts/pi-delegate.sh) needs it." >&2
fi

# Ensure the workhorse provider is registered for the workers.
[ -f "$HOME/.pi/agent/models.json" ] || { mkdir -p "$HOME/.pi/agent"; cp "$REPO/deploy/pi-models.ikey.json" "$HOME/.pi/agent/models.json"; echo "Installed Ikey provider config." >&2; }

# Ensure the headless herdr server is up so worker panes can spawn.
if command -v herdr >/dev/null 2>&1; then
  herdr status server >/dev/null 2>&1 || { herdr server >/dev/null 2>&1 & sleep 1; echo "Started herdr server." >&2; }
fi

echo "Orchestrator: Pi + '$MODEL'  →  delegates to Kimi/DeepSeek via scripts/pi-delegate.sh" >&2
echo "In the session: give a multi-step task and ask for the gopilot-auto skill." >&2

exec pi -a --model "$MODEL" "$@"
