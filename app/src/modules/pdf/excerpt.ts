// Pure PDF excerpt formatting (ADR 0009 §2.5). Re-exports shared pure excerpt
// helpers from `../shared/excerpt` so existing callers and tests stay unchanged.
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

export interface FormatPdfExcerptParams {
  text: string
  pdfPath: string
  /** 1-based PDF page number. */
  page: number
  /** Target Markdown document path, or `null` when untitled. */
  targetMarkdownPath: string | null
  /** Localized link text formatter, e.g. `论文名.pdf，第 12 页` or `paper.pdf, p. 12`. */
  linkLabel: (fileName: string, page: number) => string
  /** Host OS semantics for path separators (`windows` treats `\` as separator; POSIX keeps `\` literal). */
  os?: PlatformOS
}

export interface FormattedPdfExcerpt {
  markdown: string
  usedAbsolutePath: boolean
}

/**
 * Formats a PDF text selection into the ADR 0009 §2.5 Markdown blockquote
 * excerpt with a page-targeted link back to the source PDF.
 */
export function formatPdfExcerpt(params: FormatPdfExcerptParams): FormattedPdfExcerpt {
  const os = params.os ?? 'mac'
  const body = escapeMarkdownExcerpt(params.text)
  const { path, isRelative } = computeRelativePath(params.targetMarkdownPath, params.pdfPath, os)
  const fileName = fileBaseName(params.pdfPath, os)
  const safeLabel = escapeMarkdownLinkLabel(params.linkLabel(fileName, params.page))
  const dest = formatMarkdownLinkDest(path, `page=${params.page}`)
  return {
    markdown: `> ${body}\n>\n> —— [${safeLabel}](${dest})`,
    usedAbsolutePath: !isRelative,
  }
}
