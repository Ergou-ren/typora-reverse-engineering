// Pure shared helpers for CommonMark reference links & images (ADR 0012 §2.4).
// Zero DOM or CodeMirror view dependencies so both the editor and export
// renderer (ADR 0006 §2.1) share the exact same label normalization rules.

/** Unicode multi-character case-folding table per CommonMark §4.7. */
const CASE_FOLD_MULTI: Record<string, string> = {
  ß: 'ss',
  ẞ: 'ss',
  ﬀ: 'ff',
  ﬁ: 'fi',
  ﬂ: 'fl',
  ﬃ: 'ffi',
  ﬄ: 'ffl',
  ﬅ: 'st',
  ﬆ: 'st',
}

/**
 * CommonMark link label normalization (§4.7): Unicode case fold, trim leading
 * and trailing whitespace, and collapse consecutive internal whitespace to a
 * single ASCII space.
 */
export function normalizeLinkLabel(label: string): string {
  const folded = label.replace(/[ßẞﬀﬁﬂﬃﬄﬅﬆ]/g, (c) => CASE_FOLD_MULTI[c])
  return folded.trim().replace(/\s+/g, ' ').toLowerCase()
}

export interface LinkRefDef {
  /** Exact source text of the `URL` child in `LinkReference` (e.g. `https://a.com` or `<my img.png>`). */
  rawDest: string
  /** Optional title text with surrounding quotes/parens stripped, or null. */
  title: string | null
}

export type LinkRefMap = ReadonlyMap<string, LinkRefDef>

export const EMPTY_LINK_REFS: LinkRefMap = new Map()

export function linkRefMapsEqual(a: LinkRefMap, b: LinkRefMap): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const [k, av] of a) {
    const bv = b.get(k)
    if (!bv || av.rawDest !== bv.rawDest || av.title !== bv.title) return false
  }
  return true
}
