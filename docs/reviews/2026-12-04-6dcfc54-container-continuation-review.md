# Review: structural container continuation correction phase 24 (`6dcfc54`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`6dcfc54`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/6dcfc54aa99932a27f3a6971ecd95146021b7fcd) — explicit narrow container continuation state

## Scope

Review phase 24 as a structural correctness slice for unordered-list and quote continuation: replacement of scattered `previous_*` heuristics with `ContainerScanState`, blank-line continuation behavior, lazy quote continuation, minimal mixed-container prefixes, and reference-oracle comparison.

## Validation performed

- Reviewer-run `cargo test`: pass — 9/9 FFI tests and 46/46 spec/projection tests.
- Reviewer-run `cargo fmt --check`: pass.
- Reviewer-run `cargo clippy --all-targets -- -D warnings`: pass.
- Reviewer-run `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom surface automated probe; it completed with `ui-probe=DONE`.
- Reviewer inspected the state machine, fixtures, tests, and `spec/container-reference-oracle.txt` / `experiments/probe_container_reference.mjs`.

## Positive observations

- The scattered `previous_list_depth`, `previous_quote_depth`, and `list_indent_stack` heuristics have been replaced by a named `ContainerScanState`. This is a significant maintainability and correctness improvement.
- Leaf classification is more honest: continuation lines are paragraph leaves inside a container chain rather than fake list items or fake quote-marker lines.
- Blank-line lookahead is explicit rather than accidental. Loose list continuation and termination now have executable coverage.
- Rootless indentation remains fixed: `    - item` at document start is indented code rather than a fabricated nested list.
- Minimal mixed prefixes `> - item` and `- > quote` now produce explicit chain/marker ownership instead of being silently misclassified.
- The reference oracle script is a step in the right direction: expected topologies for nested list, continuation, blank continuation/termination, quote lazy continuation, and mixed cases are written down rather than purely self-seeded.

## Findings

### 1. P2 — mixed-container support is only first-line prefix recognition, not continuation-aware mixed structure

`> - item` / `- > quote` are recognized on the marker line, but mixed continuation is intentionally closed or blocked. For `> - item`, the state machine does not retain a usable list continuation state because the outer chain starts with quote; for `- > quote`, continuation is explicitly blocked as terminal-quote mixed content.

That conservative behavior is better than fabricated extents, but it means mixed-container metadata is not yet structurally correct for real documents. It should not be treated as solved container support.

### 2. P2 — nested indentation rules remain a narrow heuristic, not Markdown list indentation semantics

`resolve_list_depth` uses an arbitrary `last + 5` deepening bound and indentation-stack remapping. This is understandable as a narrow guard against fake nesting, and the oracle cases pass, but it is not a general ordered/unordered list indentation model. This matters directly for phase 25: ordered-list continuation indentation depends on marker width and cannot simply reuse this heuristic unchanged.

### 3. P2 — open lists suppress indented-code recognition

The indented-code gate now excludes anything while `container_state.list_open` is true. That prevents rootless code regressions, but it also means indented code inside list content cannot be represented; such lines become list continuation paragraphs. This may be acceptable in the narrow slice, but it is a significant Markdown structure gap and should be explicit in backlog/semantics.

### 4. P3 — the reference oracle is not an executable differential test

`probe_container_reference.mjs` generates a useful oracle artifact, but the Rust test suite does not execute or compare against it automatically. The comparison is therefore evidence by inspection, not a regression mechanism. Future phases should either codify expected oracle outcomes directly in Rust tests or automate a differential check.

### 5. P3 — container extents are still not a tree editing model

`ContainerBlock` chains are flatter metadata paired with line-like leaves. This is sufficient for scanner/projection ownership experiments, but structural editing commands will eventually need parent/child ownership, item boundaries, continuation ranges, and selection semantics. The current improvement should not be overread as a full block AST.

## Assessment

Phase 24 is accepted as a successful correction slice. It meaningfully reduces the risk that `ContainerBlock` metadata is fabricated by local line heuristics, and it creates a usable foundation for ordered-list work. However, mixed containers, nested indentation, list-internal indented code, tabs, interruption/laziness completeness, and tree-like structural editing remain unresolved.

The reviewer-directed phase 25 ordered-list slice is appropriate, but it must treat indentation as a first-order semantic problem rather than reusing the current unordered heuristic blindly.
