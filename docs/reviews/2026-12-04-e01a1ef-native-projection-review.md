# Review: native projection/text-surface architecture spike phase 14 (`e01a1ef`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`e01a1ef`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/e01a1efb1240627e551f1b9f56b2dfb492fd484d) — native projected text storage validation

## Scope

Review the transition from canonical text in `NSTextView` plus transparent delimiter attributes to projected visual text storage, including source-covering projection spans, canonical↔visual mapping, hidden strong delimiter ownership, CRLF scanner recognition, copy/accessibility evidence, programmatic marked text, and the projected `NSTextView` versus custom TextKit route comparison.

## Validation performed

- Reviewer-run `cargo test`: pass — 6/6 FFI tests and 11/11 spec/projection tests.
- Reviewer-run `cargo fmt --check`: pass.
- Reviewer-run `cargo clippy --all-targets -- -D warnings`: pass.
- Reviewer-run `platform/macos-spike/Scripts/build-and-test.sh`: pass; Swift build and command-line integration self-test passed.
- Reviewer inspected `evidence/macos-native-spike/projection-ui-probe.log`; it does show idle copy/accessibility without `**`, expanded visual/accessibility with `**`, ASCII edit/delete, programmatic marked text, commit, and inverse undo.
- Reviewer wrote and ran a temporary Rust edge probe for partial visual deletion. The probe file was removed after use.

## Positive observations

- This is a real architectural improvement over phase 13: idle `**` is absent from visual storage, accessibility text, and ordinary copy rather than merely invisible.
- The projection contract is much stronger: source-covering spans have explicit canonical and visual byte ranges, hidden state, block ownership, blank bytes, and line endings.
- The coverage test meaningfully checks canonical contiguity and reconstruction of `visual_text` rather than relying only on examples.
- CRLF is handled in the right architectural way for this project: structural line-ending recognition without normalizing away exact `\r\n` bytes.
- The canonical ownership expansion rule for selecting all visible content of an idle-hidden strong span is the right kind of structural rule: it recognizes that point mapping alone cannot own hidden syntax correctly.
- The UI probe is much better evidence than screenshots alone because it records visual text, canonical text, accessibility text, pasteboard content, transaction events, and undo state.
- The documentation is explicit that the projected `NSTextView` decision is provisional and that custom TextKit may still be the long-term surface.

## Findings

### 1. P1 — partial visual deletion can still delete a hidden closing delimiter and corrupt strong syntax

Reviewer reproduction:

```rust
let mut document = parse_document("hello **bold** after");
let idle = project_document(&document);
let range = canonical_range_for_visual_range(&idle, 7, 10).unwrap();
```

Observed result: `range == (9, 14)`. Applying that deletion produces:

```text
hello **b after
```

The user selected only visual `old` from `bold`; the correct canonical result should preserve the closing delimiter conceptually, approximately `hello **b** after` under the current narrow model. Instead the hidden closing `**` is removed.

Root cause: visual offset 10 is also the start of the visible suffix. The point mapper's “prefer following visible span” affinity maps it after the hidden closing delimiter (canonical 14), before `canonical_range_for_visual_range` ever decides whether to expand ownership. The existing partial-selection test only asserts `partial != full`; it does not assert that the partial range excludes hidden delimiters, so this corruption is not caught.

I already sent this concrete case to the development session as required phase-15 input. This must become a hard regression test with direction/endpoint-aware affinity semantics.

### 2. P1 — composition cancellation can leave the controller permanently desynchronized

`ProjectedTextView` intercepts `setMarkedText` and `insertText`, but it does not intercept `unmarkText` or otherwise clear `compositionState` on cancellation. If a real IME cancels composition, `compositionState` can remain non-nil. Subsequent `shouldChangeTextIn` calls then return `true` without routing through Rust because the controller believes composition is still active. That allows native visual edits without canonical core transactions, exactly the class of canonical/visual divergence the architecture is meant to prevent.

The documentation says cancellation is unproven, but this is stronger than missing evidence: cancellation is a concrete unhandled path in the current design. It must be fixed or explicitly rejected in phase 15.

### 3. P2 — copy semantics are projection artifacts rather than an intentional editing contract

The probe documents that selecting all while delimiters are expanded reprojects idle before copying, so even “expanded copy” contains `hello bold` rather than `hello **bold**`. This is a consequence of active-endpoint projection, not a designed copy contract.

The project now needs an explicit distinction between visual/plain-text copy and Markdown/canonical copy. Hidden syntax should not leak accidentally, but it is not yet clear when visible expanded syntax should copy as syntax, when canonical Markdown should be placed on the pasteboard, and what pasteboard flavors should exist.

### 4. P2 — caret hit-testing and boundary affinity remain unvalidated

The UI probe moves the caret programmatically by string lookup. It does not validate real mouse hit-testing near hidden delimiters, boundary clicks before/after `bold`, backward selection, or active-end affinity. The current inclusive canonical caret rule (`<= strong.close_end`) plus following-span preference can make visually adjacent positions expand delimiters or edit on the wrong side of hidden syntax. This is the same architectural risk exposed by the partial-delete corruption.

### 5. P2 — full-string reprojection is still architecturally unproven for real editing

Every edit and every selection-driven visibility change replaces the whole visual attributed string. This is acceptable as a narrow spike, but it does not validate IME stability outside the simple programmatic path, scroll/caret preservation, selection direction, damage tracking, or performance. The custom TextKit comparison is intentionally shallow and does not yet provide evidence about these questions.

### 6. P3 — the current visible-span contract cannot represent visual substitution

The projection contract requires visible spans to copy canonical bytes unchanged into visual text. That works for hiding/showing `**`, but it cannot represent future projections that substitute or transform text, such as custom bullets, table chrome, widgets, image placeholders, or noncanonical visual labels. This does not invalidate the spike, but it is an architectural constraint that should be recognized before the projection ABI becomes stable.

### 7. P3 — projection mapping failure fallback is unsafe API design

`canonical_offset_for_visual_offset` ends with `Ok(0)` if no visible span matches. In theory source-covering spans make that unreachable, but if a projection invariant is ever broken, the API silently maps to document start instead of returning an error. A mapping API used for editing should fail closed.

### 8. P3 — FFI projection queries are individually consistent but not transactionally consistent

`projectedText`, `projectionSpans`, and mapping calls each recompute projection from the same document. In the current single-threaded spike this is fine, but the ABI still lacks an explicit threading/reentrancy model. If calls ever interleave with edits, visual text, spans, and mappings can describe different projection states. This should remain a documented serialization requirement or become a snapshot-based API.

## Assessment

Phase 14 is substantial architectural progress and is accepted as a spike. It successfully demonstrates the central desired property: canonical Markdown can remain in Rust while native visual storage omits hidden syntax, with copy/accessibility reflecting visual rather than canonical bytes.

However, the mapping/ownership layer is not yet correct enough to edit safely. The partial-delete corruption and missing cancellation path are concrete correctness defects in exactly the layer this phase was meant to validate. They do not invalidate the spike; they define the next hard gate. Phase 15 must fix these cases before any broader Markdown parser migration, formal app UI, or product editing surface is built.
