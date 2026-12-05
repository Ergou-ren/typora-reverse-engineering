#!/bin/bash
set -euo pipefail
ROOT="/Users/devin/repos/typora-reverse-engineering"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
cd "$ROOT"
cargo run --quiet --manifest-path core/Cargo.toml --bin inline_segmented_ownership_report > "$TMP"
diff -u "$ROOT/evidence/inline-segmented-ownership-report.md" "$TMP"
