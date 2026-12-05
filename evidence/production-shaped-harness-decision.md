# Production-shaped real-window harness go/no-go decision (phase122)

Decision: **conditional GO for a DEBUG-only production-shaped real-window harness; NO-GO for production integration or activation.**

This permits a harness that reproduces production-like window/focus/input/display-loop conditions in a separate probe-created document/window. It does not permit adding production call sites, user-visible feature flags, release behavior, or activation.

## Difference from isolated surface spike

| dimension | isolated surface spike | production-shaped harness新增风险 |
|---|---|---|
| window lifecycle | probe-owned simple surface, often not key/visible | real window ordering, first responder, resize/display loop |
| input | no real user/IME/paste/undo client | synthetic or controlled input can exercise real input paths |
| accessibility | no external AT client | posting and reads may occur while focus changes; receipt still unproven |
| document lifecycle | isolated document object only | open/save/revert/close interactions can interleave transitions |
| display loop | synchronous forced layout | asynchronous layout/display invalidation may expose ordering bugs |

## Harness boundary

Allowed only if all conditions hold:

1. DEBUG/compile-time probe gate; no release path.
2. Harness creates its own `MarkdownDocument`/window/surface; it does not reuse or modify the visible production fixture instance.
3. Production call sites remain 0; no production feature flag or activation behavior.
4. Inputs are scripted/synthetic and explicitly controlled; no uncontrolled user typing during transition windows.
5. IME/paste/typing/undo tests must finalize or cancel before transition and machine-check boundary state.
6. Accessibility reads may be exercised through API-level harness paths, but no claim of real AT/user receipt.
7. Display/layout loop is allowed to run, but assertions must distinguish coherent before/after snapshots from partial/mixed state.
8. Rollback is closing/removing the harness document/window plus reverting harness code; no runtime rollback claim.
9. Fail-closed if focus, input, document lifecycle, or display-loop control cannot be established.

## Controlled variables and fail-closed behavior

| variable | harness control | if not controllable |
|---|---|---|
| focus/first responder | set before transition; monitor during/after | mark focus-interleaving evidence gap; no production inference |
| typing/paste/IME | scripted and boundary-finalized/canceled | fail-closed transition validation |
| undo/coalescing | finalize/break before transition | fail-closed |
| accessibility reads | API-level controlled reads only | document unsafe/unknown; no AT claim |
| layout/display loop | allow runloop but compare coherent snapshots | block or mark partial-observation risk |
| open/save/revert/close | serialize before/after transition | fail-closed or evidence gap |

## Success criteria

- real window/document harness executes controlled scenarios without production behavior change
- observer/read matrix shows only complete before/after states for mediated paths
- callbacks/notifications are recorded with ordering/token evidence
- reject/failure paths produce no partial commit or misleading notification
- input/undo/IME/paste/document lifecycle interactions are explicitly classified
- all uncontrollable paths are marked evidence gaps rather than assumed safe

## Evidence boundaries that must not be claimed

- no global observer suppression
- no real assistive-technology/user accessibility support
- no production rendering parity
- no production integration readiness solely from harness success
- no runtime rollback across projection epochs
