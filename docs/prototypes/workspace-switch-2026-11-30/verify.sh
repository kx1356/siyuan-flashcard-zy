#!/bin/sh
# 重新导出三套方案的 DOM，再跑结构断言。
# 只做「调浏览器 + 调 python」两件事，中间不串 &&，避免 headless 偶发 SIGTERM 时白跑。
set -u
EDGE="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
[ -x "$EDGE" ] || EDGE="/c/Program Files/Google/Chrome/Application/chrome.exe"
HERE="$(cd "$(dirname "$0")" && pwd)"
URL="file://$(echo "$HERE" | sed 's|^/\([a-zA-Z]\)/|\1:/|')/index.html"
TMP="${PROTO_TMP:-/c/Users/i5156/AppData/Local/Temp/wsproto}"
PY="${PY:-C:/Users/i5156/.workbuddy/binaries/python/versions/3.13.12/python.exe}"
mkdir -p "$TMP"

for k in a b c; do
  "$EDGE" --headless=new --disable-gpu --no-sandbox \
    --user-data-dir="$TMP/run-$k" --virtual-time-budget=4000 \
    --window-size=1500,1700 --dump-dom "$URL#$k" > "$TMP/dom-$k.html" 2>/dev/null
  echo "dom-$k.html $(wc -c < "$TMP/dom-$k.html") bytes"
done

"$PY" "$HERE/verify.py"
