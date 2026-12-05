# Review: canonical copy/paste flavor contract phase 30 (`bea2748`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`bea2748`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/bea2748a48efd1d7f6ad257a85b13e5bff338c30) — canonical clipboard flavor contract

## Scope

Review phase 30 as a custom-surface product-integration slice: clipboard flavor design, canonical Markdown copy/cut/paste behavior, hidden-syntax ownership preservation, plain-text fallback, and probe evidence. This is not a review of rich text/HTML paste, table-aware paste, drag-and-drop, or system undo.

## Validation performed

Reviewer validation at the phase-30 code state:

- `cargo test`: pass — 9/9 FFI tests and 65/65 spec/projection tests.
- `cargo fmt --check`: pass.
- `cargo clippy --all-targets -- -D warnings`: pass.
- `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom surface automated probe; it completed with `ui-probe=DONE`.
- Reviewer inspected the clipboard implementation, documentation, and `evidence/custom-surface-clipboard-probe.log`.

## Positive observations

- The two-flavor contract is explicit and appropriate for the current architecture: `public.utf8-plain-text` carries visual projection text, while `net.daringfireball.markdown` carries exact selected canonical bytes.
- Canonical payloads are not re-serialized or normalized. The evidence shows exact byte payloads such as `**bold**`, `` `code` ``, and `[link](dest)`.
- Hidden ownership is enforced before clipboard mutation. The log shows cross-hidden copy rejected with FFI `-5`; implementation only clears/writes the pasteboard after canonical mapping succeeds.
- Link copying demonstrates the key product distinction: external plain text receives `link`, while editor-internal Markdown paste retains `[link](dest)`.
- Paste precedence is deterministic: canonical Markdown first, plain text fallback second. Both paths are exactly one core edit transaction/inverse.
- Cut/paste roundtrip evidence is meaningful: cut writes canonical `**bold**`, paste reinserts the same canonical bytes, and double undo byte-exactly restores the original state.
- The cross-hidden paste replacement path fails closed and leaves the document unchanged.
- The probe clears the global pasteboard at the end, reducing dependence on prior clipboard contents.

## Findings

### 1. P2 — external Markdown flavor trust/policy is still only documented, not solved

Using `net.daringfireball.markdown` is reasonable, but any external application can write that flavor. The current contract treats it as canonical Markdown and prefers it over plain text. That is acceptable for a narrow internal-roundtrip slice, but it is not yet a product-level interoperability/security/UX policy. Future work should decide whether external Markdown flavor payloads are trusted, sanitized, attributed, or exposed to user choice.

### 2. P3 — paste fallback has an empty-flavor edge case

The implementation chooses the Markdown flavor whenever it exists, then rejects empty text rather than falling back to non-empty plain text. If an external writer provides an empty Markdown flavor alongside useful plain text, paste deterministically does nothing. This is narrow but should eventually be specified or corrected.

### 3. P3 — clipboard evidence still uses process-global pasteboard mutation

The probe writes and clears `NSPasteboard.general`. It does clean up afterward, but this still makes the evidence unsuitable to run alongside a user's real clipboard usage. This is acceptable in the spike harness but should not become the product test strategy.

### 4. P3 — cut/paste undo evidence still uses the internal undo stack

The cut→paste→double-undo evidence validates transaction inversion, not native undo-manager behavior. That is expected because phase 31 is now addressing system undo integration, but phase 30 should not be read as closing the native undo UX blocker.

## Assessment

Phase 30 is accepted. The two-flavor clipboard contract is a strong product-integration step because it directly preserves canonical Markdown through editor-internal copy/paste while retaining a clear plain-text external representation. The implementation stays narrow and does not pretend to solve rich paste or table-aware paste.

The correct next step is indeed system undo integration; clipboard inversion evidence will become much more meaningful once undo/redo uses native undo-manager behavior rather than only the internal probe stack.
