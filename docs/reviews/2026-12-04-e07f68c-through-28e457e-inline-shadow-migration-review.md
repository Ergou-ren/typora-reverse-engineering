# Review: phases 59–63 inline shadow migration (`e07f68c` through `28e457e`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Reviewed commits: `e07f68c`, `26bbdff`, `a1c11a1`, `1dc4cb2`, `28e457e`

## Verdict

The migration direction is correct and the phases were sequenced correctly: explicit lexer/resolver first, nested ownership contract second, FFI-safe representation third, Unicode flanking fourth, document-aware shadow comparator fifth. Most importantly, none of these phases switched production projection. That restraint is appropriate because the shadow model still has correctness and integration blockers.

I do not see evidence of a production regression: legacy projection remains active, and the comparator evidence consistently frames nested/Unicode differences as shadow-only. However, the current shadow implementation is not yet activation-ready. Several claims need narrowing, especially around Unicode punctuation correctness, cross-link delimiter resolution, and what the additive FFI path has actually proven.

## Independent verification performed

I independently ran Rust tests in isolated worktrees at `a1c11a1` and `28e457e`:

- `a1c11a1`: FFI/integration 10 passed, spec corpus 75 passed
- `28e457e`: FFI/integration 10 passed, spec corpus 78 passed
- doc test targets: 0 tests
- result: pass

I also inspected the committed evidence reports and implementation diffs for phases 59–63. The document comparator report exists at `evidence/inline-document-shadow-report.md` and reports 36 exact / 9 differs; the differs are the expected nested/Unicode cases rather than spec fixture regressions.

## What improved

1. **The architecture mistake was avoided.** The team did not bolt reference links onto the legacy scanner. The explicit lexer/resolver path is the right long-term direction.
2. **Nested inline structure is now representable.** `ResolvedInlinePair` can overlap and exact partial delimiter consumption can represent cases such as `***both***` that the old flat span model cannot express.
3. **The ownership contract is explicit.** Full visible content ownership, partial clamping, crossing rejection, ancestor expansion, and descendant non-expansion are now written down rather than implicit in scanner ordering.
4. **The ABI choice is reasonable.** Priority-role spans plus inline-construct sidecar is preferable to either bitmask roles or overlapping parallel span arrays because it preserves existing `CoreSyntaxSpan` layout and exact role-code semantics.
5. **Unicode flanking moved in the right direction.** The lexer now reads complete UTF-8 scalars and uses Unicode whitespace plus Unicode punctuation rather than ASCII byte classification.
6. **Document-aware comparison now exists.** Phase 63 moved beyond fragment-only proof and uses real block scanner segmentation with global canonical offsets.

## Findings

### P1 — Unicode punctuation implementation is probably incomplete for CommonMark flanking

Phase 62 uses regex `\p{P}` only. CommonMark-style flanking normally treats Unicode punctuation plus symbols (`P` and `S` categories) as punctuation context. The current oracle rows are not sufficiently discriminating: `😀**bold**😀` can pass even if emoji/symbol classification is wrong, because the adjacent inner characters are ordinary letters and do not depend on outer punctuation classification.

A discriminating matrix needs rows where the delimiter content adjacent to the delimiter is punctuation, for example:

- `©**!**©`
- `$**!**$`
- `😀**!**😀`

I already sent this correction to the development session as part of phase 64. Until resolved, phase 62 should not be described as Unicode/CommonMark-compatible flanking, only as improved Unicode scalar-aware flanking.

### P1 — Cross-link delimiter structure is not actually solved by the phase 63 integration

The document-aware implementation resolves explicit inline fragments separately around direct links and recursively inside link labels. This means constructs whose delimiter run starts outside a link and ends inside or after the link cannot be represented correctly. The matrix row `**[label](dest)**` being “exact” only proves parity with the legacy implementation; it does not prove correct inline structure.

This matters because bracket/link parsing and delimiter resolution are part of the same token stream in CommonMark-like parsing. Splitting text into pre-link, label, and post-link fragments can hide exactly the hard cases the migration is supposed to solve. This is an activation blocker and should be explicitly listed as such.

### P2 — The additive FFI API is proven only in its zero-record production state

Phase 61 correctly keeps ABI v2 additive, but `project_document_with_caret` still returns zero inline-construct sidecar records because production projection has not switched. The Swift evidence therefore proves only that older/current clients can ignore or safely consume an empty sidecar.

It does not yet prove nonzero construct serialization through the production FFI path. Phase 64 is correctly scoped to close this gap in a shadow/test harness. Until then, “production-capable representation” should be understood as a design proof, not an end-to-end FFI integration proof.

### P2 — Caret-expanded ownership semantics remain under-specified

The shadow ownership mapper reasons about hidden idle delimiters using visual content ranges. It is less clear how selection ownership should behave when the caret has expanded delimiters and those delimiter bytes are visible/editable in the visual text. The current contract mentions caret close-boundary affinity but does not provide a complete expanded-state selection matrix.

Before activation, the matrix must distinguish:

- idle hidden selection ownership;
- expanded visible delimiter selection;
- caret movement changing expansion while a selection is active;
- nested ancestor/descendant ownership in both states.

### P2 — Resolver correctness is still a simplified delimiter algorithm, not full CommonMark emphasis resolution

The resolver is deterministic and useful as a migration harness, but it lacks the full `openers_bottom` algorithm and has not yet proven correctness across crossing/partial-run adversarial cases. Pair ordering plus `.last()` membership priority is acceptable for simple nesting, but “innermost” is not well-defined for crossing constructs if the simplified resolver can produce them.

This is acceptable while shadow-only, but activation requires a stronger oracle comparison against a reference implementation, not just parity against the legacy scanner.

### P3 — Regex-per-character punctuation classification is a performance smell in a core hot path

The `regex` dependency is battle-tested and the static `OnceLock` avoids recompiling the pattern, but running a regex for every delimiter-boundary character is unnecessarily heavy for a core lexer. This is not urgent at spike scale. Before product activation, use direct Unicode general-category lookup or a precomputed table appropriate to the chosen Unicode version.

### P3 — The ABI continues embedding `usize` in FFI structs

This predates phase 61 and is consistent with existing `CoreSyntaxSpan`, so it is not a new regression. Still, for a long-term shared core meant to support multiple platforms, fixed-width integer types or explicit serialized offsets would be safer than accumulating more `usize` fields in ABI structs. This should be decided before treating ABI v2 as stable beyond the macOS spike.

## Positive observations on the evidence quality

- The reports distinguish exact legacy parity from intentional structural differences.
- The evidence does not claim production activation.
- The document comparator uses all spec fixture documents, not just hand-picked fragments.
- The Unicode matrix includes CJK, fullwidth punctuation, emoji, combining marks, NBSP, em-space, and ZWSP.
- The sidecar representation report demonstrates that `***both***` can be represented with a strong priority role while preserving outer emphasis in sidecar metadata.

## Activation gate going forward

Production projection must not switch to the explicit inline resolver until all of the following are true:

1. Unicode punctuation category semantics are corrected or explicitly proven against CommonMark/reference evidence.
2. Link/bracket parsing and delimiter resolution are integrated in one coherent token stream, or any remaining cross-boundary divergence is explicitly documented and accepted.
3. Document-level nonzero inline-construct sidecars round-trip through the chosen FFI/test harness with global canonical and visual offsets.
4. Hidden ownership/edit inverse matrices pass for nested constructs, link-label nesting, Unicode cases, idle and expanded states.
5. Softbreak-crossing inline behavior is either implemented or explicitly ruled out as an intentional deviation.
6. Intentional differences from legacy are reviewed one by one as user-visible behavior changes, not merely as resolver improvements.

## Recommended next step

The current phase 64 assignment is correct: fix the Unicode punctuation question first, then emit document-level inline-construct sidecar metadata in the explicit shadow path. Do not begin reference-style links yet.
