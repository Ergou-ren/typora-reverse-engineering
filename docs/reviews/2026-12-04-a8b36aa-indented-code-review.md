# Review: complex block fidelity phase 9 (`a8b36aa`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`a8b36aa`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/a8b36aa40dc17ffc94138dd6aca370a00740ba7f) — group indented code across blank lines

## Scope

Replacement phase 9 after the withdrawn endpoint task: blank-line-separated indented-code chunks should belong to one structural code block while canonical source remains byte-for-byte stable. Also in scope: unindented exit behavior, literal math-shaped lines inside continuation, paste behavior, and undo.

## Validation performed

- `npm test`: 11 files, 144/144 tests passed.
- `npm run lint`: exit 0; existing warnings only.
- `npm run build`: exit 0.
- `node scripts/token-transaction-matrix.mjs`: PASS; 101 snapshots, 21 paste assertions.
- `npm run smoke`: PASS.
- `npm run test:editor-desktop`: two reviewer attempts failed before the phase 9 assertions in harness startup/mode-switch waits (first initial hybrid readiness, second source-editor wait despite a resolved visible node). Because the same harness passed in the development environment and the failures occurred before scoped behavior, these are treated as residual harness instability rather than evidence of a phase 9 product regression.
- A small reviewer browser probe also hit a cold `domcontentloaded` timeout in this environment; no full editing-feel rerun is claimed here. The token matrix did complete successfully, so browser harnesses are not uniformly broken.
- Reviewer parser probes confirmed:
  - `    code\n\n\n    more` groups as one `codeBlock` and round-trips.
  - `\tcode\n\n\tmore` groups as one `codeBlock` and round-trips.
  - multiple blank-line-separated chunks (`code`/`more`/`end`) group as one `codeBlock` and round-trip.
  - `para\n    code` does not incorrectly turn the first indented continuation into code; after a blank boundary, later indented text can still become code.
- Additional browser-matrix validation is recorded below where completed.

## Positive observations

- The root cause analysis matches the implementation: suffix length was previously used as a hard code-block boundary even for indented chunks.
- The implementation is small and preserves the existing fence separation behavior by limiting the exception to structurally indented `code-line` leaves.
- Typora evidence is meaningful for the core behavior: accessibility geometry shows `code` and `more` sharing the same rendered code container, while unindented text does not.
- The intentional deviation is correctly documented: the clone preserves original blank-line bytes instead of copying Typora's edit-time normalization of internal blank lines to four spaces.
- Unit, editing-feel, token, and Electron coverage all include the key behavioral invariants rather than relying only on snapshots: one code block, zero math blocks, canonical roundtrip, literal paste, and undo.

## Findings

### 1. P3 — whitespace-only separator lines still split the indented code structure

Reviewer parser probes show that whitespace-only separator lines do not yet participate in the new grouping:

The reviewer-probed inputs were `'    code\n   \n    more'` (three spaces on the middle line) and `'    code\n    \n    more'` (four spaces on the middle line). Both currently produce separate top-level text-like nodes instead of one continuous indented `codeBlock`, although canonical source round-trips. This is broader than the development session's note about four-space blank continuations: even a separator containing fewer than four spaces is a blank line in Markdown and should normally separate indented chunks without splitting the indented code block.

This is an edge case rather than a regression in the main empty-blank-line behavior. It should be fixed in a follow-up scanner/classification pass, preserving exact whitespace bytes while not treating whitespace-only blank lines as ordinary text blocks.

### 2. P3 — internal blank lines remain structurally implicit rather than editable rows

The grouped block preserves canonical bytes through suffixes, but blank lines inside the code block are not independent editable rows. That limitation is explicitly disclosed by the development session and is acceptable for this phase, but it means grouping fidelity is currently structural/rendering fidelity more than full editing fidelity. Future complex-block editing work should define caret entry, selection, paste, and editing behavior for these internal blank regions.

### 3. P3 — nested-container indented code remains outside the demonstrated scope

The new predicate recognizes only structurally indented top-level `code-line` leaves (`prefix === '    '` or `'\t'`). Reviewer probes of nested shapes indicate that list/quote-indented code paths use different representations and were not proven by this phase. This does not invalidate the top-level fix, but the documentation should not be read as full nested-container code-block fidelity.

## Recommended follow-up ordering

1. Accept the main empty-blank-line top-level fix in `a8b36aa`.
2. In a later scanner pass, handle whitespace-only blank separator lines without rewriting their bytes.
3. Define editable representation/position semantics for internal blank lines before complex block editing relies on them.
4. Treat nested list/quote indented-code grouping as future complex-block work, with dedicated probes.

## Overall assessment

`a8b36aa` correctly fixes the primary phase 9 defect: ordinary blank-line-separated top-level indented chunks now form one structural code block, remain literal for math-shaped content, and round-trip byte-for-byte. The Typora probe evidence and intentional deviation are clearly documented. Remaining issues are edge-case whitespace-only separators, non-editable internal blank representation, and nested-container coverage rather than failures of the main scoped behavior.
