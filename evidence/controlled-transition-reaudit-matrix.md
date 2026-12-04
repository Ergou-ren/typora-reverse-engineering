# Fixed controlled transition evidence independent re-audit (phase141)

Verdict: **conditional GO remains suspended**. Phases 138–140 substantially improved the evidence, but several high-severity checks are still too coarse or self-certifying to support even a narrow controlled-harness transition spike as atomic-transition evidence.

| area | re-audit result | verdict |
|---|---|---|
| real visual difference | independently measured: before text is canonical marker-visible and after text is projected; no-op false-positive removed | closed |
| exact attribution compare | still too coarse: compare uses visible/hidden span counts and bold run count, not exact span roles/ranges/visibility/canonical ranges | open |
| Unicode/CRLF discrimination | partial: rows execute, but CRLF was narrowed to a trailing newline case and Unicode checks do not prove grapheme interior or UTF16 cluster-boundary behavior | open |
| canonical→visual mapping | machine-measured exact status/value for representative positions; hidden `-116` and reverse `-117` verified | mostly closed |
| selection remap | caret/forward/backward/expanded statuses are machine-checked, but reject/failure selection invariance is not independently proven and matrix breadth is narrow | open |
| lease invalidation | snapshot/intent leases are validated stale after epoch advance; reasonably end-to-end for narrow rows | mostly closed |
| failure injection | preparation artifacts are computed before injection, but all failure modes converge to non-mutation; they do not inject at distinct post-preparation side-effect points or test rollback after a partial side effect begins | open |
| `partial=false` / `coherent=true` independence | partly independent for text/epoch/notification state, but not enough to prove atomic rollback because injected failures currently prevent mutation rather than interrupting it | open |
| callbacks/observer mediation | still inherited from earlier probes, not independently integrated into the fixed controlled transition matrix | open |
| activation/production significance | controlled harness only; no production integration, activation, observer suppression, or AT support evidence | unchanged no-go |

## Exact residual gaps before conditional GO can be reconsidered

1. exact span-by-span comparison of role, visibility, canonical range, visual range, and attribution effect;
2. selection invariance measurements for reject/failure rows;
3. stronger CRLF/Unicode boundary cases, including grapheme/UTF16 cluster interiors;
4. failure injection at distinct side-effect points with proof that any begun side effect is rolled back or never externally visible;
5. controlled-transition-specific callback/observer mediation evidence;
6. independent verification that mediated reads cannot observe mixed state during actual mutation, not only when mutation is skipped.

## Boundary if conditional GO is later restored

Only DEBUG compile-time controlled-harness narrow rows; no production call sites, no release path, no user-visible feature flag, no structural replacement execution, no runtime rollback claim, no observer-suppression claim, no real AT-support claim.
