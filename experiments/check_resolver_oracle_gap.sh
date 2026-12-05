#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo run --manifest-path core/Cargo.toml --bin inline_resolver_gap_report >/dev/null 2>&1
grep -q 'strong-partial-close.*resolver correct' evidence/resolver-oracle-gap-matrix.md
grep -q 'intraword-underscore.*resolver correct' evidence/resolver-oracle-gap-matrix.md
grep -q 'rule-of-three-a.*resolver correct' evidence/resolver-oracle-gap-matrix.md
grep -q '^| crossing |' evidence/resolver-oracle-gap-matrix.md
grep -q 'correct tree' evidence/resolver-oracle-gap-matrix.md
grep -q 'astral-symbol.*resolver correct' evidence/resolver-oracle-gap-matrix.md
grep -q 'unicode-underscore.*resolver correct' evidence/resolver-oracle-gap-matrix.md
grep -q 'crossing-reverse.*correct tree' evidence/resolver-oracle-gap-matrix.md
grep -q 'crossing-trailing.*correct tree' evidence/resolver-oracle-gap-matrix.md
grep -q 'crossing-cjk.*correct tree' evidence/resolver-oracle-gap-matrix.md
grep -q 'no non-tree crossing representation is required' evidence/resolver-oracle-gap-matrix.md
