#!/bin/sh
# 渲染效果图 PNG（Edge / Chrome headless）。用法：sh render.sh
set -u
EDGE="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
[ -x "$EDGE" ] || EDGE="/c/Program Files/Google/Chrome/Application/chrome.exe"
HERE="$(cd "$(dirname "$0")" && pwd)"
URL="file:///$(echo "$HERE" | sed 's|^/\([a-zA-Z]\)/|\1:/|')"

shoot() { # $1 out  $2 size  $3 url
  "$EDGE" --headless=new --disable-gpu --no-sandbox --hide-scrollbars \
    --force-device-scale-factor=1.5 --window-size="$2" --virtual-time-budget=5000 \
    --user-data-dir="$TMP/run-$(basename "$1" .png)" \
    --screenshot="$HERE/$1" "$3" 2>/dev/null
  echo "$1  $(wc -c < "$HERE/$1") bytes"
}

TMP="${PROTO_TMP:-/c/Users/i5156/AppData/Local/Temp/fqa-footer}"
mkdir -p "$TMP"

shoot 00-overview.png 1180,2500 "$URL/closeup.html"
shoot closeup-now.png 1180,500 "$URL/closeup.html?v=now"
shoot closeup-A.png 1180,500 "$URL/closeup.html?v=A"
shoot closeup-B.png 1180,500 "$URL/closeup.html?v=B"
shoot closeup-C.png 1180,500 "$URL/closeup.html?v=C"
shoot closeup-pre.png 1180,560 "$URL/closeup.html?v=pre"
shoot prototype.png 1140,760 "$URL/prototype.html"
shoot prototype-post.png 1140,760 "$URL/prototype.html?state=post"
shoot prototype-mobile.png 1000,760 "$URL/prototype.html?plat=mobile"
shoot prototype-mobile-post.png 1000,760 "$URL/prototype.html?plat=mobile&state=post"
shoot verify-pc.png 1240,1560 "$URL/verify-applied.html"
shoot verify-mobile.png 440,1560 "$URL/verify-applied.html?plat=mobile"
