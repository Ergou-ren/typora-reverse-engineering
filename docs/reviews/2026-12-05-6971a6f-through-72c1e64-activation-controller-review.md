# Review: activation boundary/controller/mapping, phases 99–102

Reviewed commits: `6971a6f` through `72c1e64` (phases 99–102).
Review date: 2026-12-05.

## Scope

This supplemental review covers:

- production-input projectionEpoch boundary preflight (`6971a6f`);
- activation implementation design freeze/no-code gate (`f659662`);
- runtime projection epoch controller skeleton (`48be1d8`);
- shadow canonical/visual mapping and selection remap primitives (`72c1e64`).

Evidence files inspected directly in this checkout:

- `evidence/input-projection-boundary-matrix.md`
- `evidence/activation-design-freeze-checklist.md`
- `evidence/projection-controller-contract-matrix.md`
- `evidence/shadow-mapping-remap-matrix.md`

## Overall verdict

This is a disciplined transition from audit/design into implementation scaffolding. The key positive property is that implementation has begun without weakening the no-go posture: the runtime controller is real enough to coordinate future work, but cross-model commit remains deliberately unimplemented and production behavior is unchanged.

The series is technically coherent:

1. phase 99 defines input/IME/undo boundary behavior before epoch transition;
2. phase 100 freezes the minimum slice, exclusions, implementation order, and rollback model;
3. phase 101 implements a fail-closed controller boundary;
4. phase 102 implements deterministic mapping/remap primitives with explicit unsafe failures.

Activation remains correctly **NO-GO**. The repository now has a useful implementation runway, but not production rendering parity, real input transaction plumbing, or real accessibility user/AT evidence.

## Phase 99 — input/projection boundary preflight (`6971a6f`)

Evidence inspected: `evidence/input-projection-boundary-matrix.md`.

The boundary contract is correct. In particular:

- pending IME composition must not cross a projection epoch;
- activation may cancel pending composition, but must not synthesize a commit;
- already committed IME input is a finalized canonical transaction;
- paste/typing must finalize before the epoch boundary;
- typing coalescing and undo grouping must break at the boundary;
- undo/redo remain canonical inverse transactions, while visual restoration uses the active projection;
- unsafe selection remapping blocks epoch advance.

The matrix covers the important positive and negative cases. `ime-cross-prohibited` correctly leaves epoch `0->0`; injected unsafe selection remap likewise fails closed before commit.

Verdict: accepted. This is the right contract, but it remains simulation evidence rather than real production input integration.

## Phase 100 — activation design freeze (`f659662`)

Evidence inspected: `evidence/activation-design-freeze-checklist.md`.

The frozen design is appropriately narrow. Supported inputs are limited to root inline constructs and contiguous same-kind quote/list groups already covered by explicit-shadow evidence. Nested-list no-construct rows, mixed containers, lazy continuations, pathological resolver gaps, reference links/images, entities/autolinks/math/footnotes/HTML, and table UI are excluded.

The strongest part is the explicit rollback strategy: rollback is another atomic projectionEpoch transaction back to legacy projection, not byte undo and not a mixed/partial projection. That is the correct model.

The implementation ordering is also sound: controller, mapping/remap, atomic storage/attribution/accessibility, input boundary, replacement plumbing, disabled consumption, verification gate, then narrow activation. This avoids the renderer-only patch failure mode identified earlier.

Verdict: accepted. The document is candid that the design is implementable but evidence remains incomplete. The no-go decision is correct.

## Phase 101 — controller skeleton (`48be1d8`)

Evidence inspected: `evidence/projection-controller-contract-matrix.md`.

The controller contract is conservative and useful:

- default model is legacy (`1`) at epoch `0`;
- unsupported model validation/commit rejects `-113`;
- same-model no-op commit rejects `-114`;
- explicit-shadow validation succeeds but commit fails closed `-115`;
- rejected commits do not invalidate snapshots or alter production state;
- document edits still invalidate leases through revision change while leaving projection epoch unchanged.

This is exactly what a skeleton should do: provide a coordination point without pretending to implement the atomic transaction. The explicit boundary note that storage/attribution/accessibility are not implemented prevents overclaiming.

Verdict: accepted. No production regression is apparent from the contract evidence.

## Phase 102 — canonical/visual mapping primitives (`72c1e64`)

Evidence inspected: `evidence/shadow-mapping-remap-matrix.md`.

This is a high-value primitive because it distinguishes exact insertion-position mapping from lossy visual clamping. The critical cases are correct:

- idle hidden delimiter interior canonical `3` fails canonical→visual `-116`;
- reverse visual `2` fails `-117` because both sides of the hidden opening delimiter collapse there;
- a selection beginning at canonical `3` rejects as a whole rather than silently clamping ownership;
- expanded delimiter positions are visible and map exactly;
- mapping results must be discarded after projection epoch change.

This is the correct semantic foundation for activation. It avoids the dangerous failure mode where an impossible visual position is approximated into the wrong canonical ownership.

The one caveat is that these are byte-offset mappings. The matrix correctly states that platform UTF-16/grapheme conversion remains adapter responsibility. Activation must not treat byte mapping success as sufficient proof of macOS text-system correctness.

Verdict: accepted as a shadow primitive. Production adapter integration remains unproven.

## Cross-cutting assessment

The architecture is now much clearer than in earlier phases:

- canonical bytes remain independent of projection model;
- projection changes are epoch transactions;
- input transactions must finalize or cancel before epoch transitions;
- mapping is exact or fail-closed;
- undo remains canonical but selection restore is projection-dependent;
- rollback is a reverse projection transaction.

That is a coherent design. The main risk is no longer conceptual ambiguity; it is implementation complexity in the real macOS text/accessibility/input stack.

## Remaining activation blockers

Activation remains no-go until at least the following are true:

1. atomic storage/attribution/accessibility commit exists in the real controller;
2. production rendering parity passes for frozen slice rows;
3. paste/insertText/IME execute explicit replacement transaction plumbing with safe literal fallback;
4. real accessibility user/AT invocation evidence exists;
5. hit-testing/caret geometry and platform UTF-16/grapheme conversion are machine-tested;
6. rollback transaction is machine-tested in the real runtime;
7. unsupported inputs fail closed before epoch commit;
8. mixed/tree exclusions remain enforced.

## Recommendation

Proceed with phase 103 as assigned: transaction bundle dry-run for atomic storage/attribution/accessibility. Keep the controller fail-closed until the full bundle, input boundary, rollback, and accessibility evidence are all present.
