# Review: phases 66–73 segmented inline shadow migration (`b87b6b5` through `f21dcc7`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Reviewed commits: `b87b6b5`, `51fe01e`, `0c4e9b5`, `f2c5a58`, `9a27204`, `28fd120`, `ac21428`, `f21dcc7`

## Verdict

The shadow migration continued in the right order: softbreak segmentation, container-aware logical inline ranges, segmented ownership, additive ABI serialization, unified shadow snapshots, selection-union FFI, AppKit conversion/deletion harnesses, and native undo packaging. Production projection remains unchanged throughout, which is essential.

The technical evidence quality is high, but one semantic decision is not acceptable as a final product rule: preserving container continuation markers while deleting the interior newline can produce misleading or structurally different Markdown. This must remain an activation blocker and should not be treated as settled merely because the shadow matrix is internally consistent.

## Independent verification

I independently ran Rust tests in isolated worktrees:

- `9a27204`: spec corpus 91 passed
- `28fd120`: spec corpus 91 passed
- results: pass

I also inspected the committed evidence matrices for softbreak, container segmentation, segmented ownership, ABI v3, unified FFI, selection union, and AppKit conversion.

## What improved

1. **Softbreak-aware inline parsing now exists in shadow mode.** Multi-line emphasis/link/code can be represented without production activation.
2. **Container continuation no longer forces line-local parsing.** Quote/list continuation markers are excluded from logical inline input while canonical offsets remain global.
3. **Ownership now admits disjoint canonical ranges.** This is the correct conceptual model for container-crossing constructs.
4. **ABI v3 is additive and honest.** Fixed-layout structs were not corrupted with variable arrays, and the host-endian/native-width/non-persisted boundary is explicit.
5. **Unified shadow snapshots are coherent.** Priority spans, construct envelopes, and segmented ranges can be decoded for the same caret state with construct-index consistency.
6. **Selection union now has a concrete error contract.** Invalid visual ranges, ownership crossings, capacity errors, disjoint union records, and memberships are machine-visible.
7. **AppKit conversion is finally being addressed.** UTF-8/UTF-16 scalar-boundary conversion and inverse byte restoration are necessary activation prerequisites.

## Findings

### P1 — The current container deletion residual exposes an unresolved product-semantics flaw

The matrix reports that deleting full logical content from `> **a\n> b**` yields residual `> > `. This happens because interior newline bytes are deleted while continuation markers are preserved as holes.

That residual is not a harmless artifact. In Markdown source, `> > ` is no longer “two separate quoted lines with empty content”; it is structurally closer to nested quote syntax on one line. Preserving the marker while deleting the newline changes the meaning of the marker. This demonstrates that “delete interior softbreak, preserve marker” cannot be the final product rule without a broader structural repair model.

A final model likely needs one of these explicit outcomes:

- preserve enough newline structure to keep markers meaningful;
- delete or rewrite continuation markers as part of a structural edit;
- model the operation as a block-aware edit rather than a simple disjoint byte deletion;
- or document a deliberate non-Typora deviation with strong evidence.

Until decided, this remains a hard activation blocker.

### P1 — Exact construct-content selection versus literal visible selection is still fundamentally ambiguous

The current model uses exact-range semantics: if the visual range exactly equals logical construct content, hidden delimiters and interior softbreaks are owned. But a user can manually select exactly that range without intending “delete the construct.” The shadow model cannot distinguish gesture intent or selection provenance.

This is correctly listed as an activation blocker by the development session. It must not be resolved by silent heuristic alone; it needs either Typora behavioral evidence, a mode/provenance API, or a documented product decision.

### P2 — The unified FFI snapshot is still parallel arrays, not an atomic snapshot object

The parallel count/write arrays are acceptable in the current immutable harness, but real editing activation must deal with document mutation between queries. A snapshot handle/version or single transactional query contract is needed before product integration.

### P2 — Selection union does not yet expose per-membership classified decomposition

The union FFI returns union ranges and memberships, but not the full per-membership ownership/content/hole/line-ending decomposition in the same selection result. Parallel arrays may be sufficient, but this needs a deliberate API decision before activation.

### P2 — Undo packaging is still the missing product-critical piece

Phase 72 verified byte-exact inverse restoration only at harness level. Phase 73 now packages ordered inverse transactions plus canonical-backed pre/post selection snapshots into one native `UndoManager` operation in the custom-surface shadow probe. This is a real architectural milestone, although still harness-only and limited to deletion rather than replacement/paste/composition transactions.

### P3 — ABI width/host-endian constraints are documented but remain a future portability concern

The current in-process C ABI honestly documents native word width, host endianness, natural alignment, and non-persisted use. That is fine for the macOS spike. Before this becomes a long-term shared-core boundary across platforms, fixed-width serialized forms should be reconsidered.

## Positive observations

- The evidence does not overclaim production activation.
- Capacity errors avoid partial writes.
- Disjoint deletion ordering and inverse ordering are explicit.
- Swift decode harnesses now prove these records are consumable outside Rust tests.
- Unicode, CRLF, nested quote, list continuation, and lazy quote cases are all represented.

## Activation gate after phase 72

Do not switch production projection or deletion behavior until all are resolved:

1. decide container-crossing deletion semantics with a structurally correct Markdown outcome;
2. resolve or explicitly gate exact-selection gesture/mode provenance;
3. extend undo packaging beyond deletion to replacement/paste/composition transactions;
4. expose/validate selection-union behavior in the real surface input path;
5. decide whether parallel arrays are enough or an atomic snapshot handle is required;
6. strengthen full CommonMark oracle coverage for delimiter-run reuse and pathological nesting;
7. keep reference links/images/entities/autolinks/inline math/footnotes/HTML out of scope until the base activation gate is green.

## Recommendation

Proceed to the phase 74 activation-readiness audit. Treat the container deletion residual as evidence that phase 68's narrow product decision is provisional, not settled. Phase 73 makes this more important, not less: once packaged as a native undo operation, a semantically wrong deletion still undo/restores bytes correctly while preserving the wrong user-facing structural semantics.
