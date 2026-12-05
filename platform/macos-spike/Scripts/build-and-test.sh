#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"
cd "$ROOT/core"
cargo build
cd "$ROOT/platform/macos-spike"
# SwiftPM does not track the external Rust static library as an input; remove the final
# executable so every build links against the cargo static library produced above.
rm -f .build/debug/macos-spike
swift build \
  -Xlinker "-L$ROOT/core/target/debug" \
  -Xlinker "-ltypora_core" \
  "$@"

if [[ "${SKIP_SELF_TEST:-0}" != "1" ]]; then
  ./.build/debug/macos-spike --self-test
fi
