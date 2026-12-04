# Review: phase 65 unified link/delimiter token stream (`99eb033`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Reviewed commit: `99eb03342f5a0f3b9d4a50870a48ceece571e0c9`

## Verdict

Phase 65 addresses the central architectural blocker from the previous reviews: direct-link structure and strong/emphasis delimiter resolution no longer depend on pre-link/label/post-link fragment splitting in the explicit shadow path. This is a substantial correctness improvement and remains properly shadow-only.

No production regression is indicated. Activation is still not justified because the algorithm remains a simplified resolver/filter hybrid, softbreak-crossing constructs are unsupported, nonzero sidecars are not consumed by Swift, and production FFI activation is not connected.

## Evidence inspected

`evidence/inline-unified-link-report.md` now provides reference-shaped rows for the important cross-link cases:

- `**[label](dest)**` → strong containing link;
- `*[label **bold**](dest)*` → emphasis containing link with strong label content;
- `**before [label](dest) after**` → strong spanning text plus link;
- non-tree crossing rows such as `**before [label**](dest)` produce no emphasis sidecar;
- unmatched brackets/parens can still participate as literal text inside strong;
- inline code remains opaque;
- destination bytes remain opaque.

The matrix is much stronger than the prior “legacy exact” rows because it states expected tree shapes rather than merely comparing against legacy output.

## Findings

### P1 — Simplified post-resolution filtering is not full CommonMark delimiter-stack behavior

The implementation correctly discloses this limitation. Filtering invalid cross-link pairs after deterministic delimiter resolution is a useful shadow step, but it is not equivalent to full delimiter-stack interaction. Pathological delimiter-run reuse may therefore be wrong even when the current matrix passes. This remains an activation blocker.

### P2 — Expanded-visible delimiter ownership is now explicit, but remains a product decision

The contract now says full visible-content selection owns delimiters even when those delimiters are expanded/visible, while direct delimiter-byte selection maps exactly to those bytes. This is coherent and matches the cleanup-oriented hidden-syntax model, but it should be validated against Typora behavior or documented as an intentional deviation before activation.

### P2 — Unicode/link interaction evidence is useful but still narrow

The row `中文**[标签](dest)**中文` correctly tests right-flanking before CJK and destination opacity is covered. More Unicode rows inside labels, around nested strong/emphasis, and around punctuation/symbol boundaries will still be needed before activation.

### P3 — Hidden canonical ranges are difficult to audit in tuple form

The unified report is machine-generated and useful, but long dense hidden-range lists are hard for reviewers to audit manually. Future reports should group ranges by construct role or sidecar owner. This is evidence ergonomics, not a correctness defect.

## Positive observations

- The previous P1 cross-link fragmentation concern was directly addressed.
- Inline-code opacity and link-destination opacity are explicit.
- Non-tree crossings are rejected rather than incorrectly hidden.
- The report distinguishes reference-correct missing structure from mere legacy parity.
- Production projection remains unchanged.

## Activation gate after phase 65

Still required before any production switch:

1. softbreak-aware inline segmentation;
2. stronger reference comparison for delimiter-run reuse/pathological nesting;
3. escapes/entities semantics or explicit documented exclusion;
4. nonzero sidecar consumed by Swift with accessibility/render/selection evidence;
5. production FFI activation path behind an explicit gate;
6. hidden ownership/edit inverse matrix rerun at document level.

## Recommendation

Proceed with phase 66 as assigned: softbreak-aware inline segmentation in shadow mode. Do not begin reference links yet.
