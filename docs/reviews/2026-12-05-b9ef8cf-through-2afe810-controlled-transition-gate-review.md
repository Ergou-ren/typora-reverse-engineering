# Review: controlled transition gate and audit, phases 135–137

Reviewed commits: `b9ef8cf` through `2afe810` (phases 135–137).
Review date: 2026-12-05.

## Scope

Covers the production-disabled final gate (`b9ef8cf`), the controlled projection transition spike (`80e10de`), and its independent audit (`2afe810`).

Evidence inspected directly:

- `evidence/production-disabled-final-gate.md`
- `evidence/controlled-projection-transition-matrix.md`
- `evidence/controlled-transition-audit-matrix.md`

## Overall verdict

Phase 135 created a reasonable conditional gate for a narrow controlled-harness transition experiment. Phase 136 produced useful first execution scaffolding. Phase 137 then correctly invalidated any stronger interpretation of phase 136: the evidence has serious false-positive risk and is not sufficient atomic-transition evidence.

The correct current state is therefore:

- controlled transition scaffolding exists;
- conditional GO for further evidence-bearing controlled spikes is suspended;
- production integration is still no-go;
- activation is still no-go.

The phase 137 audit materially improved project discipline because it rejected self-certifying matrix fields and identified exact machine-evidence gaps.

## Phase 135 — final gate (`b9ef8cf`)

The gate is mostly sound:

- it defines `productionDisabledReady` narrowly as controlled DEBUG harness readiness;
- it forbids production integration, release paths, user-visible flags, and structural replacement;
- it bounds rollback to close/remove harness plus revert;
- it lists remaining activation evidence gaps.

One concern remains: “conditional GO” can be operationally useful but is inherently weak evidence when the target surface is already rendered from the projection under test. Phase 137 confirms this risk was real, not theoretical.

Verdict: accepted as a gate design, with the caveat that GO conditions must include independent exact comparison evidence, not merely caller mediation readiness.

## Phase 136 — controlled projection transition spike (`80e10de`)

The matrix reports coherent before/after state, no partial transitions, post-commit notifications only on success, and no misleading notifications on reject/failure. Those are useful scaffold properties.

However, the evidence is too coarse and partly self-certifying:

- `storageAttributionCoherent=true` does not prove exact span parity;
- `mappingSelectionLease=exact-or-fail-closed` is a claim, not machine evidence;
- success rows may be no-op because target and surface derive from the same projection;
- reject/failure mostly represent non-execution rather than injected failure after preparation.

Verdict: useful scaffolding only; not accepted as atomic-transition evidence.

## Phase 137 — independent audit (`2afe810`)

The audit is technically strong and appropriately severe. It identifies high-severity gaps in visual storage/projection parity, attribution parity, canonical/visual mapping, selection remap, lease invalidation, and failure injection.

Most importantly, it explicitly downgrades phase 136 from transition evidence to scaffolding and suspends conditional GO until minimum fix slices are complete. This is the correct engineering decision.

Verdict: accepted.

## Required fix sequence

The minimum slices should proceed in this order:

1. exact visual storage/attribution comparison against explicit-shadow expected spans;
2. machine canonical/visual mapping assertions, including hidden interiors, reverse ambiguity, UTF-16/grapheme boundaries;
3. selection remap matrix for caret/forward/backward/expanded plus reject/failure invariance;
4. end-to-end lease invalidation after epoch advance;
5. injected failure after preparation, with all side effects absent;
6. comprehensive post-commit read/notification ordering matrix.

## Risk assessment

The largest current risk is false confidence from machine-readable matrices that assert intended properties without independently measuring them. Future matrices should include concrete expected values or independently generated fixtures wherever possible.

The second risk is conflating controlled harness readiness with production integration readiness. The evidence documents correctly reject this, but the terminology should remain tightly qualified.

## Recommendation

Proceed with phase 138 exact visual storage/attribution comparison. Do not resume broad conditional GO claims until all high-severity audit gaps are closed and independently re-reviewed.
