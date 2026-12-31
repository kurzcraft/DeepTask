#!/usr/bin/env bash
set -euo pipefail
WAKE="$(cd "$(dirname "$0")" && pwd)/self_wake.py"
TASK_ID="${DEEPTASK_TASK_ID:-01a2cbb2-2ad9-766b-918d-f851ef44d54e}"
WS="${DEEPTASK_WORKSPACE:-/media/kurz/aleber/vscode/deeptask}"
python3 "$WAKE" stop --task-id "$TASK_ID" || true
exec python3 "$WAKE" start \
  --task-id "$TASK_ID" \
  --workspace "$WS" \
  --workspace-hint deeptask \
  --title-substr deeptask \
  --on all-windows-closed \
  --in 0 \
  --every 0 \
  --message "你已被自动程序激活"
