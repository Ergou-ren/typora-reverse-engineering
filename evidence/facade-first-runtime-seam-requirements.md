# Facade-first fixture evidence synthesis and runtime seam requirements (phase169)

Scope: evidence synthesis/requirements freeze only. No runtime connection, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Evidence synthesis

| seam | established fixture evidence | controllable adapter ownership | platform-owned / uncontrollable behavior | current verdict |
|---|---|---|---|---|
| storage mutation / rollback | Disposable adapter owns private `NSTextStorage`; mutation and rollback occur only through adapter-owned methods; no escaping accessor in fixture | ownership direction, private storage reference, explicit mutation/rollback methods, fixture callback gate | AppKit-internal derived state and any uninstrumented direct mutation path in production | fixture-only ownership established; production closure unproven |
| storage callback | Callback firing is observed separately from processing; active processing is deferred; commit drains/abort discards in fixture | delegate installation in disposable stack and deferred processing discipline | platform decides when callbacks fire; callback delivery timing is not application-owned | fixture model established; timing control unproven |
| read facade | `VersionedReadFacade` protocol/DI owns complete-before/complete-after/fail-closed semantics; violating implementation injection is detected | protocol boundary, semantic ownership, alternate injection | real AppKit callers do not automatically use this facade | adapter boundary established only for fixture callers |
| read shim | Shim delegates only to facade and holds no storage/layout/container references; shim caller inventory is shim-only | reference ownership and delegation discipline | real runtime accessibility dispatch and external caller identity | fixture caller chain established |
| accessibility shim caller | Disposable caller holds only shim; active reads complete-before/fail-closed and post-commit/abort snapshots are exact in fixture | caller construction and reference inventory | real accessibility runtime interception, custom actions, AT consumption | not runtime evidence |
| notification publisher | logical queued posts differ from platform-visible post invocations; abort/failure-before-commit produce zero visible posts; partial post failure is unrollbackable | queue/flush ownership and direct-post violation classification | actual `NSAccessibility.post` delivery, observer installation, AT receipt; partial multi-post atomicity | hard blocker for platform claims |
| layout callback | firing is separated from facade-owned processing; active processing fail-closed/deferred; unowned processing violation | fixture processing gate | asynchronous layout timing and AppKit-internal layout processing are not controllable | hard blocker |

## Runtime seam evidence requirements

Before any runtime seam can be considered even experimentally connected, each requirement below must be satisfied independently and recorded with machine evidence:

1. **Caller provenance**: every read/write/callback/notification source is identified as facade-owned, adapter-owned, platform-owned, or unknown. Unknown paths fail closed.
2. **Reference inventory**: runtime objects expose no direct storage/layout/container references outside their owning adapter; runtime Mirror/source inventory must cover every object that can touch them.
3. **Transition semantics**: active reads provide complete-before or fail-closed only; post-commit reads provide complete-after; abort leaves original committed state exact.
4. **Callback processing**: callback firing may be platform-owned, but processing that mutates model state must be owned, deferred, and drain/discard deterministically.
5. **Notification visibility**: logical posts must remain invisible until full commit; platform-visible invocation ordering and failure behavior must be measured, with partial visibility treated as unrollbackable hard failure.
6. **Layout timing**: asynchronous layout completion, invalidation, display-loop interaction, and AppKit-internal processing must be demonstrated controllable or explicitly excluded. Current evidence says this is not controllable.
7. **Input and lifecycle boundaries**: IME, undo, document lifecycle, custom accessibility actions, display invalidation, and focus/selection interactions require separate matrices; current evidence does not cover them.
8. **Observer evidence**: API-level invocation logs are insufficient. Observer closure requires real observer registration/receipt evidence and an exhaustive path audit.
9. **Failure semantics**: mid-post, partial callback processing, layout reentry, stale lease, and cross-owner access must fail closed or be documented as hard blockers.
10. **No extrapolation**: a passing isolated fixture row does not imply production safety.

## Hard blockers carried forward

- Real AppKit accessibility runtime interception/receipt is unproven.
- Layout callback timing/internal processing is platform-owned and currently uncontrollable.
- Platform-visible notification delivery and AT receipt are unproven.
- IME, undo, document lifecycle, custom accessibility actions, display invalidation, and focus/selection integration remain excluded.
- Observer closure remains unproven.
- Conditional GO remains suspended; production integration and activation remain no-go.
