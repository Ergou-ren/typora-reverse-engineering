#!/bin/bash
set -euo pipefail
ROOT="/Users/devin/repos/typora-reverse-engineering"
APP="$ROOT/platform/macos-spike/.build/debug/macos-spike"
OUTDIR="$ROOT/evidence/real-ime-streams"
mkdir -p "$OUTDIR"

run_case() {
  local name="$1"
  local script="$2"
  local log="$OUTDIR/${name}.log"
  pkill -f 'macos-spike.*custom-real-ime-probe' 2>/dev/null || true
  rm -f "$log"
  "$APP" --use-pinyin --custom-real-ime-probe "$log" >/dev/null 2>&1 &
  local pid=$!
  for _ in $(seq 1 30); do
    grep -q 'custom-real-ime-listener=ready' "$log" 2>/dev/null && break
    sleep 0.1
  done
  osascript <<OSA >/dev/null 2>&1 || true
tell application "System Events"
$script
end tell
OSA
  sleep 0.8
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
}

run_case "pinyin-ni-space-commit" 'keystroke "ni"
delay 0.8
key code 49
delay 0.5'
run_case "pinyin-nihao-delete-then-commit" 'keystroke "nihao"
delay 1.2
key code 51
delay 0.8
key code 49
delay 0.5'
run_case "pinyin-ni-escape-cancel" 'keystroke "ni"
delay 0.8
key code 53
delay 0.5'
run_case "pinyin-nihao-digit-candidate" 'keystroke "nihao"
delay 0.8
key code 19
delay 0.5'
run_case "pinyin-zhongwen-space-commit" 'keystroke "zhongwen"
delay 0.9
key code 49
delay 0.5'
pkill -f 'macos-spike.*custom-real-ime-probe' 2>/dev/null || true
printf 'real IME stream matrix written to %s\n' "$OUTDIR"
