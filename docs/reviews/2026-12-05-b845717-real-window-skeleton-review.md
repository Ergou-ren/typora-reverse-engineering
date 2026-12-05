# Incremental review: isolated real-window skeleton, phase 237

Reviewed commit: `b845717` (phase 237).
Review date: 2026-12-05.

Evidence inspected directly:

- `platform/macos-spike/Sources/macos-spike/VerticalSlicePrototype.swift`
- `platform/macos-spike/Sources/macos-spike/App.swift` scenario wiring

Independent local verification:

- Pulled `b845717` and ran `platform/macos-spike/Scripts/build-and-test.sh`.
- Result: Swift build passed, `macos-spike self-test: PASS`, and `ffi-roundtrip utf16-utf8 insert-delete-replace inverse projection-idle-expanded custom-surface-marked-text: PASS`.

## Verdict

Phase237 is a useful isolated window/keyDown skeleton, but the claim that it proves a real event-loop keyboard path is **not supported by the implementation evidence**.

The probe creates an `NSEvent` and then directly invokes `surface.keyDown(with:)` through `VerticalSliceWindowController.synthesizeKey`. That is a real `keyDown` handler invocation, but it is not proof of delivery through the AppKit event loop, first-responder routing, or window keyboard event dispatch. The machine-readable label `event-loop-keydown` is therefore overstated.

## Positive points

- A real `NSWindow` and custom surface view are instantiated in the isolated debug scenario.
- The adapter/input/redraw channel remains isolated and production-free.
- Diagnostics expose append-only editing, thin lease lifecycle, unsupported selection, omitted undo, close ordering, input channel, canonical hash/length, snapshot identity/epoch, and production call sites.
- Nonliteral input is rejected with typed failure.
- Close lifecycle ordering is explicit and close is exactly once in the probe path.

## Blocking correctness issues

1. `synthesizeKey` directly calls `surface.keyDown(with:event)`; it does not post the event to `NSApp` or otherwise validate real event-loop/first-responder dispatch.
2. `performLiteralInput` appends a `direct-test-method` machine event even when called from `keyDown`; `keyDown` then appends an `event-loop-keydown` event for the same input. This double-records provenance and makes the log misleading.
3. The machine event channel reflects where the final label was overwritten, not actual delivery provenance.
4. `windowWillClose` can bypass the probe close ordering and only records `external-close-not-probe-ordered`; that is acceptable as a diagnostic but not deterministic teardown.

These must be corrected before this skeleton is used as evidence for real window/event-loop migration readiness.

## Required corrections

- Either rename the channel honestly to `direct-keydown-invocation`, or actually post/send events through the AppKit event loop and capture provenance after dispatch.
- Record provenance at the outermost entry point exactly once; do not let inner helper methods assume direct-test invocation.
- Make close behavior deterministic for both probe close and user/window close, or explicitly keep external close unsupported/fail-closed.
- Keep insertion append-at-end until phase238 implements the position-aware input contract.

## Reviewer conclusion

Do not approve phase237 as proof of real event-loop integration. Approve it only as a real-window/keyDown-handler scaffold. The next implementation must fix input provenance before or while adding position-aware input and caret mapping.
