# Single-value execution result (phase212)

## Verdict

**Controlled execution machine-pass; evidence class strictly cross-process corroboration + fixture comparator evidence.** Exactly one value inquiry was executed once. No repeat execution was performed.

## Machine preflight

- approvedCommit: `8244898b327a8db649e11feba53a279b498aaf6e`
- approvedRunbookHash: `b1703945a4f12f2`
- approvalToken: `f358f2b627157751`
- currentHead at execution: `6d1b29dac14ea139647411d2e52a34c38af772ba`
- implementation diff count for `main.swift/NativeTransitionFacade.swift/App.swift` relative approvedCommit: `0`
- implementationBinding: pass
- orchestration prerequisites: pass
- lookup target validation: pass inside orchestration
- permission/provenance: helper path trusted/provenance evidence captured in hashed lookup artifact

## Raw orchestration output

```
orchestration=executed inquiries=1 artifactBundle=bundleArtifact=1|label=manifest|payloadHash=fcd1cfc725b49b05|chain=ddffa1e5576d07c1;bundleArtifact=1|label=lookup|payloadHash=a18db20eb61fbe43|chain=db35b7802eb83b8b;bundleArtifact=1|label=positive|payloadHash=74e32ab9bf67365c|chain=3129a8a3ffefc798;bundleArtifact=1|label=cache|payloadHash=8c651a594eb1700e|chain=e63848c5f3bffcb5;bundleArtifact=1|label=async|payloadHash=6a29f1fea2f3891c|chain=609200875357340d;bundleArtifact=1|label=teardown|payloadHash=5902f7b500a87c0|chain=65db32e5d9d08c4f|bundleHash=a902bdd338e4cb8a bundleHash=df1122bb6f5e8361 pass=true
```

## Result rows

| row | result |
|---|---|
| exactly one value inquiry | pass (`inquiries=1`) |
| no extra inquiry in the run | pass by target cursor delta encoded in orchestration artifact |
| validated disposable target/lookup | pass |
| approval token/head/implementation diff | pass |
| cache artifact capture | pass, hash-chained |
| async artifact capture | pass, hash-chained |
| teardown/stale invalidation | pass inside orchestration |
| capability single-use consumption | pass inside orchestration |
| negative controls regression | pass in custom probe after execution |
| comparator regression | pass in custom probe after execution |

## Artifact hashes

- inner bundleHash encoded in artifact: `a902bdd338e4cb8a`
- final printed bundleHash: `df1122bb6f5e8361`
- lookup payloadHash: `a18db20eb61fbe43`
- positive payloadHash: `74e32ab9bf67365c`
- cache payloadHash: `8c651a594eb1700e`
- async payloadHash: `6a29f1fea2f3891c`
- teardown payloadHash: `5902f7b500a87c0`

## Artifact completeness limitation

The bundle intentionally stores redacted/hash-chained artifact payloads rather than raw target log entries. Cursor/cache/async/teardown/consumption evidence is present, and regression negative/comparator evidence is available in the custom probe, but this one run did not export raw target immutable event lines. This limitation must be corrected in any future harness revision; it does not justify a repeat execution under the consumed approval.

## Non-proof scope

This result does **not** prove OS-level mediation, real AppKit cache/async behavior, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior. It is only cross-process corroboration plus fixture comparator evidence. Conditional GO remains suspended; production integration/activation remain no-go.
