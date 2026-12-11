// Pure shared helpers for GFM-style footnotes (ADR 0012 §2.3).
// No DOM, no CM6 — testable in Node and importable by both hybrid.ts and
// renderHtml.ts so the two can never drift.

/** Characters that may appear inside a footnote id: a-z A-Z 0-9 _ - */
export const FOOTNOTE_ID_RE = /^[a-zA-Z0-9_-]+$/

/** Normalize a footnote id for comparison: lowercase, trim. */
export function normalizeFootnoteId(id: string): string {
  return id.trim().toLowerCase()
}

/**
 * Returns the footnote id from an inline `[^id]` token text, or null.
 * `token` must be the exact source text of the whole FootnoteRef node
 * (i.e. `[^id]`).
 */
export function footnoteRefId(token: string): string | null {
  const m = /^\[\^([a-zA-Z0-9_-]+)\]$/.exec(token.trim())
  return m ? m[1] : null
}

/**
 * Returns the footnote id from the `[^id]:` marker at the start of a
 * FootnoteDefinition, or null.
 * `marker` must be the exact source text of the FootnoteDefinitionMark node.
 */
export function footnoteDefId(marker: string): string | null {
  const m = /^[ \t]{0,3}\[\^([a-zA-Z0-9_-]+)\]:/.exec(marker)
  return m ? m[1] : null
}
