#!/usr/bin/env bash
# Takes the README screenshots from `convoy --demo`, so they need no cloud
# account and can be retaken whenever the TUI changes. Runs the TUI in a
# detached tmux pane, presses keys, captures each screen, turns it into HTML
# (ansi-to-html.ts) and photographs that with headless Chrome. Needs tmux and
# Chrome; trims the images if Python has Pillow.
#
#   apps/cli/scripts/screenshots.sh     # writes docs/images/*.png
set -euo pipefail

cli=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$cli/../.." && pwd)
out="$root/docs/images"
chrome=${CHROME:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || true)}
command -v tmux >/dev/null || { echo "needs tmux"; exit 1; }
[ -n "$chrome" ] || { echo "needs Chrome or Chromium (or set CHROME)"; exit 1; }

cols=132 rows=34
(cd "$cli" && npx tsx scripts/build.ts >/dev/null)
mkdir -p "$out"
work=$(mktemp -d)
session=convoy-screenshots
trap 'tmux kill-session -t $session 2>/dev/null || true; rm -rf "$work"' EXIT

tmux kill-session -t $session 2>/dev/null || true
tmux new-session -d -s $session -x $cols -y $rows \
  "env TERM=xterm-256color COLORTERM=truecolor node $cli/dist/convoy.js --demo"

keys() { tmux send-keys -t $session "$@"; }
shot() {
  tmux capture-pane -t $session -e -p > "$work/$1.ansi"
  (cd "$cli" && npx tsx scripts/ansi-to-html.ts "$work/$1.ansi") > "$work/$1.html"
  # 14px monospace is about 8.4 x 18.2 px a cell; window chrome and margins on top.
  local width=$((cols * 84 / 10 + 100)) height=$((rows * 182 / 10 + 120))
  "$chrome" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
    --default-background-color=00000000 --window-size=$width,$height \
    --screenshot="$out/$1.png" "file://$work/$1.html" >/dev/null 2>&1
  python3 - "$out/$1.png" <<'PY' 2>/dev/null || true
import sys
from PIL import Image
image = Image.open(sys.argv[1])
box = image.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
if box:
    pad = 32
    image.crop((max(box[0] - pad, 0), max(box[1] - pad, 0), min(box[2] + pad, image.width), min(box[3] + pad, image.height))).save(sys.argv[1])
PY
  echo "wrote docs/images/$1.png"
}

sleep 4
for _ in 1 2 3; do keys Down; sleep 0.5; done   # convoy-web-lead: busy, so the metrics move
sleep 6
shot tui-vms
keys Right                        # full details
sleep 4
shot tui-details
keys Escape; sleep 1
keys 2                            # snapshots
sleep 2
shot tui-snapshots
