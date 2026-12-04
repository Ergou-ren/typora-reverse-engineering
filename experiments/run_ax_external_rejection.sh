#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/platform/macos-spike/.build/debug/macos-spike"
HELPER_SRC="$ROOT/experiments/ax_external_rejection.swift"
TMPDIR_PROBE="${TMPDIR:-/tmp}/typora-ax-rejection-$$"
mkdir -p "$TMPDIR_PROBE"
SURFACE_LOG="$TMPDIR_PROBE/surface.log"
EXTERNAL_LOG="$TMPDIR_PROBE/external.log"
HELPER="$TMPDIR_PROBE/ax-helper"
APP_PID=""
cleanup() {
  if [ -n "$APP_PID" ]; then kill "$APP_PID" 2>/dev/null || true; fi
  rm -rf "$TMPDIR_PROBE"
}
trap cleanup EXIT

swiftc "$HELPER_SRC" -o "$HELPER"
rm -f "$SURFACE_LOG"
"$APP" --custom-real-ime-probe "$SURFACE_LOG" >/dev/null 2>&1 &
APP_PID=$!
sleep 1
"$HELPER" "$APP_PID" >"$EXTERNAL_LOG" 2>&1
sleep 1
kill "$APP_PID" 2>/dev/null || true
wait "$APP_PID" 2>/dev/null || true
APP_PID=""

python3 - "$SURFACE_LOG" "$EXTERNAL_LOG" "$ROOT/evidence/custom-surface-ax-external-rejection.log" <<'PY'
import sys
surface_path, external_path, output_path = sys.argv[1:]
surface = open(surface_path).read()
external = open(external_path).read()
failures = []
def check(condition, label):
    if not condition:
        failures.append(label)
check('external-crosshidden-seltext= bo' in external, 'external cross-hidden selection visible')
check('external-crosshidden-settext-error=0' in external, 'external set text API status recorded')
check('external-crosshidden-value-length=67' in external, 'external value length unchanged')
check('external-crosshidden-value-has-bold=true' in external, 'external visible bold unchanged')
check('external-invalid-final-value-length=67' in external, 'invalid range value unchanged')
check('location:30 length:3' in external, 'invalid range leaves prior selection unchanged')
check('custom-edit-rejected:Rust core FFI failure -5' in surface, 'cross-hidden edit rejected fail-closed')
check('transactions=0' in surface, 'undo transaction count unchanged')
check('canonical="# Title\\n\\nParagraph text.\\nhello **bold**\\n- item\\n[link](dest) and `code`\\n中文 😄 text"' in surface, 'canonical bytes unchanged')
check('custom-accessibility-notification valueChanged' not in surface, 'no misleading valueChanged notification')
combined = '# External AX actions\n' + external + '\n# Direct surface observation\n' + surface
if failures:
    combined += '\nASSERT-FAIL ' + ';'.join(failures) + '\n'
    open(output_path, 'w').write(combined)
    print('ASSERT-FAIL ' + ';'.join(failures))
    sys.exit(1)
combined += '\nASSERT-PASS external-cross-hidden-rejection-canonical-unchanged\nASSERT-PASS external-invalid-range-no-mutation\nASSERT-PASS no-misleading-valueChanged-or-undo-transaction\n'
open(output_path, 'w').write(combined)
print('ASSERT-PASS ax-external-rejection-matrix')
PY
