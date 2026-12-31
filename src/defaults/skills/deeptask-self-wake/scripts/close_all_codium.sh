#!/usr/bin/env bash
# One-shot foreground: close every real VSCodium window, focused window last.
# Do not pass --workspace: title matching on folder names (deeptask vs RSI)
# closes the focused window first and dies with other windows left.
set -euo pipefail
WAKE="$(cd "$(dirname "$0")" && pwd)/self_wake.py"
exec python3 "$WAKE" close
