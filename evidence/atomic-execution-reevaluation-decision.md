# Atomic execution implementation go/no-go re-evaluation (phase115)

Decision: **conditional GO for a disabled, isolated-instance real commit execution spike; NO-GO for production integration or activation.**

This decision is narrower than activation. It permits a spike that executes a real storage/attribution transition only inside a DEBUG-created isolated surface/test instance with no shared document, no user-visible enablement, and no production callers. It does not permit production enablement or runtime rollback.

## Risk summary

| area | evidence | risk/status |
|---|---|---|
| storage delegate callbacks | real callback observed; version-defer logic possible | callback still fires; deferral only affects our handling |
| layout callbacks | completion callback observed; version-defer logic possible | callback still fires; coverage of all layout paths incomplete |
| accessibility synchronous reads | cannot truly defer | must serve versioned pre-commit snapshot or block caller |
| layout synchronous reads | cannot truly defer | same constraint as accessibility |
| provider-mediated snapshot | prototype prevents partial reads even when direct storage changed | protects only callers using provider |
| bypass callers | uncontrolled | hard risk if any real caller reads storage/layout/accessibility directly |
| observer suppression | not proven | must not claim suppression |

## Minimum spike boundary

Allowed only if all conditions hold:

1. DEBUG/compile-time probe gate; no release/production code path.
2. New isolated `CustomTextKitInputSurface`/document instance created by the probe, not the visible production fixture instance.
3. No user input, IME, paste, undo, accessibility client, or external observer attached unless explicitly controlled by the probe.
4. All reads during transition are provider-mediated or blocked by test construction; bypass callers are absent by isolation, not assumed away in production.
5. Spike may execute real storage/attribution mutation, but only against the isolated instance.
6. Rollback is destruction of the isolated instance plus revert/removal of spike code; no runtime rollback or migration is required.
7. Machine assertions must compare before/after coherent snapshots, callback order, token/version transitions, and absence of partial provider reads.

Not allowed in the spike:

- production call sites or user-visible feature flags
- activation of explicit-shadow consumption
- paste/IME/structural replacement execution
- claims of real AppKit observer suppression or AT support
- mixed/tree planner expansion or out-of-scope Markdown features

## Remaining evidence gaps before production integration

- proof that every production caller can be mediated/blocked or safely served pre-commit snapshots
- full layout/accessibility notification coverage and post-commit validation
- real AT/user accessibility evidence
- production rendering parity and real input transaction wiring
- runtime rollback across projection epochs

## Impact

The next implementation spike may proceed only as an isolated DEBUG experiment. Production integration remains no-go.
