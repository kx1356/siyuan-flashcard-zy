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

TMP="${PROTO_TMP:-/c/Users/i5156/AppData/Local/Temp/fqa-topbar}"
mkdir -p "$TMP"

shoot 00-overview.png 1480,2480 "$URL/index.html"

shoot prototype-560.png 1180,1060 "$URL/prototype.html?w=560&demo=info"
shoot prototype-296.png 1180,1180 "$URL/prototype.html?w=296"
shoot prototype-mobile.png 1000,1200 "$URL/prototype.html?plat=mobile"
shoot prototype-dialog.png 1180,1060 "$URL/prototype.html?w=560&demo=del"
shoot prototype-reveal.png 1180,1060 "$URL/prototype.html?w=560&demo=reveal"
shoot prototype-suspend.png 1180,1060 "$URL/prototype.html?w=560&demo=suspend"

for v in A B C D; do
  case $v in
    A) H=830 ;;
    B) H=930 ;;
    C) H=910 ;;
    D) H=1010 ;;
  esac
  shoot "closeup-$v.png" "700,$H" "$URL/closeup.html?v=$v"
done
