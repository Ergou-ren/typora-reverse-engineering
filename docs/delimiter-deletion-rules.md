# Inline delimiter deletion behavior rules

Date: 2026-12-02
Target: Typora macOS 1.14.16
Status: controlled probe evidence collected; initial clean-room transaction rule implemented in the single-paragraph spike

## Scope

This supplement to R05/R04 asks what happens when Backspace or forward Delete is applied at hidden inline Markdown delimiter positions in hybrid mode.

Clean-room boundary: this records externally observable text outcomes only. It does not inspect or copy Typora implementation.

## Evidence

Probe runner: `experiments/run_delimiter_deletion.py`  
Machine-readable results: `evidence/r05-delimiter-deletion-results.json`

Method: open controlled Markdown, move logically through hybrid positions using R05 arrow-position behavior, delete once, explicitly save, and compare resulting Markdown.

## Strong delimiter results

Fixture: `aa **bb** cc`

| Probe | Result | Interpretation |
|---|---|---|
| Backspace after either opening `*` | `aa *bb** cc` | one delimiter character is deleted, not the whole construct |
| forward Delete before either opening `*` | `aa *bb** cc` | forward/backward deletion are character-level symmetric |
| Backspace after either closing `*` | `aa **bb* cc` | one closing delimiter character is deleted |
| forward Delete before either closing `*` | `aa **bb* cc` | same character-level result |

Control insertion at logical position inside bold produced `aa **bXb** cc`, confirming the caret positions used by the probes were real inline positions.

## Inline-code results

Fixture: `` `bc` ``

| Probe | Result |
|---|---|
| delete opening backtick | ``bc` `` |
| delete closing backtick | `` `bc`` |

Inline-code delimiters are also individually deletable source characters.

## Link results

Fixture: `[x](u)`

| Probe | Result |
|---|---|
| delete opening `[` | `x](u)` |
| delete closing `]` | `[x(u)` |
| delete opening `(` | `[x]u)` |
| delete closing `)` | `[x](u` |

Link syntax characters are individually deletable. There is no evidence in these probes that Typora treats the entire link delimiter structure as an indivisible atom.

## High-confidence behavior rule

For tested simple strong, inline-code, and link constructs:

> Hidden delimiter characters are real editable logical characters. Backspace/Delete removes one character at the corresponding source position; it does not automatically unwrap the whole inline construct.

After deletion, the remaining source is reinterpreted according to the now-current inline token structure. For example, deleting one opening strong delimiter from `**bb**` leaves `*bb**`, which can tokenize as emphasis `*bb*` plus a literal trailing `*`, rather than simply preserving a broken strong node.

## Implemented spike consequence

The single-paragraph spike now uses a paragraph-local retokenization transaction after document-changing edits:

1. serialize the paragraph's current text + syntax-token stream;
2. tokenize that source again;
3. if the inline shape changed, replace the paragraph with the retokenized shape;
4. preserve the logical caret position approximately;
5. let ProseMirror history treat the user edit plus normalization as one undo unit.

Observed result in the spike:

- deleting one opening strong delimiter produces source ``aa *bb** cc [x](u) and `code```;
- the stale strong mark disappears;
- the surviving valid emphasis `*bb*` becomes an emphasis construct;
- one undo restores the original exact strong source and token nodes.

This is still a spike rule, not a final Typora-compatible input pipeline. R04 already showed that normal typed input cannot be implemented as naive full-document reparsing after every keystroke. Production design should reparse or normalize the smallest affected inline/block range and must preserve Enter-boundary behavior.

## Limitations and unknowns

- Probes covered simple single-line strong/code/link cases only.
- Nested emphasis, malformed pre-existing source, multi-character links, selections across delimiters, paste, and undo grouping in Typora were not exhaustively probed.
- The exact visual/rendering state immediately after deletion was not captured; the saved Markdown is the primary evidence.
- The spike's whole-paragraph retokenization is intentionally crude and not suitable as the final architecture.
- Deletion policy for multi-character delimiter pairs in nested constructs remains unresolved.
