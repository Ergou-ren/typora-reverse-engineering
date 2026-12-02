# Round-trip regression matrix — canonical preservation

Date: 2026-12-02  
Scope: R03 mode-sync fixtures under the canonical block identity tracker  
Implementation under test: `prototype/src/lib/canonicalDocument.ts`  
Browser matrix: `prototype/scripts/smoke-test.mjs`

## 1. Purpose

This matrix extends the first transaction-aware preservation milestone from the sample document to the controlled R03 fixture family. It verifies two distinct properties:

1. **Untouched round trip:** loading a fixture in hybrid mode and switching to source mode must reproduce the exact file bytes.
2. **Localized edit preservation:** editing one top-level block must not invalidate or reserialize unrelated top-level blocks.

The matrix also records whether the canonical tracker stays in `identity` mode rather than degrading to semantic/LCS fallback.

## 2. Untouched round trips

| Fixture | Top-level reused blocks | Preservation mode | Byte-exact hybrid → source |
|---|---:|---|---|
| `mode-sync-valid.md` | 11/11 | identity | yes |
| `mode-sync-malformed.md` | 6/6 | identity | yes |
| `mode-sync-inline.md` | 5/5 | identity | yes |
| `mode-sync-longline.md` | 1/1 | identity | yes |

This is stronger than the initial prototype behavior: valid, malformed, inline-heavy, and long-line inputs all survived hybrid initialization and mode switching without normalization.

## 3. Localized edit matrix

Each case loads a fresh fixture, types one character into the first rendered paragraph, and inspects the canonical preservation state before switching to source mode.

| Fixture | Reused blocks after edit | Dirty blocks | Preservation mode | Additional source invariant |
|---|---:|---:|---|---|
| `mode-sync-valid.md` | 10/11 | 1 | identity | table separator, image destination, and code fence spelling remain exact |
| `mode-sync-malformed.md` | 5/6 | 1 | identity | unclosed-link text and code fence spelling remain exact |
| `mode-sync-inline.md` | 4/5 | 1 | identity | nested inline/link paragraph and quote spelling remain exact |
| `mode-sync-longline.md` | 0/1 | 1 | identity | the edit appears in source mode; no unrelated block exists to reuse |

The long-line case is the expected lower bound: because the whole fixture is one top-level paragraph, editing that paragraph correctly leaves zero clean blocks.

## 4. Fallback coverage

Unit coverage in `prototype/src/test/canonicalDocument.test.ts` includes a forced identity-count mismatch. In that case the store returns `mode: 'semantic-fallback'` and uses the older semantic/LCS preservation adapter rather than splicing source text through an invalid identity mapping.

This is intentional conservative behavior: fallback is preferable to incorrect byte-level preservation when the ProseMirror block sequence cannot be validated against source and serializer block sequences.

## 5. Harness correction

While expanding the matrix, the browser harness was corrected to scope CodeMirror selectors to `.source-editor`. Milkdown/Crepe can embed CodeMirror inside hybrid code blocks, so unscoped `.cm-editor` and `.cm-line` selectors were ambiguous for fixtures containing fenced code.

## 6. Result

Current verification:

```text
npm test       — 11/11 unit tests passed
npm run smoke  — PASS, including all matrix rows above
```

No preservation implementation gap was exposed by this matrix. The remaining known limitations are architectural rather than fixture regressions: preservation remains top-level-block granular, serializer whitespace gaps are still used after edits, and nested list/table/inline spans do not yet have independent identity.
