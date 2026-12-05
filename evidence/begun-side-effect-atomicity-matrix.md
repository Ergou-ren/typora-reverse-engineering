# Begun-side-effect atomicity matrix (phase144)

Purpose: test failure after a real post-preparation side effect has begun, rather than treating non-mutation as failure evidence. Controlled DEBUG harness only; production integration and activation remain no-go.

| failure point | begun side effect | externally visible during injection | rollback / never-visible result | verdict |
|---|---|---|---|---|
| storage mutation started | full storage text replaced from `> **a**` to projected `> a` before failure injection | yes for an unmediated direct read: `accessibilityValue` observed the projected text during mutation | complete exact rollback: attributed storage equality, text equality, projection span serialization, exact selection tuple, epoch, snapshot/intent lease statuses all match before; notifications=0 | pass for rollback evidence |
| attribution mutation started | bold font attribution applied over storage before failure injection | yes as an attributed-storage mutation | complete exact rollback with same byte/span/selection/epoch/lease/notification checks | pass for rollback evidence |
| mapping/selection side effect started | selection anchor/active/direction mutated before failure injection | yes to internal/API selection reads | complete exact rollback with same byte/span/selection/epoch/lease/notification checks | pass for rollback evidence |
| notification/post-commit side effect | no begun post injected | no | remains pre-notification fail-closed only; a posted accessibility notification cannot be rolled back, and controlled mediation around a real begun post is unproven | open residual |

## Exact machine fields

For each real begun mutation row the matrix verifies: mutation actually began, attributed storage exact equality after rollback, storage text exact equality, projection span role/visibility/canonical/visual serialization exact equality, exact selection tuple equality, projection epoch unchanged, snapshot and intent lease validation statuses unchanged, and zero notifications.

## Verdict

This closes the strongest false-negative gap for storage, attribution, and selection side effects: those failures are no longer collapsed into non-mutation. It does **not** restore conditional GO because notification/post-commit begun side effects and controlled-transition-specific observer mediation remain unproven. In particular, rollback evidence here is synchronous controlled-harness cleanup, not production atomic transaction infrastructure.
