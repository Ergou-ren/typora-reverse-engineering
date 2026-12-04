# Platform-visible notification publisher boundary matrix (phase167)

Fixture boundary only. This is a design/audit of the ownership boundary; it is not real accessibility runtime evidence and does not prove AT receipt.

## Boundary model

- **Logical post request**: an internal model event queued while a transition is active. It is invisible to the platform and discardable on abort.
- **Actual platform-visible post invocation**: a sink-owned post operation performed only after full commit. Once invoked it cannot be rolled back; partial multi-post failure is a hard blocker.
- **AT receipt**: downstream assistive-technology observation. Not measured here and must not be inferred.

## Machine matrix

| row | expected boundary behavior | result |
|---|---|---|
| success | one logical request queues invisibly during active transition, then one visible post occurs after full commit | pass |
| abort | queued logical post is discarded; zero actual visible posts | pass |
| failure-after-logical-post | failure before commit leaves zero visible posts because logical posts are not platform-visible | pass |
| mid-post failure | first post cannot be rolled back; publisher records `partialPostUnrollbackable` hard blocker rather than claiming rollback | pass |
| direct/unowned posting | direct post invocation is recorded as `directUnownedPost` violation | pass |

Controlled invocation evidence is not equivalent to AT receipt. Real `NSAccessibility.post` delivery, observer installation, AT consumption, layout callbacks, IME/undo/lifecycle/custom accessibility, production integration, activation, and conditional GO remain excluded/open.
