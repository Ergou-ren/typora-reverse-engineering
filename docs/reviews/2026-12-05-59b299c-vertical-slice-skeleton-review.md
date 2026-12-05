# Incremental review: isolated vertical-slice skeleton, phase 235

Reviewed commit: `59b299c` (phase 235).
Review date: 2026-12-05.

Evidence inspected directly:

- `platform/macos-spike/Sources/macos-spike/VerticalSlicePrototype.swift`
- `platform/macos-spike/Sources/macos-spike/App.swift` diff shape via git history
- Updated vertical-slice and blueprint notes

Independent local verification:

- Pulled `59b299c` and ran `platform/macos-spike/Scripts/build-and-test.sh`.
- Result: Swift build passed, `macos-spike self-test: PASS`, and `ffi-roundtrip utf16-utf8 insert-delete-replace inverse projection-idle-expanded custom-surface-marked-text: PASS`.

## Verdict

Phase235 is a useful isolated skeleton, but it should be described as an **adapter-shaped executable probe**, not yet proof of the real production architecture channel.

It correctly demonstrates a narrow Rust canonical → Swift object → custom `NSView` render/input diagnostic path while preserving `productionCallSites=0`. It does not yet prove real window/event-loop integration, selection mapping, adapter lease semantics, or production-shaped undo/IME behavior.

## Positive points

- The slice is isolated in a debug probe path and does not touch the production editor.
- `VerticalSliceAdapter` has an explicit close state, snapshot identity/epoch, stale snapshot failure, literal-only input validation, and fail-closed IME composition behavior.
- `undoSeam=omitted` is honest and preferable to a shallow fake undo implementation.
- Structured diagnostics include target/module boundary, canonical length/hash, snapshot identity/epoch, input intent, rendered range, undo seam, and production call sites.
- Non-literal control input is rejected rather than silently accepted.

## Reservations

1. `VerticalSliceAdapter` is only adapter-library-shaped. It does not reuse the protocol-v1 lease machinery or concrete adapter boundary object, so epoch/lease evidence is narrower than the already established controlled architecture.
2. Snapshot validation is identity/epoch based but there is no explicit lease acquire/release/consume lifecycle. This is acceptable for a skeleton but must not be mistaken for the adapter boundary contract.
3. Literal insertion is always appended at the canonical end; it is not yet a real editing input path and has no caret/selection mapping.
4. Deletion uses the last Swift `Character`, not a validated user-perceived canonical grapheme boundary policy. This is harmless in the narrow probe but not a general editing rule.
5. Rendering is direct string drawing in a custom `NSView`, not real TextKit layout/input integration.
6. There is no real window/event loop or keyboard routing yet.
7. `acquireSnapshot` creates a new snapshot identity even for simple reloads; snapshot identity semantics may need tightening when real adapter leases are introduced.

## Required next step

Proceed with phase236 design work: decide how the adapter-library-shaped object relates to the existing concrete adapter boundary protocol before building the real-window executable. The next design must explicitly choose whether this object wraps protocol-v1 leases or remains a thinner prototype-only seam.

Do not implement production integration, IME, undo completeness, hidden syntax expansion, accessibility, or full Markdown parity from this skeleton.

## Reviewer conclusion

Approve phase235 as an isolated skeleton/probe. Treat it as scaffolding toward the real architecture channel, not as evidence that the channel is production-shaped yet.
