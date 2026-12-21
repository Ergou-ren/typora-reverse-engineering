// Pure EPUB excerpt formatting and fragment encoding (ADR 0016 §2.3, Issue #153).
// Reuses `../shared/excerpt` for Markdown escaping, NFKC normalization, relative
// POSIX path computation, and CommonMark link destination encoding.
import type { PlatformOS } from '../../platform/types'
import {
  computeRelativePath,
  escapeMarkdownExcerpt,
  escapeMarkdownLinkLabel,
  fileBaseName,
  formatMarkdownLinkDest,
  normalizeExcerptText,
} from '../shared/excerpt'

export { computeRelativePath, escapeMarkdownExcerpt, formatMarkdownLinkDest, normalizeExcerptText }

/**
 * Encodes an EPUB CFI value for safe inclusion in a Markdown link `#fragment`
 * query parameter (`cfi=...`). Also percent-encodes `(` and `)` so the CFI
 * itself never triggers CommonMark `<...>` wrapping unless the file path needs it.
 */
export function encodeEpubCfiParam(cfi: string): string {
  return encodeURIComponent(cfi.trim()).replace(/[()]/g, (ch) => (ch === '(' ? '%28' : '%29'))
}

/**
 * Builds the canonical `#spine=<0-based>&cfi=<encoded>` fragment string for an
 * EPUB excerpt link (ADR 0016 §2.3, Issue #153).
 */
export function buildEpubLocationFragment(spineIndex: number, cfi?: string | null): string {
  const safeSpine = Number.isInteger(spineIndex) && spineIndex >= 0 ? spineIndex : 0
  const trimmedCfi = cfi?.trim() ?? ''
  if (!trimmedCfi) return `spine=${safeSpine}`
  return `spine=${safeSpine}&cfi=${encodeEpubCfiParam(trimmedCfi)}`
}

export interface FormatEpubExcerptParams {
  text: string
  epubPath: string
  /** 0-based EPUB spine index. */
  spineIndex: number
  /** Human-readable chapter title (falls back via `chapterFallback` when blank). */
  chapterTitle: string
  /** Optional EPUB Canonical Fragment Identifier for exact paragraph jump. */
  cfi?: string | null
  /** Target Markdown document path, or `null` when untitled. */
  targetMarkdownPath: string | null
  /** Localized fallback chapter label when `chapterTitle` is blank (1-based `n`). */
  chapterFallback: (chapterNumber: number) => string
  /** Localized link text formatter, e.g. `{file}，{chapter}` or `{file}, {chapter}`. */
  linkLabel: (fileName: string, chapterLabel: string) => string
  /** Host OS semantics for path separators (`windows` treats `\` as separator; POSIX keeps `\` literal). */
  os?: PlatformOS
}

export interface FormattedEpubExcerpt {
  markdown: string
  usedAbsolutePath: boolean
}

/**
 * Formats an EPUB text selection into the ADR 0016 §2.3 Markdown blockquote
 * excerpt with a chapter + CFI link back to the source EPUB.
 */
export function formatEpubExcerpt(params: FormatEpubExcerptParams): FormattedEpubExcerpt {
  const os = params.os ?? 'mac'
  const body = escapeMarkdownExcerpt(params.text)
  const { path, isRelative } = computeRelativePath(params.targetMarkdownPath, params.epubPath, os)
  const fileName = fileBaseName(params.epubPath, os)
  const cleanChapter = params.chapterTitle.replace(/\r\n|\r|\n/g, ' ').trim()
  const chapterLabel = cleanChapter || params.chapterFallback(params.spineIndex + 1)
  const safeLabel = escapeMarkdownLinkLabel(params.linkLabel(fileName, chapterLabel))
  const fragment = buildEpubLocationFragment(params.spineIndex, params.cfi)
  const dest = formatMarkdownLinkDest(path, fragment)
  return {
    markdown: `> ${body}\n>\n> —— [${safeLabel}](${dest})`,
    usedAbsolutePath: !isRelative,
  }
}
