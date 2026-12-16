#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
cd "$PROJECT_ROOT"
if [ ! -x .venv/bin/uvicorn ] || ! command -v npm >/dev/null; then
  echo "Najpierw uruchom ./scripts/setup.sh" >&2
  exit 1
fi
# The local instance always uses its own database, separate from server copies.
export TRAINING_DATA_DIR="${TRAINING_DATA_DIR:-$PROJECT_ROOT/data/local}"
export TRAINING_DB_PATH="${TRAINING_DB_PATH:-$TRAINING_DATA_DIR/app.db}"
npm --prefix frontend run build
echo "Aplikacja lokalna: http://127.0.0.1:${PORT:-8000} (Ctrl+C konczy prace)"
exec .venv/bin/uvicorn training_app.main:app --host 127.0.0.1 --port "${PORT:-8000}" --reload
