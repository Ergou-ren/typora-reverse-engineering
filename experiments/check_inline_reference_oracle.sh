#!/bin/bash
set -euo pipefail
ROOT="/Users/devin/repos/typora-reverse-engineering"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
node "$ROOT/experiments/probe_inline_reference.mjs" > "$TMP"
diff -u "$ROOT/spec/inline-reference-oracle.txt" "$TMP"
