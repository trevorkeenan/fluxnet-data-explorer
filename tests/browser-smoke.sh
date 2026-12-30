#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
"${CHROME_BIN:-google-chrome}" --headless --disable-gpu --no-first-run \
  --user-data-dir="$tmp/profile" --dump-dom "file://$PWD/browser-smoke.html" > "$tmp/result.html"
if ! grep -q '<output id="result" data-result="passed">' "$tmp/result.html"; then
  grep '<output id="result"' "$tmp/result.html" || true
  exit 1
fi
echo "Browser regression checks passed"
