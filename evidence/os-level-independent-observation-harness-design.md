# OS-level independent observation harness design (phase200)

Scope: design only. No positive value inquiry, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Candidate observation layers and evidence strength

| mechanism | what it can observe | independence / strength | verdict |
|---|---|---|---|
| independent helper stdout/exit artifact | client-side requests it chose to make, AX errors, lookup result, counts | independent process but still client self-report; cannot prove what target actually received or delivery ordering | corroborating evidence, not OS-level proof |
| target-side immutable logs | target method entry/result/epoch/state/thread/reentrancy | necessary target evidence, but target self-report | corroborating evidence, not OS-level proof |
| `os_log` / signposts emitted by helper or target | ordering of events intentionally emitted by those processes | same-process self-report even if stored in unified log | not independent OS proof |
| macOS unified log stream | only messages/subsystems processes choose to emit, plus limited system diagnostics | system transport is external, content remains self-report; no public guarantee AX attribute requests are logged | insufficient |
| DTrace/Instruments | potentially function probes if symbols/probes exist and SIP/permissions allow | fragile, privileged, not a supported public AX request trace; not portable CI evidence | blocked/impractical for fixture gate |
| Endpoint Security | process/file/security events, not accessibility attribute request semantics | requires entitlement/system extension and does not model AX delivery ordering | unavailable/wrong layer |
| accessibility inspector / manual UI | human-observable state | not machine-independent artifact and not exact ordering proof | insufficient |
| hypothetical private AX server tracing | could observe server mediation if present | private/undocumented/unavailable | prohibited as production or gate dependency |

## Evidence classes

1. **OS-independent proof**: would require an external OS/server-side trace of exact attribute request, target delivery, response ordering, cache behavior, and observer/AT receipt. No supported generally available macOS mechanism was identified for this fixture.
2. **Cross-process corroboration**: independent helper artifact plus target immutable logs can show consistent evidence and fail-closed controls, but both planes can omit or misreport events.
3. **Fixture comparator evidence**: proves fixture rules reject malformed sequences; proves nothing about real AppKit behavior.
4. **Unavailable by design**: AT receipt and observer closure cannot be inferred from any successful lookup/inquiry; they require separate real AT/client observation.

## Observable boundary

| event | currently observable | evidence class |
|---|---|---|
| helper initiated lookup/unsupported negative attribute | yes, helper artifact | client self-report |
| target received unsupported attribute/action | yes, target immutable log | target self-report |
| cross-plane consistency between helper and target | yes, comparator can compare hashes/sequence fields | corroborating evidence |
| exact OS mediation/delivery ordering | no supported mechanism identified | **unavailable** |
| AppKit cache behavior/invalidation | no supported external mechanism identified | **unavailable** |
| async callback ordering inside AppKit | no supported external mechanism identified | **unavailable** |
| real AT receipt/observer closure | no; not implied by accessibility API use | **unavailable/separate gate** |

## Frozen artifact schema

Each negative/positive execution artifact, if execution is ever reopened, must be immutable and contain:

```json
{
  "schema": "observation-harness-v1",
  "runHash": "opaque-hex",
  "epoch": 0,
  "helper": {
    "pid": 0,
    "permissionState": "trusted|untrusted-or-denied|unknown",
    "requestedAttributes": [],
    "axErrorTaxonomy": "none|...",
    "clientEventSeq": [],
    "artifactHash": "hex"
  },
  "target": {
    "eventCursorBefore": 0,
    "eventCursorAfter": 0,
    "events": [],
    "artifactHash": "hex"
  },
  "comparator": {
    "orderingKey": "seq,epoch,transitionState",
    "cacheResult": "pass|hard-fail|not-applicable",
    "asyncResult": "pass|hard-fail|not-applicable"
  },
  "evidenceClass": "cross-process-corroboration|fixture-only|os-independent",
  "limits": [],
  "verdict": "pass|hard-fail|insufficient-evidence"
}
```

## Stop conditions

Stop and hard-fail on unknown provenance, missing artifact/hash, cursor mismatch, duplicate target, stale/wrong epoch, hierarchy bypass, mixed visible state, ordering ambiguity, unsupported mutation, target/helper inconsistency, missing invalidation, any positive value inquiry before review approval, or any claim that corroboration is OS-level proof.

## Minimum substitute evidence

Because supported OS-level tracing is unavailable/blocked, the minimum acceptable substitute before any future single positive inquiry is cross-process corroboration: independent helper artifact + target immutable logs + runtime negative controls + cache/async runtime instrumentation + immutable comparator output, all explicitly labeled `cross-process-corroboration`, never `os-independent`. This remains weaker than OS-level proof.
