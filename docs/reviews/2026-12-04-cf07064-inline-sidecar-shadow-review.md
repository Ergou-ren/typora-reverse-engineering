# Review: phase 64 inline sidecar shadow evidence (`cf07064`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Reviewed commit: `cf0706487d2d6576787bdad5e8ced178bd7ab8a0`

## Verdict

Phase 64 correctly addresses the two concrete review corrections: Unicode punctuation classification and document-level inline-construct sidecar evidence. It remains properly shadow-only and explicitly avoids claiming production FFI activation.

No production regression is indicated. The remaining major blocker is architectural: link parsing and delimiter resolution are still fragmented, so cross-link-boundary constructs cannot yet be represented correctly. That blocker is now being addressed in phase 65.

## Independent verification

I independently ran Rust tests in an isolated worktree at `cf07064`:

- spec corpus suite: 83 passed
- result: pass

I also inspected the implementation diff and `evidence/inline-document-sidecar-report.md`.

## Corrections confirmed

### Unicode punctuation

The implementation now uses Unicode scalar-aware `P+S` classification instead of `\p{P}` only. The new discriminating rows are appropriate because they place punctuation adjacent to the delimiter content:

- `©**!**©`
- `$**!**$`
- `😀**!**😀`
- `x**!**x`

The reported micromark astral-symbol divergence is plausible and, more importantly, is documented as an intentional reference divergence rather than silently hidden. Rust's complete-scalar treatment of emoji as Unicode `S` is the cleaner interpretation of the CommonMark category rule.

### Document-level sidecar evidence

`project_document_explicit_shadow` now emits nonzero `InlineConstructMetadata` in shadow mode. The report correctly states that production FFI count remains zero and does not overclaim nonzero production FFI serialization.

The evidence demonstrates:

- global canonical UTF-8 offsets;
- caret-state-specific visual coordinates;
- overlapping nested construct sidecars;
- non-overlapping priority-role spans;
- nonzero shadow `CoreInlineConstruct` conversion;
- nested ownership inside direct-link labels;
- idle and expanded-state selection examples.

## Findings

### P1 — Cross-link fragmenting remains the central activation blocker

Phase 64 does not solve the pre-link/label/post-link fragmentation noted in the phases 59–63 review. The phase text correctly acknowledges it. `**[label](dest)**` remains a case where exact legacy parity must not be mistaken for correct inline structure. Phase 65 is therefore the right next task.

### P2 — Expanded-state ownership is now evidenced, but the product semantics still need an explicit decision

The report shows that selecting full inner content in an expanded state still owns the construct delimiters even though those delimiters are visible. That may be the right Typora-like cleanup behavior, but it is a product decision, not merely a technical consequence. Before activation, document whether visible expanded delimiters are always atomically owned by full-content deletion or whether visibly selected syntax should behave differently from hidden idle syntax.

### P2 — Nonzero sidecar is harness-only and Swift does not consume it

This is accurately disclosed. It remains an activation blocker, not a defect in phase 64. Before production switching, Swift must consume nonzero sidecars and prove accessibility/rendering/selection behavior with nested overlapping constructs.

### P3 — Regex punctuation lookup remains acceptable only because the path is shadow-only

The static regex is evaluated only at delimiter-boundary scalars, so this is not an immediate performance regression. Still, production activation should use direct Unicode category lookup or a generated table rather than regex-per-boundary classification.

## Positive observations

- The implementation corrected the exact Unicode issue rather than broadening scope.
- The evidence distinguishes micromark reference behavior from intended CommonMark scalar semantics.
- The report explicitly says production FFI count is zero.
- Visual offsets are computed after materializing the global projection rather than leaking fragment-local coordinates.
- The ownership matrix now includes expanded-state cases that were missing in earlier phases.

## Recommendation

Continue phase 65 as assigned: unified direct-link/delimiter token-stream resolution in shadow mode. Do not activate the explicit resolver until cross-link constructs, softbreak-crossing behavior, nonzero sidecar consumption in Swift, and full reference-oracle comparison are resolved or explicitly accepted as documented deviations.
