#!/bin/bash
# Wait until GitHub Pages has built the pushed commit, then check the live release and a few files.
#   scripts/wait_pages.sh <owner/repo> [timeout-seconds]
# Written for macOS bash 3.2 (no nested $(...) inside case patterns, which bash 3.2 rejects).
set -u
REPO="${1:?usage: wait_pages.sh <owner/repo> [timeout]}"
LIMIT="${2:-360}"
SHA=$(git rev-parse HEAD)
OWNER=$(echo "$REPO" | cut -d/ -f1 | tr '[:upper:]' '[:lower:]')
NAME=$(echo "$REPO" | cut -d/ -f2)
SITE="https://$OWNER.github.io/$NAME"
waited=0
while [ "$waited" -lt "$LIMIT" ]; do
  line=$(gh api "repos/$REPO/pages/builds/latest" --jq '.status + " " + .commit' 2>/dev/null)
  if [ "$line" = "built $SHA" ]; then echo "pages: built ${SHA:0:7} after ${waited}s"; break; fi
  if [ "${line%% *}" = "errored" ]; then echo "pages: build errored: $line"; exit 1; fi
  sleep 10; waited=$((waited + 10))
done
[ "$waited" -ge "$LIMIT" ] && { echo "pages: not built after ${LIMIT}s (last: $line)"; exit 1; }
LOCAL=$(python3 -c 'import json;print(json.load(open("docs/version.json"))["rel"])')
LIVE=$(curl -s "$SITE/version.json?x=$RANDOM" | python3 -c 'import json,sys;print(json.load(sys.stdin)["rel"])' 2>/dev/null)
echo "release: local $LOCAL, live $LIVE"
for f in index.html "js/main.js?v=$LOCAL" "data/decisions.json?v=$LOCAL" media/og.jpg; do
  code=$(curl -s -o /dev/null -w '%{http_code} %{size_download}' "$SITE/$f")
  echo "  $code  $f"
done
[ "$LOCAL" = "$LIVE" ] || { echo "live release differs (Pages CDN can lag ~1-10 min); rerun"; exit 1; }
