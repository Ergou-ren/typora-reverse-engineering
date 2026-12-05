# Explicit-shadow projection consumption switch preflight (phase96)

Machine dry-run evidence from custom probe scenario `projection-switch-preflight-dry-run`. No production projection was switched and no user-visible behavior changed.

## Atomic boundary inventory

| subsystem | switch requirement | atomicity classification |
|---|---|---|
| canonical document source/revision | canonical bytes remain unchanged; projection switch must not look like an edit | input invariant, atomic baseline |
| projection model epoch | must increment/change when the projection model changes; document revision alone is insufficient | atomic commit input |
| caret state | caret canonical byte state must be captured with the projection epoch | atomic commit input |
| visual text storage | replace/reconcile storage using the new projection in the same UI transaction | atomic |
| attribution spans | strong/emphasis/code/marker roles must come from the same projection as visual text | atomic |
| canonical/visual mapping | all mapping queries must use the same projection epoch as storage | atomic |
| selection anchor/active | retain canonical-backed endpoints and remap once after projection replacement | atomic remap |
| hit-testing/caret geometry | invalidate geometry derived from old visual text before accepting input | atomic invalidation; layout may recompute lazily afterward |
| accessibility text/ranges | must expose the same new storage and selection mapping; no stale hidden-delimiter text | atomic invalidation/update |
| undo/redo | canonical inverse transactions remain valid; visual restoration must use canonical snapshots, not stale visual offsets | transaction-compatible, requires remap |
| snapshot/intent leases | document revision alone does not cover a model-only switch; leases need projection model epoch or explicit invalidation | hard boundary requirement |
| IME composition | canonical composition range survives, but virtual marked visual position must remap or composition must fail closed | atomic/fail-closed boundary |
| paste/input pending state | pending typing coalescing and paste metadata must finalize or be associated with the pre-switch epoch | boundary requirement |
| layout/glyph metrics | may recompute lazily after the atomic storage/mapping commit | lazy allowed |

Partial switching is dangerous because text bytes, attribution, hit-testing, accessibility, and canonical/visual mapping would describe different projections. That can select or edit the wrong canonical bytes, expose hidden delimiters to accessibility, or restore stale visual selections.

## Dry-run matrix

| row | machine evidence |
|---|---|
| `root-strong-idle` | `root-strong-idle legacyUTF8=4 shadowUTF8=4 hiddenByteDelta=0 legacySpans=3 shadowSpans=3 shadowRecomputeSpans=3 legacyStrong=3 shadowStrong=3 constructs=1 coordinateImpact=false canonicalStable=true canonicalSelectionStable=true snapshotBefore=3 snapshotAfter=3 snapshotModelEpochCovered=no snapshotModelEpochRequired=yes atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility lazy=relayout-only partialSwitchDanger=coordinate-attribution-accessibility-divergence` |
| `quote-lf-idle` | `quote-lf-idle legacyUTF8=11 shadowUTF8=7 hiddenByteDelta=4 legacySpans=5 shadowSpans=7 shadowRecomputeSpans=7 legacyStrong=0 shadowStrong=4 constructs=1 coordinateImpact=true canonicalStable=true canonicalSelectionStable=true snapshotBefore=7 snapshotAfter=7 snapshotModelEpochCovered=no snapshotModelEpochRequired=yes atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility lazy=relayout-only partialSwitchDanger=coordinate-attribution-accessibility-divergence` |
| `quote-lf-expanded` | `quote-lf-expanded legacyUTF8=11 shadowUTF8=11 hiddenByteDelta=0 legacySpans=5 shadowSpans=7 shadowRecomputeSpans=7 legacyStrong=0 shadowStrong=4 constructs=1 coordinateImpact=true canonicalStable=true canonicalSelectionStable=true snapshotBefore=7 snapshotAfter=7 snapshotModelEpochCovered=no snapshotModelEpochRequired=yes atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility lazy=relayout-only partialSwitchDanger=coordinate-attribution-accessibility-divergence` |
| `quote-crlf-expanded` | `quote-crlf-expanded legacyUTF8=12 shadowUTF8=12 hiddenByteDelta=0 legacySpans=5 shadowSpans=7 shadowRecomputeSpans=7 legacyStrong=0 shadowStrong=4 constructs=1 coordinateImpact=true canonicalStable=true canonicalSelectionStable=true snapshotBefore=7 snapshotAfter=7 snapshotModelEpochCovered=no snapshotModelEpochRequired=yes atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility lazy=relayout-only partialSwitchDanger=coordinate-attribution-accessibility-divergence` |
| `quote-unicode-expanded` | `quote-unicode-expanded legacyUTF8=15 shadowUTF8=15 hiddenByteDelta=0 legacySpans=5 shadowSpans=7 shadowRecomputeSpans=7 legacyStrong=0 shadowStrong=4 constructs=1 coordinateImpact=true canonicalStable=true canonicalSelectionStable=true snapshotBefore=7 snapshotAfter=7 snapshotModelEpochCovered=no snapshotModelEpochRequired=yes atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility lazy=relayout-only partialSwitchDanger=coordinate-attribution-accessibility-divergence` |
| `nested-quote-expanded` | `nested-quote-expanded legacyUTF8=15 shadowUTF8=15 hiddenByteDelta=0 legacySpans=7 shadowSpans=9 shadowRecomputeSpans=9 legacyStrong=0 shadowStrong=4 constructs=1 coordinateImpact=true canonicalStable=true canonicalSelectionStable=true snapshotBefore=9 snapshotAfter=9 snapshotModelEpochCovered=no snapshotModelEpochRequired=yes atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility lazy=relayout-only partialSwitchDanger=coordinate-attribution-accessibility-divergence` |
| `list-lf-expanded` | `list-lf-expanded legacyUTF8=11 shadowUTF8=11 hiddenByteDelta=0 legacySpans=5 shadowSpans=7 shadowRecomputeSpans=7 legacyStrong=0 shadowStrong=4 constructs=1 coordinateImpact=true canonicalStable=true canonicalSelectionStable=true snapshotBefore=7 snapshotAfter=7 snapshotModelEpochCovered=no snapshotModelEpochRequired=yes atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility lazy=relayout-only partialSwitchDanger=coordinate-attribution-accessibility-divergence` |
| `nested-list-excluded` | `nested-list-excluded legacyUTF8=15 shadowUTF8=15 hiddenByteDelta=0 legacySpans=5 shadowSpans=5 shadowRecomputeSpans=5 legacyStrong=0 shadowStrong=0 constructs=0 coordinateImpact=false canonicalStable=true canonicalSelectionStable=true snapshotBefore=5 snapshotAfter=5 snapshotModelEpochCovered=no snapshotModelEpochRequired=yes atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility lazy=relayout-only partialSwitchDanger=coordinate-attribution-accessibility-divergence` |

## Dry-run interpretation

`root-strong-idle` already agrees between legacy and explicit-shadow, but crossline quote/list rows do not: legacy emits no strong roles while explicit-shadow discovers constructs and changes span topology. Idle quote LF hides four delimiter bytes (`hiddenByteDelta=4`); expanded rows keep byte count equal but still change span topology and attribution. Every row shows `snapshotBefore == snapshotAfter` even while alternate projection outputs are being considered, with `snapshotModelEpochCovered=no`: the current snapshot lease tracks document revision/caret only and would not invalidate across a model-only projection switch. A projection model epoch is therefore required before activation.

## Minimum activation vertical slice

Supported candidates for the first slice: root paragraph inline constructs already covered by production, plus contiguous same-kind quote/list continuation groups that explicit-shadow already discovers, including LF/CRLF and Unicode text, with nested quote as evidenced baseline. Exclusions remain: nested list rows that currently produce no construct, mixed quote/list nesting, multi-paragraph container payloads, lazy continuations, reference links/images, entities/autolinks/inline math/footnotes/HTML, table UI, and any pathological delimiter shapes without oracle coverage.

Activation must be one coordinated projectionEpoch commit; renderer-only patches are prohibited.
