#!/bin/bash
set -euo pipefail
ROOT="/Users/devin/repos/typora-reverse-engineering"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
cd "$ROOT"
cargo run --quiet --manifest-path core/Cargo.toml --bin inline_abi_v3_report > "$TMP"
diff -u "$ROOT/evidence/inline-abi-v3-report.md" "$TMP"
