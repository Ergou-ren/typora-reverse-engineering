# Activation implementation design freeze / no-code gate (phase100)

This checklist freezes the first explicit-shadow activation design using only evidence already gathered. It is an audit/design artifact only: no production activation implementation is present.

## Go/no-go decision

**Decision: NO-GO.** The design is now specific enough to implement a narrow slice, but activation evidence is incomplete. In particular, production rendering parity does not exist, real input paths do not execute explicit structural replacement transactions, and real assistive-technology invocation evidence is missing. These are correctness/accessibility blockers, not polish items.

## Frozen minimum activation slice

Supported only when all gates pass:

1. Root paragraph inline strong/emphasis/code rows already covered by production and explicit-shadow.
2. Contiguous same-kind quote/list continuation groups discovered by explicit-shadow, including LF/CRLF and Unicode text.
3. Nested quote baseline rows already represented in the shadow matrix.
4. Exact structural editing only through a valid one-shot explicit intent lease; literal-visible editing remains default.

Exclusions and documented deviations:

- nested-list rows that currently discover no construct
- mixed quote/list nesting and multi-paragraph container payloads
- lazy continuations and scanner tree-frame cases requiring mixed tree planner
- pathological delimiter shapes without oracle coverage
- reference links/images
- entities/autolinks/inline math/footnotes/HTML
- table UI

Unsupported input must fail closed before projection epoch commit; it must not partially activate or silently fall back after committing visible state.

## Frozen atomic projectionEpoch transaction invariants

One activation transaction must atomically commit or reject as a whole:

- canonical document bytes and document revision remain independent of projection model changes
- projection model epoch advances exactly once on commit
- visual text storage is replaced coherently
- attribution/projection spans come from the same epoch
- canonical/visual mapping switches with the same epoch
- canonical-backed selection is remapped once into the new projection
- hit-testing and caret geometry derived from the old projection are invalidated
- accessibility text/ranges are invalidated/recomputed from the new storage and selection mapping
- old snapshot leases become stale (`-110`) and old intent leases invalid (`-112`); new leases may be acquired after commit
- pending IME composition cannot cross the boundary; cancel before commit or fail closed
- paste/typing are finalized before the boundary; typing coalescing and undo grouping break there
- undo/redo inverse transactions remain canonical but selection restoration must remap through the active projection
- layout/glyph metrics may lazily recompute only after the atomic state commit

Partial activation is forbidden because divergent visual text, attribution, mapping, geometry, hit-testing, or accessibility can select/edit incorrect canonical bytes or expose hidden delimiters.

## Prerequisite evidence status

| prerequisite | state | evidence/gap |
|---|---|---|
| source-covering projection model | prototype-only | explicit-shadow exists in parallel; not production |
| narrow resolver oracle rows | done for frozen rows | micromark/CommonMark oracle matrix; broader pathological coverage missing |
| crossing delimiter interpretation | done for representative rows | correct nested tree classification; broader shapes excluded |
| segmented construct/ownership sidecar | prototype-only | shadow-only FFI and planner evidence |
| explicit structural intent representation | prototype-only | one-shot FFI lease enforcement machine-tested |
| keyboard entry acquisition | prototype-only | probe keyboard path acquires/consumes real lease |
| accessibility action object | prototype-only | custom action exposed; direct handler is not AT evidence |
| real accessibility user/AT invocation | missing | hard blocker; manual/AT verification required |
| paste/IME operation metadata | prototype-only | flavor/provenance visible, parallel shadow evaluation only |
| real input explicit replacement transaction | missing | paste/insertText/IME do not execute segmented transaction |
| provenance/intent default fail-closed | done in shadow FFI | unknown/default `-108`; literal does not own hidden delimiters |
| projection epoch coherence token | done in shadow contract | revision/caret/epoch lease matrix |
| atomic commit simulation | prototype-only | observer sees before or coherent after; no partial state |
| input boundary simulation | prototype-only | IME/paste/typing/undo matrix defined and tested |
| production rendering parity | missing | legacy projection mismatch diagnosed; no actual switch/fix |
| nested-list support | excluded | currently no construct; not minimum slice |
| mixed container/tree planner | excluded | requires future scanner/tree planner |
| reference links/images | excluded | explicitly out of scope |
| entities/autolinks/math/footnotes/HTML | excluded | explicitly out of scope |
| table UI | excluded | explicitly out of scope |

## First implementation slice order

The first implementation must proceed in this order, with each step independently testable but user-facing activation disabled until the final gate:

1. **Projection epoch runtime controller**: real projection model state, commit/reject API, epoch monotonicity, lease invalidation integration. Initially no behavior change.
2. **Canonical/visual mapping + selection remap**: implement deterministic canonical-backed selection remapping and unsafe-remap failure result.
3. **Atomic storage/attribution/accessibility commit**: replace visual storage and attribution in one runloop/UI transaction; invalidate geometry/hit-testing/accessibility coherently.
4. **Input boundary controller**: cancel/fail-close pending IME composition, finalize paste/typing, break typing coalescing and undo grouping at epoch boundaries.
5. **Explicit replacement transaction plumbing**: thread paste/insertText/IME operation metadata into the segmented replacement transaction while retaining literal-visible fallback.
6. **Production explicit-shadow consumption behind disabled activation gate**: consume explicit-shadow projection through the atomic controller for the frozen supported inputs only; no user-visible enablement.
7. **Verification gate**: run semantic attribution, geometry, hit-testing, accessibility text/range, undo/IME/paste matrices; perform manual or real AT accessibility verification.
8. **Enable narrow activation only after go decision**: enable root inline constructs plus supported same-kind quote/list groups; all exclusions remain fail-closed.

## Rollback strategy

Because activation does not mutate canonical bytes, rollback is a second atomic projection epoch transaction back to the legacy projection model, not a byte undo. Rollback must use the same invariants: no pending composition, finalized input, broken coalescing, lease invalidation, selection remap, accessibility/hit-testing invalidation. If rollback preparation fails, the system remains in the current coherent epoch and disables further activation; it must not enter a mixed projection state.

Development rollback remains normal git revert, but runtime rollback must not depend on process restart or document reload. Feature flags may disable new activation paths, yet flags must select whole projection models, never individual renderer/accessibility pieces.

## Final gate checklist

Activation may change from no-go only when every item below is true:

- [ ] production visual text and attribution match explicit-shadow semantics for every frozen slice row
- [ ] hit-testing/caret geometry and canonical/visual mapping machine tests pass across LF/CRLF/Unicode rows
- [ ] accessibility text/ranges expose the same projection and selection as the surface
- [ ] pending IME, paste, typing, undo/redo boundary tests pass
- [ ] paste/insertText/IME use explicit replacement transaction plumbing with safe literal fallback
- [ ] structural intent is available through keyboard and accessibility entries with trustworthy user evidence
- [ ] old/new snapshot and intent leases invalidate/validate exactly at epoch boundaries
- [ ] unsupported inputs fail closed before epoch commit
- [ ] rollback transaction is machine-tested
- [ ] no partial activation or renderer-only patch is present
