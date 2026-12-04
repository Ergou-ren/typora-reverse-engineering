# Controlled harness versioned mediation gate matrix (phase146)

Purpose: test a DEBUG controlled-harness mediation gate for the phase145 observer/notification hard blocker. This is a harness gate prototype, not production integration or activation.

| row | reads during begun mutation | callback firing/processing | notification failure boundary | rollback | gate verdict |
|---|---|---|---|---|---|
| LF `> **a**` | accessibility/selection/line/layout return complete-before snapshot; hit testing explicitly fails closed (`-1`); no mixed state visible | callback firing still occurs, but processing is deferred until after rollback and observes only complete-before UTF16 state | logical post queued during active transition; failure after that logical post discards queue; actual posts=0, partial post invisible | exact attributed/text rollback | pass |
| CRLF `> **a**\r\n` | same | same | same | pass | pass |
| Unicode `> **你😀**` | same across multi-byte content | same | same | pass | pass |

## Before/after against phase145

- before gate: accessibility read exposed mixed `> a`; callback processed mixed state immediately; first posted notification was unrollbackable.
- after gate: mediated reads expose complete-before or fail closed; callback firing remains unavoidable but processing is version-deferred and never processes mixed state; notifications are queued behind the gate and discarded on failure, so no partial post is externally visible.

## Boundary and remaining risk

This closes the hard blocker **only as a controlled-harness mediation-gate prototype**. The main controlled transition spike has not yet been independently re-audited end-to-end with this gate integrated into every transition path, and production integration/activation remain no-go. No observer suppression or real AT support is claimed: callback firing is not suppressed; only processing is deferred or discarded according to transition outcome.
