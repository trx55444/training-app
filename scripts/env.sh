#!/usr/bin/env bash
# Source this file; keep all downloaded tools and caches inside the project.
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$PROJECT_ROOT/.tools/node/bin:$PROJECT_ROOT/.venv/bin:$PATH"
export PIP_CACHE_DIR="$PROJECT_ROOT/.tools/pip-cache"
export npm_config_cache="$PROJECT_ROOT/.tools/npm-cache"
export PYTHONDONTWRITEBYTECODE=1
