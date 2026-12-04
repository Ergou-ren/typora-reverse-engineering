# Cumulative review: inline links/code, math blocks, and tokenizer gate phases 20–23

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commits:

- [`d85f7b3`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/d85f7b35bc00dff7196655331044ff267622e425) — inline link scanner/projection
- [`79e3b77`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/79e3b77fadf32db1008d6ef46f669bf003307c01) — scanner fixes + inline code
- [`a424832`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/a42483219edbbfc714203b6cbe673c8c91203834) — nested-link pinning + math blocks
- [`f7c04de`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/f7c04defc1674552d49133e33ff8b5d332c90fee) — inline tokenizer composition gate

## Scope

This is a cumulative review because the development loop iterated faster than individual review writeups. It covers the narrow inline link slice, phase 19 regression fixes, inline code spans, nested-bracket behavior, math block scanning, and the final tokenizer interaction correction.

## Validation performed

- Reviewer-run `cargo test` at `f7c04de`: pass — 9/9 FFI tests and 40/40 spec/projection tests.
- Reviewer-run `cargo fmt --check`: pass.
- Reviewer-run `cargo clippy --all-targets -- -D warnings`: pass.
- Reviewer-run `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom surface automated probe during the phase 22 state; it completed with `ui-probe=DONE`.
- Reviewer ran temporary edge probes for nested links, inline-code/link composition, rootless list indentation, double underscores, and ATX empty closing behavior; temporary files were removed.
- Reviewer compared selected nested-bracket behavior with `remark-parse` in the repository reference environment.

## Positive observations

- Inline links now have a real source-covering projection model: label remains visible, link syntax/destination hide when idle, and caret-expanded destination editing is directly mapped to canonical bytes.
- Hidden ownership rules are materially better than the initial strong-only prototype: full visible label/content ownership expands to the construct, partial selections clamp, and unsafe crossings fail closed.
- Phase 21 fixed all three phase 19 regressions: rootless `    - item` no longer fabricates nested list depth, `__bold__` no longer becomes malformed emphasis, and `# ###` now owns the closing sequence correctly.
- Inline code spans add the needed literal-inline construct and correctly suppress nested link/strong parsing inside code.
- Nested-bracket behavior was correctly pinned after reference comparison: outer nested links are unsupported, but an independently valid inner link is still projected consistently with `remark-parse`.
- Math block scanning is a useful narrow raw-container slice. Keeping `$$` delimiters visible is the correct decision while no math widget/layout layer exists.
- Phase 23 fixed the concrete link-label inline-code regression: `[label \`code\`](dest)` now projects as a link with an inner code span instead of dropping the outer link and producing half-visible syntax.

## Findings and remaining risks

### 1. P1 — the inline tokenizer is still an ad-hoc composition of scanners, not a real inline parser

The phase 23 fix special-cases code spans wholly inside link labels. That closes the observed regression, but the underlying architecture remains independent strong/emphasis/code/link scanners plus overlap filtering. This class of architecture is prone to exactly the half-parse bugs already observed.

For the current narrow corpus this is acceptable, but no further inline features should be added without either tightening the composition state machine or keeping very explicit conservative fallback tests.

### 2. P2 — nested hidden ownership is correct mechanically but not yet validated as editor UX

Selecting the full visible label of a link owns the entire link construct, including hidden destination. Selecting only inner inline-code content can own just the backtick construct. This is internally consistent, but nested hidden constructs create nontrivial user-visible deletion semantics. These rules need eventual UI-level validation in the custom surface; they should not be treated as final product behavior merely because the byte matrix passes.

### 3. P2 — inline support remains far below Markdown baseline

Missing inline features include full delimiter-run/flanking rules, nested emphasis/strong, double-underscore strong, escapes/entities, reference links, images, autolinks, titles, and complete inline-code edge cases. The current implementation is a useful narrow substrate, not a Markdown-compatible inline parser.

### 4. P2 — math block support is scanner-only

Math content is literal and delimiters are visible. That is the right spike decision, but it does not yet validate Typora-like math editing, hidden math syntax, rendered math layout, inline math, or widget ownership. Math delimiter hiding should not be added until a real math presentation/layout decision exists.

### 5. P2 — structural container continuation remains the largest scanner risk

The phase 19/21 fixes address specific indentation failures, but list/quote continuation is still heuristic. This is why phase 24 has correctly been redirected to structural container continuation before tables or more features.

### 6. P3 — fixture growth is good but still self-seeded

The executable corpus now covers many adversarial cases, but most cases are still written after implementation rather than generated systematically from a reference parser. Phase 24 should use `remark-parse` more deliberately as a behavioral oracle for block structure.

## Assessment

Phases 20–23 are accepted collectively as a successful narrow inline/raw-block expansion loop. The most important outcome is not just the added features; it is the exposure and repair of composition failures in the ad-hoc tokenizer. The current core is now a credible narrow substrate for links, emphasis, strong, inline code, and math blocks, but only inside the documented subset.

The next correct step is structural container continuation correction. Do not add tables, YAML, images, reference links, or additional inline surface area until the list/quote container state machine is made trustworthy.
