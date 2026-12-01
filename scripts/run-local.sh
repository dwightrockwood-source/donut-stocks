#!/bin/sh
# Run Donut Stocks on your own computer: collects fresh prices every hour and serves the site.
# Stop it with Ctrl+C.
cd "$(dirname "$0")/.." || exit 1
node collector/collect.mjs || echo "collector failed, showing last saved data"
( while sleep 3600; do node collector/collect.mjs; done ) &
LOOP=$!
trap 'kill $LOOP 2>/dev/null' EXIT INT TERM
echo "Open http://localhost:8080"
python3 -m http.server 8080
