# Atomic-transition spike architectural decision (phase149)

Decision-only phase. No production integration, activation, structural replacement, or new transition execution is claimed.

## Hard architectural blockers carried from phase148

- direct internal storage access can observe begun mutation;
- direct internal layout manager access is unowned;
- direct hit testing bypasses mediated hit facade;
- accessibility custom reads/actions are ungated;
- layout callbacks have no exhaustive versioned owner;
- non-gate storage delegates can process immediately;
- notification posting outside the controlled wrapper remains possible.

## Route comparison

| route | exhaustive machine closure | cost | production pollution risk | rollback boundary | future adapter value | verdict |
|---|---|---|---|---|---|---|
| A. rebuild controlled harness around single mediated facade | possible in principle: all reads/callback processing/notifications owned or fail-closed | high but bounded in DEBUG spike | low if compile-time DEBUG-only and never called by production | facade can stage/rollback before publishing after-state | high: validates adapter ownership model needed by native integration | **selected** |
| B. runtime guard + ownership inventory on current harness | weak: can detect some violations but cannot prove unknown direct access/delegates impossible | medium | low | detection is not atomic prevention | medium-low | rejected as proof route |
| C. stop atomic spike and pivot | avoids sunk cost, but yields no atomic-transition evidence | low | none | no claim possible | low for atomic adapter validation | fallback if A minimal slice fails |

## Decision

Choose **A**, with an explicit hard-stop condition: if the minimal slice cannot make unmediated observer access impossible or fail-closed, the atomic-transition spike remains hard-blocked; do not lower standards or substitute rollback-only evidence.

## Frozen exact next minimal implementation slice

1. introduce a DEBUG-only `ControlledTransitionFacade` object owning storage text/attribution application, selection reads, layout/hit reads, accessibility reads, callback processing, and notification queueing for the controlled transition probe;
2. move controlled transition mutation execution behind that facade; direct mutation helpers may exist only inside the facade;
3. active transition state must make external/facade reads return complete-before, complete-after, or explicit fail-closed;
4. callback firing may occur, but processing must be deferred by the facade; non-facade delegates are forbidden in controlled rows and counted as violations;
5. notifications may only be flushed once after commit; failure discards the queue before any actual post;
6. machine audit must enumerate all probe entry points and prove no unmediated path was invoked; unknown paths mean hard fail.

Production call sites must remain zero and production behavior unchanged.
