# Incremental review: production migration blueprint and first vertical slice, phase 234

Reviewed commit: `95ece56` (phase 234).
Review date: 2026-12-05.

Evidence inspected directly:

- `docs/production-migration-blueprint-v1.md`
- `docs/first-production-adjacent-vertical-slice.md`

## Verdict

Phase234 is the right change of direction after the controlled undo parity endpoint. The blueprint correctly shifts from fixture hardening to real migration planning, and the selected first slice has genuine architectural value: Rust canonical document → real Swift adapter object → custom AppKit rendering/input skeleton.

Approve this as a design-freeze milestone. It is not production integration and must not become production routing.

## Positive points

- Clearly separates reusable architecture evidence from probe/fixture code that must be rewritten.
- Ownership map is explicit and mostly correct: Rust owns canonical bytes/inverse data; adapter owns epochs/leases; AppKit owns rendering/selection/executable undo.
- Correctly rejects diagnostic undo metadata as a second undo truth.
- Correctly keeps the first executable target isolated and reversible.
- Rollback/feature-flag strategy is conservative and compatible with `productionCallSites=0`.
- Explicitly avoids false accessibility/observer-closure claims.
- Slice selection is appropriately minimal while still crossing the critical architecture channel.

## Reservations

1. The blueprint is still mostly architectural prose. It does not yet define concrete implementation milestones with dependency-ordered deliverables and measurable exit evidence.
2. The exact Swift module/target layout is not frozen: prototype executable vs reusable adapter library vs app integration seam are not yet separated operationally.
3. The first slice still leaves ordinary input editing semantics underspecified: how insertion/deletion maps from visual ranges to canonical ranges when projection is non-identity.
4. Canonical↔visual selection mapping is named as a service but not given a concrete interface or failure taxonomy beyond generic unrepresentable restoration.
5. The undo lane is directionally right but intentionally shallow. The first slice should either omit executable undo or include a very narrow literal-edit-only undo path; it should not leave this ambiguous.
6. IME is correctly deferred, but the slice must explicitly refuse or fail-closed non-literal input rather than accidentally accepting partial composition.
7. No concrete observability/logging/artifact format is defined for the executable prototype, which will make independent review harder.

## Required corrections for phase235

- Freeze the prototype target/module boundary before implementation.
- Make non-literal input fail closed in the first slice.
- Either omit executable undo or explicitly scope it to ordinary literal insertion/deletion only.
- Emit simple structured diagnostics for canonical bytes, projection snapshot identity/epoch, input intent, rendered range, and lifecycle teardown so review can verify the real channel.
- Keep all existing production behavior untouched and preserve `productionCallSites=0`.

## Reviewer conclusion

Approve phase234 as migration planning. The next implementation should remain isolated and small. Do not broaden into IME, hidden syntax completeness, accessibility, production routing, or full Markdown parity.
