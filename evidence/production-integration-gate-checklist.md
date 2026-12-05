# Production integration gate checklist (phase119)

Status: architecture design freeze/audit only. No implementation, activation, production feature integration, or AT-support claim.

## Production differences not covered by isolated spike evidence

| production dimension | isolated spike limitation | integration consequence |
|---|---|---|
| visible surface lifecycle | isolated instance has no window lifecycle, first responder churn, live resize/display loop | lifecycle events must not interleave partial transition state |
| real focus/selection | no user focus or selection restoration pressure | focus/selection reads and writes need mediation/versioning |
| input clients | no real typing, paste, IME, undo interaction | input boundary must block/finalize before transition and break undo/coalescing |
| undo manager | no real undo registration across transition | canonical inverse transactions and selection restoration must remain coherent |
| external accessibility clients | no real AT client or notification receipt | synchronous reads need versioned snapshots/blocking; notification receipt remains unproven |
| layout/display loop | isolated layout forced synchronously | production runloop display/layout can interleave callbacks/reads |
| app document lifecycle | no open/save/revert/shared document ownership | document revision/epoch and persistence must not diverge |

## Required integration gate

Every production path must be classified as one of:

- **mediated**: routed through a version-aware provider/controller
- **blocked**: prevented while transition preparation/commit is active
- **versioned**: returns either a complete pre-commit or post-commit value based on token/epoch
- **documented unsafe**: explicitly unsupported and therefore activation-blocking

No unclassified path may exist before production-disabled execution.

### Checklist by path

| path | required gate before production-disabled spike |
|---|---|
| accessibility value/selection/line/custom actions | mediated/versioned synchronous reads; post-commit notifications only after coherent state |
| layout geometry/usedRect/ensureLayout/glyph queries | blocked or versioned; no partial response |
| caret geometry/focused element | versioned reads; notification only after commit; focus boundary defined |
| hit testing | derived only from coherent layout/version; no mixed storage/layout pair |
| storage delegates/layout delegates | callbacks may fire but their work must be version-deferred; no claim of suppression |
| paste/typing/IME | finalized/canceled and boundary-ready before transition; no automatic IME commit |
| undo grouping/coalescing | broken at boundary; canonical inverse transaction validity machine-checked |
| open/save/revert/document revision | blocked or serialized against transition |
| notifications | post only after complete success; reject/failure sends no misleading post-commit notification |
| rendering/display invalidation | ordered after complete storage/attribution/accessibility state |
| rollback | compile-time removal plus deterministic disabled-state behavior; runtime rollback only if separately designed/proven |

## Rollout and build boundary

1. DEBUG-only isolated execution spike — already limited to probe-created instances.
2. DEBUG-only production-shaped harness with real window/focus/input lifecycle but still no user-visible enablement.
3. Compile-time-disabled production integration code behind explicit feature gate, with zero call sites in release.
4. Production-disabled execution spike only after all gate rows are classified and machine-tested.
5. Any user-visible activation requires a separate activation gate, real AT/user evidence, input evidence, rendering parity, and rollback evidence.

Release builds must contain no activation path and no implicit behavior change. Debug instrumentation must not alter semantics.

## Evidence required for first production-disabled execution spike

- inventory proving every read/callback/input/notification path is mediated, blocked, versioned, or documented unsafe
- real-window production-shaped harness results for focus/selection/layout/display-loop interleavings
- IME/paste/typing/undo boundary matrix on real input paths
- real AT/client evidence or an explicit unsupported gate for accessibility activation
- rollback/revert plan tested without partial state
- rendering parity evidence comparing legacy and explicit-shadow output
- no production call sites in release builds and no user-visible feature flag

## Decision impact

The isolated spike is useful feasibility evidence but insufficient for production integration. Production activation remains no-go until every gate row is satisfied.
