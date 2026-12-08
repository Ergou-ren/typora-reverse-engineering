// Pure PDF excerpt formatting, NFKC normalization, Markdown escaping, and
// relative path computation (ADR 0009 §2.5). No DOM, no pdf.js dependency.
import type { PlatformOS } from '../../platform/types'
import { normalizeWindowsVerbatimPath } from '../../platform/windowsPath'

/**
 * Normalizes Kangxi radicals (U+2F00–U+2FDF), CJK radicals supplement
 * (U+2E80–U+2EFF), CJK compatibility ideographs (U+F900–U+FAFF), and Latin
 * typographic ligatures (U+FB00–U+FB06) via Unicode NFKC while preserving
 * fullwidth CJK punctuation (`，`, `。`, `：`, `（`, `）`, etc.).
 */
export function normalizeExcerptText(text: string): string {
  return text.replace(/[\u2E80-\u2EFF\u2F00-\u2FDF\uF900-\uFAFF\uFB00-\uFB06]/g, (ch) =>
    ch.normalize('NFKC'),
  )
}

/**
 * Collapses line breaks to spaces and escapes Markdown-special characters so
 * arbitrary selected PDF text cannot break the blockquote or trigger unintended
 * inline/block Markdown syntax.
 */
export function escapeMarkdownExcerpt(text: string): string {
  const collapsed = normalizeExcerptText(text)
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
  let escaped = collapsed.replace(/[\\*_`[\]<>~$|]/g, '\\$&')
  // Prevent block-start syntax inside the blockquote line (headings, lists).
  escaped = escaped
    .replace(/^(#{1,6})(\s)/, '\\$1$2')
    .replace(/^([-+])(\s)/, '\\$1$2')
    .replace(/^(\d+)\.(\s)/, '$1\\.$2')
  return escaped
}

function normalizeLocalSlashes(raw: string, os: PlatformOS): string {
  if (os !== 'windows') {
    const isAbs = raw.startsWith('/')
    const parts: string[] = []
    for (const seg of raw.split('/')) {
      if (seg === '' || seg === '.') continue
      if (seg === '..') {
        if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
        else if (!isAbs) parts.push('..')
        continue
      }
      parts.push(seg)
    }
    return (isAbs ? '/' : '') + parts.join('/')
  }
  const p = normalizeWindowsVerbatimPath(raw).replace(/\\/g, '/')
  const driveMatch = /^([a-zA-Z]:)(\/|$)/.exec(p)
  const uncMatch = !driveMatch ? /^(\/\/[^/]+\/[^/]+)(\/|$)/.exec(p) : null
  const prefix = driveMatch ? driveMatch[1] : uncMatch ? uncMatch[1] : ''
  const rest = driveMatch ? p.slice(2) : uncMatch ? p.slice(prefix.length) : p
  const isAbs = Boolean(uncMatch) || rest.startsWith('/')
  const parts: string[] = []
  for (const seg of rest.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!isAbs) parts.push('..')
      continue
    }
    parts.push(seg)
  }
  if (uncMatch) return parts.length > 0 ? `${prefix}/${parts.join('/')}` : `${prefix}/`
  return prefix + (isAbs ? '/' : '') + parts.join('/')
}

function splitRoot(normPath: string, os: PlatformOS): { root: string; parts: string[] } {
  if (os === 'windows') {
    const driveAbs = /^([a-zA-Z]:)\//.exec(normPath)
    if (driveAbs) {
      const rest = normPath.slice(3)
      return { root: driveAbs[1].toLowerCase() + '/', parts: rest ? rest.split('/') : [] }
    }
    const uncAbs = /^(\/\/[^/]+\/[^/]+)(\/|$)/.exec(normPath)
    if (uncAbs) {
      const rest = normPath.slice(uncAbs[1].length).replace(/^\/+/, '')
      return { root: uncAbs[1].toLowerCase() + '/', parts: rest ? rest.split('/') : [] }
    }
  }
  if (normPath.startsWith('/')) {
    const rest = normPath.slice(1)
    return { root: '/', parts: rest ? rest.split('/') : [] }
  }
  return { root: '', parts: normPath ? normPath.split('/') : [] }
}

/**
 * Computes a relative POSIX path from the directory containing `fromDocPath`
 * to `targetPath`. When `fromDocPath` is `null` (untitled document) or on a
 * different filesystem root, returns the normalized absolute `targetPath` with
 * `isRelative: false`.
 */
export function computeRelativePath(
  fromDocPath: string | null,
  targetPath: string,
  os: PlatformOS = 'mac',
): { path: string; isRelative: boolean } {
  const normTarget = normalizeLocalSlashes(targetPath, os)
  if (!fromDocPath) {
    return { path: normTarget, isRelative: false }
  }
  const normFrom = normalizeLocalSlashes(fromDocPath, os)
  const fromSplit = splitRoot(normFrom, os)
  const targetSplit = splitRoot(normTarget, os)
  if (fromSplit.root !== targetSplit.root || fromSplit.parts.length === 0) {
    return { path: normTarget, isRelative: false }
  }
  // Directory containing `fromDocPath` (drop the Markdown filename segment).
  const fromDirParts = fromSplit.parts.slice(0, -1)
  const targetParts = targetSplit.parts

  let common = 0
  while (
    common < fromDirParts.length &&
    common < targetParts.length &&
    fromDirParts[common] === targetParts[common]
  ) {
    common++
  }

  const up = new Array<string>(fromDirParts.length - common).fill('..')
  const down = targetParts.slice(common)
  const rel = [...up, ...down].join('/')
  return { path: rel || '.', isRelative: true }
}

function encodeLinkPath(path: string): string {
  let out = ''
  for (let i = 0; i < path.length; i++) {
    const ch = path[i]
    const code = path.charCodeAt(i)
    if (ch === '%') out += '%25'
    else if (ch === '#') out += '%23'
    else if (ch === '\\') out += '%5C'
    else if (ch === '<') out += '%3C'
    else if (ch === '>') out += '%3E'
    else if (code <= 0x1f || code === 0x7f) {
      out += `%${code.toString(16).toUpperCase().padStart(2, '0')}`
    } else {
      out += ch
    }
  }
  return out
}

/**
 * Formats a Markdown link destination matching `imageMarkdown` (CommonMark):
 * percent-encodes literal `%`, `#`, `<`, `>`, and control characters in the
 * path portion before appending `#fragment` so `parseMarkdownLinkTarget`
 * round-trips them cleanly; wraps destinations containing whitespace or
 * parentheses in `<...>`.
 */
export function formatMarkdownLinkDest(path: string, fragment?: string): string {
  const encodedPath = encodeLinkPath(path)
  const full = fragment ? `${encodedPath}#${fragment}` : encodedPath
  if (/[\s()<>]/.test(full)) {
    return `<${full}>`
  }
  return full
}

function fileBaseName(path: string, os: PlatformOS = 'mac'): string {
  const norm = os === 'windows' ? normalizeWindowsVerbatimPath(path).replace(/\\/g, '/') : path
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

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
  const safeLabel = params
    .linkLabel(fileName, params.page)
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
  const dest = formatMarkdownLinkDest(path, `page=${params.page}`)
  return {
    markdown: `> ${body}\n>\n> —— [${safeLabel}](${dest})`,
    usedAbsolutePath: !isRelative,
  }
}
