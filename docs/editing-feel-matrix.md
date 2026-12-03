# Core editing-feel compatibility matrix

Date: 2026-12-04
Status: first automated baseline

## Purpose

This matrix turns the R04/R05/R06 Typora evidence into executable browser regressions for the token-authoritative editor. It measures the actual Markdown-module hybrid editor rather than the standalone token spike fixture.

Run:

```bash
npm run test:editing-feel
```

Machine-readable output: `evidence/editing-feel-matrix.json`.

## First baseline

Initial corrected baseline: **11/14 pass**.

Passing coverage:

1. ATX heading remains literal while typing and converts on Enter.
2. Bullet and quote prefixes transform immediately.
3. Strong and link inline constructs transform continuously.
4. Local caret expansion reveals inline delimiter atoms; broad selection suppresses expansion.
5. Adjacent simple typing is grouped into one undo unit in the tested sequence.
6. Paste is one undo unit.
7. Hybrid→source→hybrid mode switching alone does not create an undo step.

Initial failures:

| Case | Typora evidence | Baseline behavior |
|---|---|---|
| `open-bracket-autopairs` | default profile pairs `[` as `[]` | inserts only `[` |
| `open-paren-autopairs` | default profile pairs `(` as `()` | inserts only `(` |
| `source-edit-undoable-after-returning-hybrid` | source edit participates in global hybrid undo after return | undo after return does not remove the source edit |

## Methodological note

The first draft of the matrix accidentally read source mode before measuring hybrid visual state. Because returning to hybrid correctly reparses canonical Markdown, that measurement order itself transformed headings and contaminated results. The matrix now captures hybrid visual state before entering source mode. This is an important testing rule for hybrid editors: observation through mode switching can mutate the timing-sensitive state being measured.
