#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
cd "$PROJECT_ROOT"

for tool in python3 curl tar xz sha256sum; do
  command -v "$tool" >/dev/null || { echo "Brak narzedzia: $tool" >&2; exit 1; }
done
python3 -c 'import sys; assert sys.version_info >= (3, 10), "Wymagany Python 3.10 lub nowszy"'
mkdir -p .tools
WORK="$(mktemp -d "$PROJECT_ROOT/.tools/setup.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || ! command -v npm >/dev/null; then
  case "$(uname -m)" in
    x86_64) ARCH=x64 ;;
    aarch64|arm64) ARCH=arm64 ;;
    *) echo "Nieobslugiwana architektura Node.js: $(uname -m)" >&2; exit 1 ;;
  esac
  NODE_VERSION="$(tr -d '\r\n' < .node-version)"
  FILE="node-v${NODE_VERSION}-linux-${ARCH}.tar.xz"
  BASE="https://nodejs.org/dist/v${NODE_VERSION}"
  echo "Pobieranie Node.js $NODE_VERSION do .tools/node..."
  curl -fsSL --retry 2 "$BASE/SHASUMS256.txt" -o "$WORK/SHASUMS256.txt"
  curl -fsSL --retry 2 "$BASE/$FILE" -o "$WORK/$FILE"
  awk -v file="$FILE" '$2 == file { print }' "$WORK/SHASUMS256.txt" > "$WORK/checksum"
  test -s "$WORK/checksum"
  (cd "$WORK" && sha256sum -c checksum)
  tar -xJf "$WORK/$FILE" -C "$WORK"
  # This directory contains only the locally installed runtime.
  if [ -e .tools/node ]; then mv .tools/node "$WORK/previous-node"; fi
  mv "$WORK/node-v${NODE_VERSION}-linux-${ARCH}" .tools/node
fi

echo "Przygotowanie srodowiska Python..."
python3 -m venv --without-pip .venv
if ! .venv/bin/python -m pip --version >/dev/null 2>&1; then
  if ! .venv/bin/python -m ensurepip --upgrade >/dev/null 2>&1; then
    # Mint can ship Python without ensurepip. Bootstrap pip only in this venv.
    curl -fsSL --retry 2 https://bootstrap.pypa.io/get-pip.py -o "$WORK/get-pip.py"
    .venv/bin/python "$WORK/get-pip.py"
  fi
fi
.venv/bin/python -m pip install -r requirements-dev.txt
echo "Odtwarzanie zaleznosci frontendu dla Linuksa..."
npm --prefix frontend ci
npm --prefix frontend run build
echo "Gotowe. Uruchom: ./scripts/start.sh"
echo "Testy: ./scripts/check.sh"
