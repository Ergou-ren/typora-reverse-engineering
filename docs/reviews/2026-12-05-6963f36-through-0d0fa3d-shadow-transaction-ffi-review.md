# Review: phases 78–81 structural transaction and FFI hardening (`6963f36` through `0d0fa3d`)

Date: 2026-12-05
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Reviewed commits: `6963f36`, `aa18e80`, `f58e71a`, `0d0fa3d`

## Verdict

These phases correctly harden the shadow editing harness: dangerous cross-line partial edits now fail closed, trailing-sibling boundaries are explicit, replacement/paste transactions have ordered undo semantics, selection restoration has a dedicated matrix, and FFI errors now have a forward-compatible taxonomy.

Production activation remains correctly blocked. The largest unresolved issues are still semantic and integration-level, not byte-level: exact-selection provenance, real surface rendering/hit-testing mismatch, true pasteboard/input-path integration, mixed-container tree editing, and non-atomic parallel FFI arrays.

## Independent verification

I independently ran Rust tests in an isolated worktree at `aa18e80`:

- spec corpus: 96 passed
- result: pass

I also inspected the committed structural undo/replacement, selection-restoration, and error-taxonomy evidence.

## What improved

1. **Cross-line partial edits now fail closed.** This is important because the diagnostic residual showed byte-level deletion could merge source lines and change structure even when undo restored bytes.
2. **Trailing-sibling exact boundaries are explicit.** Exact full single-line construct deletion does not capture trailing bytes; one visual byte beyond the exact range captures only that selected byte.
3. **Replacement/paste transactions now have real ordering semantics.** Forward deletion order, insertion position, inverse order, and redo replay are explicit rather than inferred from byte inverses.
4. **Selection restoration is no longer based on fixture accidents.** The phase80 matrix uses explicit nonzero pre-selections and distinguishes exact restore, clamped fallback, and legal collapsed fallback.
5. **Error taxonomy is now extensible.** Detailed negative codes preserve legacy compatibility while allowing future structural/snapshot failures to be distinguished.

## Findings

### P1 — Exact-selection provenance remains the central unresolved product semantic

The harness still treats exact construct-content ranges as construct ownership. It cannot distinguish user intent between deleting the construct and literally deleting those visible bytes. This remains a hard activation blocker.

### P1 — Shadow coordinates are still not proven against real surface rendering

The probes validate canonical bytes and harness coordinates. They do not prove that activated shadow projection rendering, hit-testing, geometry, accessibility ranges, and visual damage use the same coordinates. This remains a hard activation blocker.

### P2 — Some phase80 “nonzero” pre-selections appear semantically weak

Several list/lazy/Unicode rows restore selections such as `2,3,forward`. In fixtures like `- **a...` or `> **a...`, canonical offsets 2..3 are inside the opening strong delimiter rather than ordinary visible content. These rows prove endpoint bookkeeping, but they are weaker evidence of realistic user selection restoration than the quote `4,5,forward` rows. Before activation, restoration fixtures should distinguish delimiter-internal synthetic endpoints from user-plausible visible-content selections.

### P2 — Paste is still a byte harness, not a pasteboard/input-path integration

The paste flavor is useful for transaction ordering, but it does not test real pasteboard content types, clipboard mutations, newline normalization, or input-method/text-input client interaction.

### P2 — Detailed error taxonomy is additive but not yet atomic

The detailed status API is a good compatibility step. However, `-110` is only reserved because there is still no snapshot handle/version. Parallel arrays remain non-atomic, so consistent multi-array reads are still harness assumptions rather than enforced ABI behavior.

### P3 — Mixed-container no-construct evidence remains easy to misread

The implementation and hook now correctly describe mixed nested rows as scanner-level no-construct cases. Reviewers should continue not treating these as planner-level rejection evidence. Planner-reachable mixed-container tests remain impossible until scanner frame identity/tree planning exists.

## Positive observations

- The trailing-boundary oracle directly addresses the one-visual-byte-beyond risk.
- Redo selection restoration is now tested, not only undo restoration.
- Capacity errors still avoid partial writes.
- Legacy error codes remain stable while detailed shadow APIs are additive.
- The team continues to avoid activation while semantic blockers remain open.

## Activation impact

The activation gate should remain no-go. Phase82 is the correct next step because atomic snapshot/version semantics are required before the parallel-array shadow FFI can become a trustworthy production boundary.

## Recommended next step

Continue phase82 as assigned: prototype snapshot handle/version/stale semantics in shadow-only form. Do not treat detailed error taxonomy alone as solving snapshot consistency.
