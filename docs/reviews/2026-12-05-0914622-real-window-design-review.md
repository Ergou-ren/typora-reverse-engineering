# Incremental review: adapter-library extraction and real-window design, phase 236

Reviewed commit: `0914622` (phase 236).
Review date: 2026-12-05.

Evidence inspected directly:

- `docs/adapter-library-real-window-design.md`

## Verdict

Approve the design direction. Deferring reusable module extraction is correct because the adapter API is still slice-specific: input position/selection semantics and projection snapshot schema are not frozen. Implementing a real isolated window before selection mapping is also reasonable, provided selection remains explicitly unsupported/diagnostic-only.

## Positive points

- Correctly distinguishes reusable adapter-library-shaped concepts from prototype-only conveniences.
- Avoids premature creation of a future app integration seam.
- Real-window runtime path is concrete: window controller → adapter → immutable snapshot → surface redraw → close.
- Input contract is conservative and fail-closed for newline, tab, paste, marked text, IME, and structural editing.
- Close/teardown ordering is explicit.
- Selection is honestly unsupported rather than fake-correct.

## Reservations

1. The design still does not resolve how this thin slice adapter relates to the existing protocol-v1 concrete adapter boundary and lease lifecycle. This must be explicit in implementation diagnostics/docs.
2. “Printable literal characters may insert at the current slice-defined insertion location” is vague. If insertion remains append-at-end, say so; do not imply position-aware editing.
3. Whole-text rendered range diagnostics are acceptable for channel validation but must not be treated as damage/projection correctness.
4. Real keyboard input in a custom `NSView` can be difficult to validate outside an interactive session. The implementation needs machine-readable diagnostics proving the event path was real key-down input rather than direct method calls.
5. No concrete probe/log destination or artifact schema is specified, so independent review may still rely on prose claims.

## Required corrections for phase237

- State explicitly whether insertion is still append-at-end; do not call it position-aware editing.
- Emit diagnostics distinguishing real key-down event delivery from direct test-method invocation.
- Add a deterministic diagnostics capture destination or machine-readable event log for the isolated run.
- Document the adapter’s relationship to protocol-v1 lease semantics without overstating it.
- Keep IME/paste/structural input fail-closed and undo omitted.

## Reviewer conclusion

Approve phase236 as a design freeze. The next implementation is useful only if it proves real window/event-loop delivery with machine-readable evidence and does not overstate editing completeness.
