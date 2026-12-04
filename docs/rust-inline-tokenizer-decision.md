# Rust inline tokenizer architecture decision gate

## Decision

Choose **A: migrate toward a small explicit inline tokenizer/state-machine architecture** before implementing reference-style links in the Rust core.

Do not freeze the current ad hoc scanner and patch reference links directly. Reference links interact with delimiter resolution, inline-code precedence, nested labels, images, reference definitions, case/whitespace normalization, and hidden ownership. Adding them to the current independent scanner passes would multiply ordering and backtracking special cases. The web prototype already had to move to a CommonMark-style delimiter-run pipeline for the same class of correctness problems; repeating a patch-first approach in Rust would create a second, less maintainable inline architecture.

This decision does not authorize a full CommonMark parser rewrite. The migration must remain incremental and parity-gated.

## Current Rust inline audit

| Construct | Current implementation | Ownership behavior | Main fragility |
| --- | --- | --- | --- |
| strong `**` | independent greedy `strong_spans` scan | open/content/close roles hide when idle and expand at caret | no delimiter-run/flanking model; nesting and partial delimiter consumption are heuristic |
| emphasis `_` | independent `emphasis_spans` scan with narrow ASCII intraword checks | same hidden ownership pattern | ordering against strong is positional rather than resolver-based; nested emphasis/strong is not represented generally |
| inline code | independent matching-backtick scan | same hidden ownership pattern; contents literal | precedence is patched by filtering overlaps after the fact |
| direct links | independent bracket/paren scan | label visible; suffix hidden idle; label can contain subset inline constructs | bracket matching, nested labels, destination forms, images, references, and overlap precedence are special cases |
| math | block-level scanner only | delimiters visible as block markers | no inline math tokenizer exists; it must not be conflated with inline delimiter resolution |
| nested combinations | overlap filters plus non-overlapping sorted spans | source-covering projection generally maintained for current subset | no explicit token stream, delimiter stack, or backtracking; outer/inner construct semantics are fragile |

## Why reference links conflict with the current shape

Reference-style links are not just another direct-link destination form:

- `[label][ref]`, `[label][]`, and `[label]` share bracket prefixes but require different resolution outcomes.
- Resolution depends on document-level reference definitions, not only the local inline byte range.
- Missing definitions must leave all bytes literal without false hidden ownership.
- Inline code must suppress link/reference resolution inside code spans.
- Labels may contain emphasis/code and require nested delimiter resolution.
- Images share much of the bracket syntax but have different oracle behavior in the existing product evidence.
- Hidden ownership would span syntax whose destination metadata lives outside the visible label and perhaps on a later definition line. The current ownership mapper assumes locally adjacent delimiter/suffix ownership.

## Executable gate artifacts added in this phase

- `experiments/probe_inline_reference.mjs` generates the reference inline oracle for nested delimiters, code precedence, direct links/images, full/collapsed/shortcut references, missing references, and nested labels.
- `spec/inline-reference-oracle.txt` stores the oracle output.
- `experiments/check_inline_reference_oracle.sh` verifies the committed oracle is reproducible.
- `core/src/lib.rs` now contains `tokenize_inline_lexemes`, an explicit source-covering lexer skeleton. It emits atomic code spans, unresolved delimiter runs with initial open/close eligibility, bracket/paren/image/backslash tokens, and text tokens.
- `core/tests/spec_corpus.rs::inline_tokenizer_skeleton_is_source_covering_and_code_atomic` proves source coverage, token contiguity, atomic inline-code precedence, and delimiter-run metadata.

The lexer is intentionally not wired into projection yet. It is the migration harness, not a shadow product behavior change.

## Migration boundary

Allowed next steps:

1. implement a delimiter-run resolver over the explicit lexeme stream for existing `*`/`_` behavior;
2. prove parity against existing Rust strong/emphasis/code/link spec tests before replacing projection input;
3. integrate direct links/images only after delimiter resolver parity;
4. then add reference-definition scanning and reference-link resolution using the oracle matrix;
5. design hidden ownership for reference suffixes/definitions before exposing them as hidden syntax.

Forbidden until parity exists:

- bolting reference links onto `link_spans` as another ad hoc scan;
- a full CommonMark parser rewrite in one phase;
- changing user-visible projection behavior without byte-exact inverse/edit matrix coverage;
- expanding inline math, footnotes, HTML, entities, or autolinks as side effects.

## Reference-link entry gate

Reference-style links may enter implementation only when all are true:

- the explicit lexer+resolver passes existing inline projection parity tests without overlap-filter special cases;
- nested delimiter oracle cases match or intentional deviations are documented;
- reference definitions have a block/document-level ownership design that does not create a second editable truth;
- missing-definition literals and inline-code suppression are machine-tested;
- canonical hidden ownership and UTF-8/UTF-16 mapping remain byte-exact under edit/undo.

## Remaining risks

- the initial flanking implementation in the lexer skeleton is ASCII-oriented and must be upgraded to Unicode-aware CommonMark flanking before resolver parity;
- link nesting/image/reference precedence has many oracle edge cases beyond the minimal matrix;
- hidden ownership for reference definitions may require a document metadata model rather than purely local span ownership;
- the web prototype has more mature inline behavior, but its architecture is not directly reusable in Rust without careful parity tests.

## Phase 59 resolver migration status

The explicit lexer now has a shadow delimiter resolver:

- inline-code lexemes remain atomic and therefore outrank all delimiter/link bytes inside code spans;
- `*`/`_` delimiter runs carry open/close eligibility and original run lengths;
- closers scan left-to-right and pair with the nearest active compatible opener;
- a pair consumes two delimiter bytes for strong when possible, otherwise one byte for emphasis;
- partial runs are represented by exact open/close byte ranges, and overlapping pairs can represent nesting;
- pair validity includes the CommonMark rule-of-three shape used by the web prototype.

The resolver output is `ResolvedInlinePair`, deliberately separate from the legacy flat non-overlapping `InlineSpan`. This separation matters: nested emphasis/strong cannot faithfully map to the current single-role-per-byte projection model without a projection ownership redesign.

### Shadow parity evidence

`core/src/bin/inline_shadow_report.rs` compares legacy independent scanner tuples with explicit resolver pairs across every nonblank line of every Markdown fixture in `spec/`, plus an adversarial inline matrix. The reproducible report is `evidence/inline-shadow-resolver-report.md`; `experiments/check_inline_shadow_resolver.sh` regenerates and diffs it.

Current result: **102 exact, 4 differs**. All existing spec fixture lines are exact. The four differences are limited to adversarial cases where the resolver is intentionally more structural:

1. `**strong *em* strong**`: resolver represents nested emphasis inside strong; legacy only reports outer strong.
2. `*em **strong** em*`: resolver represents outer emphasis plus inner strong; legacy only reports strong.
3. `**unclosed and **both**`: resolver pairs the later valid strong span; legacy greedily pairs the first opener.
4. `***both***`: resolver represents overlapping emphasis+strong from partial delimiter consumption; legacy reports one flat strong span.

These differences are evidence for the new architecture, but they are not authorized product behavior changes. Projection remains on the legacy scanner in this phase.

### Why projection did not switch

A narrow switch is not yet safe even though existing fixtures are exact:

- the four adversarial differences would change visible hidden syntax ownership and caret expansion;
- overlapping nested pairs cannot be represented by the current one-role-per-byte projection spans;
- link labels currently use a separate recursive segmentation path, so raw tokenizer parity does not yet prove effective projection parity in link contexts;
- Unicode punctuation/flanking is still approximate in Rust because the lexer currently uses byte/ASCII-oriented classification.

### Resolver contract going forward

Before projection migration, the next phase must:

1. define how overlapping inline constructs map to projection roles and hidden ownership;
2. compare effective projection output, not only raw legacy `inline_spans` tuples;
3. upgrade delimiter flanking to Unicode whitespace/punctuation semantics or document a temporary narrower subset;
4. keep atomic inline-code precedence byte-exact;
5. re-run edit/undo/caret hidden ownership matrices before any switch.

Reference-style links remain forbidden until direct-link projection parity and nested inline ownership are solved.
