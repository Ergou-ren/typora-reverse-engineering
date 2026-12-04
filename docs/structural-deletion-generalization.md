# Structural deletion generalization decision gate

Status: **narrow extension approved for oracle design only; broad structural editing remains no-go**. This document decides how far the phase75/76 block-aware structural deletion prototype may generalize. It does not activate production behavior and does not implement a broad structural editor.

Machine evidence: `evidence/inline-structural-generalization-report.md`.

## Scanner representation audit

The current scanner representation is sufficient for the narrow same-kind continuation matrix but not for generalized structural editing:

- `ScanLine.container_chain` is `Vec<(ContainerKind, usize)>`. It records an ordered chain of container kinds and per-family depths, but not a stable frame identity, marker width, continuation indent, or tree node path.
- `container_continuation` currently depends on exact chain equality plus line kind/nonblank checks. This intentionally fails mixed quote/list continuations because list/quote continuation state is not carried as a unified tree frame stack.
- `ContainerBlock` extents are flattened by kind/depth. In mixed nesting they can split per line or overlap without exposing parent/child ownership precisely enough for structural rewrite.
- marker holes are byte ranges without linkage back to the chain segment, line index, or frame that owns them. The structural planner therefore cannot know which marker may be rewritten safely.
- byte-range expansion can coincidentally produce the right narrow result, but it cannot distinguish structural rewrite ownership from ordinary text bytes.

Conclusion: mixed nested containers and multi-paragraph payload require a **block/tree-level edit planner** and richer scanner frame identity. They must not be implemented by expanding byte deletion ranges.

## Category decisions

| Category | Current observation | Structural risk | Decision |
|---|---|---|---|
| Exact full single-line construct with trailing sibling (`> **a** tail`) | ownership `2..7`; diagnostic deletion `>  tail`; quote depth remains 0; structural planner rejects `NonSpanningConstruct` | Low for exact selection, but exact-range provenance and spacing behavior remain product decisions. A one-byte-beyond selection currently expands ownership to `2..8` and removes the space before `tail`, proving boundary oracle is necessary. | **Approve as the only narrow extension**: treat exact full single-line construct deletion as ordinary inline deletion, not block-aware container rewrite. The phase78 executable oracle is now required and present. |
| Same-line partial content deletion | ownership `4..5`; diagnostic residual `> **\n> b**`; quote line structure remains separate | Low because no newline/marker byte is deleted, though inline ownership/selection semantics still apply. | **Keep ordinary non-structural deletion** for same-line partial ranges. |
| Cross-line partial content deletion | ownership `4..6`; diagnostic residual `> **> b**`; two source lines merge into one quote line | High: byte inverse succeeds while structural meaning is wrong. Selection restoration and subsequent parsing become ambiguous. | **Must fail closed** whenever a non-exact/partial ownership range intersects interior line-ending bytes or structural marker holes. |
| Mixed nested quote/list (`> - **a\n>   b**`, `- > **a\n  > b**`) | explicit shadow currently emits no construct; scanner fails before planner | High: flat chain/per-family depth lacks unified frame identity and continuation indent ownership. | **Keep fail-closed**. Do not extend by byte-range expansion. Requires scanner tree-frame representation plus block/tree edit planner. |
| Multi-paragraph container payload (`> **a\n>\n> b**`) | no cross-paragraph construct; scanner fails before planner | High: deletion is a block operation across paragraph boundaries, not an inline-construct ownership operation. | **Keep fail-closed/out of inline scope**. Requires block/tree-level planner if ever supported. |

## Route risk comparison

| Route | Byte inverse | Parse-state correctness | Visible result | Selection restoration | Undo packaging risk |
|---|---|---|---|---|---|
| Ordinary exact single-line deletion | straightforward single/disjoint range inverse | likely stable for quote depth, pending oracle | may leave double whitespace (`>  tail`); needs product decision | canonical endpoints mostly survive because newline/markers unchanged | low |
| Ordinary same-line partial deletion | straightforward | stable if no structural bytes intersect | expected inline text deletion | existing canonical-backed restoration applies | low |
| Cross-line partial byte deletion | byte-exact but misleading | **unstable/wrong** because lines merge | can corrupt marker semantics and subsequent projection | endpoints may become unrepresentable | high even though undo bytes restore |
| Byte expansion into mixed containers | byte-exact but unsafe | cannot prove parent/child structural correctness | marker visibility/hierarchy may be wrong | high fallback risk | high because inverse order does not encode tree operations |
| Block/tree-level planner | can be byte-exact if inverse snapshots include structural rewrite | required direction for mixed/multi-paragraph | can normalize visible structure deliberately | needs endpoint mapping across tree rewrite | medium-high; needs operation metadata beyond byte ranges |

## Executable oracles required before any extension

1. **Trailing sibling exact-boundary oracle**: exact full construct deletion removes only construct bytes; one visual byte beyond exact content must not silently capture trailing sibling bytes; residual whitespace is either preserved intentionally or normalized by explicit contract.
2. **Partial structural-intersection oracle**: same-line partial deletion allowed; any partial range intersecting `LineEnding` or `BlockMarker` holes fails closed before edit/undo registration. Implemented in phase78 for the shadow selection-union model.
3. **Mixed-frame scanner oracle**: quote/list chain includes stable frame identity, continuation indentation, marker ownership, lazy continuation behavior, and termination cases before any mixed support.
4. **Tree planner oracle**: parent/child container rewrite output, subsequent parse state, selection endpoint mapping, undo/redo ordering, and replacement behavior for mixed/multi-paragraph cases.
5. **Undo integration oracle**: any newly allowed ordinary/structural operation must be packaged as one native UndoManager operation with canonical-backed selection snapshots.

## Final decision

- **Extended narrowly in phase78**: exact full single-line inline construct deletion with trailing sibling text is ordinary inline deletion rather than block-aware structural rewrite, backed by the boundary oracle.
- **Safety gate added in phase78**: partial/cross-line ownership that intersects interior line endings or marker holes fails closed instead of being treated as ordinary byte deletion.
- **Continue fail-closed**: mixed nested quote/list and multi-paragraph container payloads. These require scanner frame identity plus a block/tree-level structural edit planner.
- **Do not expand byte ranges** as a substitute for tree-aware structural editing.

No production activation is implied. Production projection and user-visible behavior remain unchanged.

## Phase78 update — boundary oracle and partial guard implemented

The trailing-sibling oracle matrix now covers quote, list, root, Unicode, and CRLF rows. Exact full single-line construct deletion does not capture trailing sibling bytes: ownership ends at `close_end`. A selection one visual byte beyond exact content includes exactly that selected visible byte (`close_end + 1`) and no additional sibling byte. Residual spacing is explicit and preserved; no normalization is implied.

The cross-line partial structural-intersection guard is now implemented in the shadow selection-union model. Non-exact selections whose canonical ownership intersects `LineEnding` or `BlockMarker` spans fail closed as `CrossesContainerStructure` / FFI `-6`. Exact full construct-content selections remain available for structural deletion planning. Same-line partial ordinary deletion remains allowed.
