# Caller mediation decision matrix (phase125)

Decision: **conditional GO for a DEBUG-only caller-mediation spike; NO-GO for production integration or activation.**

The spike may prototype mediation wrappers/gates inside the production-shaped harness only. It must not add production call sites or claim that platform callers outside the mediation boundary are safe.

## Family decisions

| caller family | strategy | technical route | bypass closure | spike decision |
|---|---|---|---|---|
| accessibility synchronous reads | versioned precommit snapshot or blocked unsupported | override accessibility methods and route through provider | closable only if every AX read path is enumerated/overridden; unknown paths fail closed | conditional GO |
| layout queries | blocked/versioned snapshot | internal layout facade around usedRect/glyph/ensureLayout; external direct access prohibited | closable internally only if layoutManager never escapes | conditional GO |
| hit testing | versioned coherent layout snapshot | route characterIndex/caret/hit helpers through facade | closable if no direct layoutManager use remains | conditional GO |
| storage callbacks | version-defer processing | delegate wrapper records token and defers work | cannot suppress callback firing; bypass delegates impossible if wrapper owns delegate | conditional GO with no-suppression claim |
| layout callbacks | version-defer processing | delegate wrapper/facade | cannot suppress callback firing | conditional GO with no-suppression claim |
| typing/paste/IME input | explicit gate/boundary controller | block during transition; finalize/cancel before validation | closable for surface methods if all entry points funnel through overrides | conditional GO |
| undo/redo | explicit gate + canonical inverse validation | undo boundary controller breaks coalescing and validates revision/epoch | external menu/key paths must funnel through same methods | conditional GO |
| document lifecycle | serialize/block | document-boundary gate for open/save/revert/close | not yet proven because NSDocument/menu flow is external | needs platform spike |
| accessibility notifications | post-commit only | notification controller with token ordering | posting receipt unprovable; no AT-support claim | conditional GO, evidence-limited |
| display loop | post-commit invalidation ordering | render controller/facade | asynchronous platform behavior not fully controllable | needs platform spike |

## Minimum caller-mediation spike boundary

Allowed only in DEBUG-only production-shaped harness:

1. no production call sites, no release path, no user-visible feature flag
2. harness-owned document/window/surface only
3. implement wrappers/facades as probe-local or compile-time-disabled spike code
4. machine inventory before/after proving no direct unmediated use inside the harness
5. every unreachable/unknown path is classified documented unsafe or evidence gap, not assumed safe
6. rollback is closing/removing harness plus reverting spike code

## Required evidence before any production integration

- complete method-level mediation coverage for accessibility/layout/hit/input/undo paths
- proof that layoutManager/storage delegates cannot be replaced or bypassed during transition
- real-window input/focus/display-loop interleaving matrix
- document lifecycle platform probe for open/save/revert/close/menu flows
- real AT/client evidence or explicit unsupported accessibility activation gate
- rendering parity and real input transaction execution evidence

## Hard rule

If bypass callers cannot be closed for a family, that family remains activation-blocking. Isolated or harness success must not be extrapolated to production safety.
