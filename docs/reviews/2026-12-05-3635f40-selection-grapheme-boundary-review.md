# Review: selection invariance and grapheme boundaries, phase 143

Reviewed commit: `3635f40` (`Verify selection and grapheme boundaries`).
Review date: 2026-12-05.

Evidence inspected directly: `evidence/selection-grapheme-boundary-matrix.md`.

## Verdict

Phase 143 closes two important controlled-harness evidence gaps: reject/failure selection invariance and stronger Unicode/grapheme/CRLF boundary conversion checks.

The evidence is substantially better than the earlier representative booleans. Conditional GO correctly remains suspended because atomic rollback after externally visible mutation begins and controlled-transition-specific observer mediation remain open.

## Selection invariance

The matrix now compares exact before/after selection tuples rather than merely reporting `selectionRemapOK=true`:

- UTF-16 anchor/active;
- direction;
- canonical anchor/active where representable;
- caret canonical position;
- equality of unrepresentable hidden-delimiter failure state (`-1`) instead of hiding it.

This is appropriate for the custom non-`NSTextView` surface. It correctly avoids pretending that AppKit affinity/granularity are meaningful on this surface.

## Unicode/grapheme boundaries

The conversion matrix is strong for the narrow rows because it scans every UTF-8/UTF-16 offset in both directions against hard-coded valid/invalid boundary sets. The coverage includes astral characters, combining sequences, CRLF interiors, and mixed CJK/astral text.

One limitation remains: these rows use direct text where projected text equals source, so they validate conversion discipline but do not by themselves prove mapping through hidden delimiters. Earlier transition rows cover some of that separately; future combined rows should exercise both simultaneously.

## What remains open

- failure after an externally visible mutation side effect begins;
- rollback or never-visible proof for begun mutation;
- controlled-transition-specific callback/observer mediation;
- mixed-state read protection during actual mutation.

## Recommendation

Proceed with phase 144 begun-side-effect injection. The remaining atomicity question is now the central one: validation and exactness are improving, but atomic transition semantics cannot be established until begun mutation is either rolled back exactly or proven never externally visible.
