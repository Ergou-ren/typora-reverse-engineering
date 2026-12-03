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

Current baseline: **14/14 pass**. The first corrected baseline was 11/14 before bracket/paren auto-pairing was implemented.

Passing coverage:

1. ATX heading remains literal while typing and converts on Enter.
2. Bullet and quote prefixes transform immediately.
3. Strong and link inline constructs transform continuously.
4. Local caret expansion reveals inline delimiter atoms; broad selection suppresses expansion.
5. Adjacent simple typing is grouped into one undo unit in the tested sequence.
6. Paste is one undo unit.
7. Hybrid→source→hybrid mode switching alone does not create an undo step.

Initially failing cases now covered:

| Case | Implemented behavior |
|---|---|
| `open-bracket-autopairs` | typing `[` inserts `[]` and places the caret inside in appropriate non-raw-text contexts |
| `open-paren-autopairs` | typing `(` inserts `()` and places the caret inside in appropriate non-raw-text contexts |
| `source-edit-undoable-after-returning-hybrid` | the current matrix passes this case; broader alternating source/hybrid undo sequences still need dedicated coverage |

Closing `]`/`)` overtype an existing auto-inserted closer instead of duplicating it, so typed link syntax such as `[x](u)` remains canonical.

## Methodological note

The first draft of the matrix accidentally read source mode before measuring hybrid visual state. Because returning to hybrid correctly reparses canonical Markdown, that measurement order itself transformed headings and contaminated results. The matrix now captures hybrid visual state before entering source mode. This is an important testing rule for hybrid editors: observation through mode switching can mutate the timing-sensitive state being measured.

## Implementation milestone — bracket/paren auto-pairing

The token-authoritative editor now implements the default-profile R04 pairing behavior for square brackets and parentheses in non-raw-text contexts. Typing an opener inserts the pair and places the caret inside; typing the matching closer over an existing closer moves past it without duplicating source characters. Raw code/math lines are excluded. The compatibility matrix now passes **14/14** initial cases.

Remaining limitation: pairing is intentionally conservative and context-dependent only at block granularity. Exact Typora behavior for selection wrapping, pairing before punctuation/word characters, escaped closers, inline-code spans, and deletion of empty pairs still needs additional probes and matrix rows.
