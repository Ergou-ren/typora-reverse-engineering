#!/bin/bash
set -euo pipefail
ROOT="/Users/devin/repos/typora-reverse-engineering"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
cd "$ROOT"
platform/macos-spike/Scripts/build-and-test.sh >/dev/null
platform/macos-spike/.build/debug/macos-spike --custom-ui-probe "$TMP" >/dev/null 2>&1 &
pid=$!
for _ in $(seq 1 60); do
  if grep -q '^ui-probe=DONE' "$TMP" 2>/dev/null; then
    break
  fi
  sleep 1
done
kill "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
grep -q '^ui-probe=DONE' "$TMP"
! grep -q 'ASSERT-FAIL' "$TMP"
grep -q 'segmented-structural-status partial=-6' "$TMP"
grep -q 'segmented-structural-status trailing-sibling=-6' "$TMP"
grep -q 'segmented-structural-status mixed-quote-list=0' "$TMP"
grep -q 'ASSERT-PASS segmented-delete-fallback-collapsed-caret-quote' "$TMP"
grep -q 'ASSERT-PASS segmented-undo-selection-restored-quote' "$TMP"
grep -q 'ASSERT-PASS segmented-delete-residual-trailing-quote' "$TMP"
grep -q 'ASSERT-PASS segmented-delete-residual-trailing-root' "$TMP"
grep -q 'ASSERT-PASS segmented-redo-byteexact-trailing-unicode' "$TMP"
grep -q 'ASSERT-PASS replacement-redo-byteexact-quote' "$TMP"
grep -q 'ASSERT-PASS replacement-undo-selection-restored-quote' "$TMP"
grep -q 'ASSERT-PASS replacement-partial-undo-selection' "$TMP"
grep -q 'ASSERT-PASS replacement-paste-redo-byteexact' "$TMP"
grep -q 'ASSERT-PASS replacement-crossline-partial-failclosed' "$TMP"
grep -q 'ASSERT-PASS restore-undo-exact-selection-delete-quote-backward' "$TMP"
grep -q 'ASSERT-PASS restore-redo-collapsed-legal-caret-replace-quote-forward' "$TMP"
grep -q 'ASSERT-PASS restore-undo-exact-selection-paste-quote-backward' "$TMP"
grep -q 'ASSERT-PASS restore-undo-exact-selection-delete-unicode-forward' "$TMP"
grep -q 'ASSERT-PASS restore-undo-exact-selection-replace-quote-expanded' "$TMP"
grep -q 'ASSERT-PASS restore-redo-collapsed-legal-caret-paste-quote-expanded' "$TMP"
grep -q 'ASSERT-PASS taxonomy-invalid-visual-range' "$TMP"
grep -q 'ASSERT-PASS taxonomy-nonexact-structural-intersection' "$TMP"
grep -q 'ASSERT-PASS taxonomy-nonspanning-planner' "$TMP"
grep -q 'ASSERT-PASS taxonomy-no-construct-unsupported' "$TMP"
grep -q 'ASSERT-PASS snapshot-before-consistent-delete' "$TMP"
grep -q 'ASSERT-PASS snapshot-stale-delete' "$TMP"
grep -q 'ASSERT-PASS snapshot-stale-replace' "$TMP"
grep -q 'ASSERT-PASS snapshot-stale-paste' "$TMP"
grep -q 'ASSERT-PASS snapshot-stale-undo' "$TMP"
grep -q 'ASSERT-PASS snapshot-stale-redo' "$TMP"
grep -q 'ASSERT-PASS parity-idle-shadow-plain-unicode' "$TMP"
grep -q 'ASSERT-PASS parity-idle-shadow-quote-strong' "$TMP"
grep -q 'ASSERT-PASS parity-expanded-textual-equality-false-positive' "$TMP"
grep -q 'ASSERT-PASS parity-expanded-selection-geometry' "$TMP"
grep -q 'parity-classification idle-mismatch=real-blocker' "$TMP"
grep -q 'ASSERT-PASS provenance-label-programmatic' "$TMP"
grep -q 'ASSERT-PASS provenance-label-accessibility' "$TMP"
grep -q 'ASSERT-PASS provenance-label-keyboard' "$TMP"
grep -q 'ASSERT-PASS provenance-label-mouse' "$TMP"
grep -q 'ASSERT-PASS provenance-label-paste-flavor' "$TMP"
grep -q 'ASSERT-PASS provenance-intent-branch-programmatic' "$TMP"
grep -q 'ASSERT-PASS provenance-intent-branch-mouse' "$TMP"
