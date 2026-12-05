# Review: document menu wiring and NSDocument architecture phases 48–51

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`

Reviewed commits:

- [`eb7b2be`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/eb7b2be7462cecc8ffdb1d6a64c65d043592235a) — minimal Open/Save menu wiring
- [`5a1b195`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/5a1b1958c9f9582cbaf6ea800c15dc55d4b3560d) — `NSDocument` single-document migration spike
- [`142fc6a`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/142fc6a7676012d22da2ddcf0b6d384fb732d211) — unsaved-changes prompt/close semantics
- [`5b6d37c`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/5b6d37c9e9a21bdb1f6de56c431e6d48c1a392b5) — multi-document creation architecture

## Scope

This review covers the first document-architecture migration sequence. It does not cover phase 52's normal-Open/duplicate-open correction, which was still in progress while this review was written.

## Validation and evidence level

Reviewer inspected `MarkdownDocument.swift`, surface responder adaptation, architecture docs, and the isolated-probe assertions described by the implementation evidence. Rust core remained unchanged in this sequence; the last clean Rust validation remained green. As noted in the prior review, rapid concurrent development builds prevented a fresh independent macOS probe rerun in the review window, so this review does not overclaim independent probe execution at these commits.

## Positive observations

### Phase 48 — menu wiring

- Open/Save/Save As actions use responder routing through `NSApp.sendAction(..., to:nil, ...)`; this is materially better than direct lifecycle invocation.
- The evidence honestly separates real menu routing from scripted file-panel path injection.
- Dirty-state Save enablement is deterministic and tested.
- The phase correctly avoids claiming real GUI panel automation.

### Phase 49 — `NSDocument` migration

- Moving file URL, save baseline, UTF-8 validation, safe-write lifecycle, and window ownership out of the custom surface is the correct architectural direction.
- The ownership boundary is clearly documented: Rust core remains the only editable canonical truth; `lastSavedCanonical` is immutable baseline metadata rather than a second document model.
- The surface remains responsible for live editing state, projection, composition, selection, and undo. That division is appropriate.
- Atomic safe-write behavior and byte-exact canonical preservation are retained through the migration.
- The implementation is honest about why `NSDocumentController.openDocument(withContentsOf:)` was not yet usable in a standalone executable without document-type registration.

### Phase 50 — unsaved-change decisions

- The decision matrix is the right product matrix: Cancel, Don't Save, Save, save failure, clean close, and dirty Open replacement are all distinguished.
- Decision routing lives in `MarkdownDocument`, not in the editor view.
- Save failure prevents replacement/close, which is the critical data-loss safety property.
- Scripted alert decisions are acceptable headless evidence because the evidence level is explicitly documented.

### Phase 51 — multi-document architecture

- Independent `MarkdownDocument` objects now own independent surfaces, Rust cores, file URLs, dirty state, window controllers, and undo managers.
- The A/B matrix checks the right isolation properties: editing/dirty state, transaction counts, undo, saving, and close decisions do not cross documents.
- Using `NSDocumentController.shared` for registration/lifetime tracking is reasonable for the spike. Not subclassing it is appropriate until product-shell policy requires otherwise.
- The limitation around missing Info.plist document-type registration is concrete and credible.

## Findings

### 1. P1 at the phase-50 checkpoint — `canClose` override bypasses the standard callback contract

The phase-50 implementation overrides `canClose` and directly calls `close()` when the decision permits closing:

```swift
override func canClose(...) {
    if resolveUnsavedChangesForAction() {
        close()
    }
}
```

This does not invoke the `shouldClose` delegate callback and risks close→canClose→close recursion or at least nonstandard close semantics. Observing that a window closes in the probe is not enough; callers relying on the documented callback may never be notified. This was reported back immediately and must be corrected in phase 52 with explicit delegate-callback true/false evidence and no recursive close path.

### 2. P1 at the phase-51 checkpoint — normal Open semantics are still wrong for a multi-document product

Phase 51 adds “Open in New Document…” but leaves legacy replacement `Open…` as a user-facing path. That is not acceptable product semantics: opening another file must not replace the current document. The development session already identified this, and phase 52 was assigned to retire the fallback or reduce it to an explicit fixture-only API.

### 3. P2 — dirty state bypasses `NSDocument` change-count/autosave infrastructure

`isDocumentEdited` is overridden as canonical-byte comparison. That is coherent for exact-content dirtiness, but the custom undo manager does not participate in `NSDocument` change counting. Autosave, versions, duplication, and standard close integration may therefore diverge from `isDocumentEdited`. The docs mention this, but it is a central architecture gap rather than a small polish item.

### 4. P2 — document-type registration is a real packaging blocker

The inability to use `NSDocumentController.openDocument(withContentsOf:)` is not just a missing convenience. A real app needs Info.plist/document-type registration so Open Recent, duplicate-open policy, Finder integration, and standard controller flows work. Manual `addDocument` is acceptable spike evidence, not final architecture.

### 5. P2 — foreground menu routing still depends on narrow first-responder assumptions

Menu actions reach the surface because the surface is first responder and then adapt to the document. This is workable in the single-window spike, but multi-window/product-shell behavior will need careful validation when focus is in another control, no editor is active, or multiple windows are key/main in quick succession.

### 6. P3 — scripted panel/alert evidence is useful but easy to overread

The current evidence proves routing and lifecycle logic, not real panel/alert usability. The docs are mostly careful about this distinction and should remain so.

## Assessment

Phases 48–51 are accepted as an important architecture migration sequence, with two corrections already fed back for phase 52. The largest positive outcome is that document ownership has moved out of the editor view into an `NSDocument` layer without compromising canonical byte preservation. Multi-document isolation evidence is also directionally strong.

However, the sequence is not yet architecturally clean: `canClose` callback semantics are incorrect at the reviewed checkpoint, normal Open still carries replacement semantics, and change-count/autosave integration remains unresolved. Phase 52 should be treated as a required correction phase before document architecture work can pause.
