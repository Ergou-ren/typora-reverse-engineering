# Review: exact attribution spans, phase 142

Reviewed commit: `840c801` (`Verify exact transition attribution spans`).
Review date: 2026-12-05.

Evidence inspected directly: `evidence/span-exact-attribution-compare-matrix.md`.

## Verdict

Phase 142 closes the exact-attribution residual gap identified in phase 141. The evidence is now materially stronger because it compares role, visibility, canonical range, visual range, and platform attribution segmentation span-by-span rather than relying on counts or broad booleans.

This is controlled-harness evidence only. Conditional GO correctly remains suspended.

## What is strong

- LF, CRLF, and Unicode rows compare exact serialized span fields rather than aggregate counts.
- CRLF includes an explicit line-ending span.
- Unicode distinguishes UTF-8 canonical byte spans from visual spans and platform UTF-16 attribution.
- The emoji fallback segmentation `2+1:bold;3+2:plain` is especially valuable: it proves the probe can observe platform normalization instead of merely asserting the intended projection.
- Mismatch reporting is expected-vs-actual serialized span data, which reduces self-certification risk.

## Remaining concerns

The rows are still narrow, single-construct examples. Exact span compare does not yet prove correctness across nested inline constructs, links, mixed containers, multi-paragraph documents, or structural editing.

Platform attribution comparison is strong, but it also demonstrates that platform reality can diverge from logical projection roles. Future evidence should preserve both logical projection expectations and platform-normalized rendering expectations rather than treating them as interchangeable.

## Still open

From phase 141:

- reject/failure selection invariance;
- stronger Unicode/grapheme-interior and UTF-16 boundary rows;
- distinct post-preparation side-effect injection;
- proof about actual mutation rollback or externally invisible partial effects;
- controlled-transition-specific callback/observer mediation.

## Recommendation

Proceed with phase 143 selection invariance and stronger Unicode/grapheme boundary rows. Do not let the success of exact span comparison substitute for atomicity/rollback evidence.
