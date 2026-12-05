# Review: projection switch diagnosis/preflight, phases 95–98

Reviewed commits: `a387965` through `3e5834f` (phases 95–98).
Review date: 2026-12-05.

## Scope

This supplemental review covers:

- crossline hidden delimiter rendering mismatch diagnosis (`a387965`);
- projection consumption switch preflight (`93af565`);
- projection model epoch/snapshot lease coherence (`b1fc816`);
- atomic projectionEpoch commit simulation (`3e5834f`).

This is a continuation of the phases 82–94 cumulative review. The work remains shadow-only migration evidence and does not constitute activation readiness.

## Overall verdict

This is a strong continuation of the rendering-parity investigation. The series correctly moves from observing mismatch to identifying the responsible layer, then defining the atomic boundary required for any future activation.

The most important conclusions are:

1. the mismatch originates in legacy inline construct discovery and projection-span emission, not in surface renderer consumption or accessibility inheritance;
2. renderer-only or accessibility-only patching would be the wrong fix;
3. any activation must switch a coherent state bundle atomically, not individual visual pieces;
4. snapshot and intent leases must include projection model epoch;
5. failure/cancel paths can be modeled without observable half-switched state.

Production activation remains no-go. These phases reduce architectural uncertainty but do not yet implement the real switch, real input transaction integration, or real accessibility user-path evidence.

## Phase 95 — rendering mismatch diagnosis (`a387965`)

Evidence reviewed: `evidence/rendering-mismatch-diagnosis-matrix.md` as described in the completion hook.

The root-cause attribution is convincing: surface output follows legacy projection, and accessibility follows surface storage. Therefore the renderer and accessibility layers are not independently wrong; they faithfully expose the wrong upstream projection.

The key negative evidence is also important: nested-list rows have no construct and therefore are not rendering parity evidence. Treating them as evidence would overstate coverage.

Verdict: accepted. The correct repair direction is coordinated adoption of explicit-shadow projection semantics for a supported slice, not patching downstream consumers.

## Phase 96 — switch preflight (`93af565`)

Evidence reviewed: `evidence/projection-switch-preflight-matrix.md` as described in the completion hook.

The atomic inventory is appropriate. Visual text, attribution, canonical/visual mapping, selection remapping, hit-testing, accessibility state, lease invalidation, and input boundaries cannot be independently switched without risking coordinate divergence.

The projection model epoch finding is a genuine gap discovery: before this phase, snapshot leases covered document revision/caret but not model-only projection switching. The dry-run correctly showed byte-count equality in expanded rows can still hide topology changes; this matches the earlier warning that textual equality is insufficient.

The proposed minimum activation slice is appropriately narrow: root inline constructs plus supported contiguous same-kind quote/list groups, excluding nested-list no-construct, mixed quote/list, multi-paragraph payload, lazy continuation, unsupported inline constructs, and pathological resolver shapes.

Verdict: accepted. The minimum slice is plausible but should remain provisional until real input and accessibility evidence catches up.

## Phase 97 — projection epoch lease coherence (`b1fc816`)

Evidence reviewed: `evidence/projection-epoch-lease-matrix.md` as described in the completion hook.

Including projection model epoch in both snapshot and intent leases is correct. Visual-range leases cannot remain valid across a projection model change even if canonical document bytes are unchanged.

The observed behavior is the expected coherence model:

- model epoch advance invalidates old snapshot leases with `-110`;
- old intent leases fail with `-112`;
- reacquired leases are valid;
- document edit/undo/redo still invalidate leases;
- document edits do not spuriously advance projection epoch.

Verdict: accepted. This closes a real coherence hole in the migration harness.

## Phase 98 — atomic commit simulation (`3e5834f`)

Evidence reviewed: `evidence/atomic-projection-switch-simulation-matrix.md` as described in the completion hook.

The simulation demonstrates the right observer model: observers see either the complete before state or the complete after state, never a partial mixture. The canonical caret remapping evidence is especially useful because it tests semantics rather than byte equality. The example quote expanded caret `4` mapping from legacy visual `4` to explicit-shadow visual `2` is the kind of nontrivial evidence the activation gate needs.

Failure/cancel behavior is also correct: epoch remains unchanged, old leases remain valid, and no half-switched state is emitted. The nested-list exclusion fail-closing before epoch advance is exactly right.

Verdict: accepted as simulation. This is evidence for a feasible activation boundary, not evidence that production activation is safe yet.

## Remaining concerns

1. The simulation is still not the real production switch. It does not prove real text storage, layout, accessibility, IME, paste, and undo behavior under user interaction.
2. The real input boundary is not yet specified. Pending composition, paste, typing, undo coalescing, and epoch transition interaction remain unresolved.
3. Real accessibility user invocation evidence remains missing.
4. Snapshot/intent leases are still raw FFI prototypes, not production-safe resource abstractions.
5. The activation slice excludes many shapes, but those exclusions need consistent scanner/resolver fail-closed behavior and user-visible documentation before activation.

## Recommendation

Proceed with phase 99 exactly as assigned: production-input integration boundary preflight. Do not attempt the real projection switch until the input/IME/undo boundary is explicit and the activation slice has a coherent rollback/failure contract.
