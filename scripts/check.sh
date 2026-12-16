#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
cd "$PROJECT_ROOT"
if [ ! -x .venv/bin/pytest ] || ! command -v npm >/dev/null; then
  echo "Najpierw uruchom ./scripts/setup.sh" >&2
  exit 1
fi
.venv/bin/python -m pytest -q
npm --prefix frontend run typecheck
npm --prefix frontend test
