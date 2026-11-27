#!/usr/bin/env bash
# Build a Chrome Web Store / load-unpacked ready zip.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")"
OUT="dist/fnos-download-extension-v${VERSION}.zip"

mkdir -p dist
rm -f "$OUT"
zip -r "$OUT" \
  manifest.json \
  icons \
  src \
  README.md \
  LICENSE \
  docs \
  -x "*.DS_Store" "*__MACOSX*" >/dev/null

echo "Built $OUT"
unzip -l "$OUT" | tail -n 3
