#!/usr/bin/env bash
# What "Go-pilot Doctor" in the Windows Start menu runs. A file of its own,
# because a command with quotes and semicolons does not survive the way through
# Windows Terminal. It keeps the window open so the result can be read.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
bash install.sh --doctor
read -r -p "Press Enter to close this window..." _
exit 0
