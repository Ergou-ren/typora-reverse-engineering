// Export renderer core (ADR 0006 §2.1): syntax tree → HTML, pure functions,
// no DOM, no @codemirror/view. Uses the exact parser configuration of the
// editor via sharedMarkdownExtensions so the two can never drift.
import { parser } from '@lezer/markdown'
import type { SyntaxNode, Tree } from '@lezer/common'
import { decodeHTML } from 'entities'
import { sharedMarkdownExtensions, legacyParagraphTabs } from '../markdown/parserConfig'
import { alertTypeFromLine, type AlertType } from '../markdown/alertInfo'
import { t, type Key } from '../../i18n'
import { normalizeFootnoteId, footnoteRefId, footnoteDefId } from '../markdown/footnoteInfo'
import { normalizeLinkLabel as normalizeLabel } from '../markdown/linkRefInfo'
import { parseStandaloneImgTag } from '../markdown/images'
import type { EmojiNames } from '../markdown/emoji'
import { parseWikiLinkRaw, exportHeadingId, type ParsedWikiLink } from '../markdown/wikilink'

export interface ExportWikiLinkResolution {
  href: string | null
  label?: string
}

export interface RenderOptions {
  renderMath?: (tex: string, displayMode: boolean) => string
  resolveImage?: (dest: string) => string
  headingId?: (title: string) => string
  /** Resolves a parsed `[[...]]` WikiLink to an export `href` (or `null` when
   * unresolved) and optional display label (ADR 0017 §2.1). */
  resolveWikiLink?: (parsed: ParsedWikiLink) => ExportWikiLinkResolution | null
  highlight?: (code: string, lang: string) => string | null
  /** Shortcode name table (ADR 0012 §2.2); unknown names stay literal. */
  emojiNames?: EmojiNames | null
  /** 'pass' (default): raw HTML passes through per CommonMark. 'escape':
   * raw HTML renders as escaped text — for contexts where the output is
   * displayed but must not carry markup. */
  rawHtml?: 'pass' | 'escape'
}

export interface RenderResult {
  body: string
  title: string | null
  usesMath: boolean
  usesMermaid: boolean
}

const exportParser = parser.configure(sharedMarkdownExtensions)

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, '&quot;')
}

/** Escape text for use in a URL attribute: entities decoded, then percent-
 * encode characters not allowed in URLs, then html-escape. */
function escapeUrl(s: string): string {
  let out = ''
  for (const ch of decodeHTML(s)) {
    const cp = ch.codePointAt(0)!
    if (ch === '&') out += '&amp;'
    else if (ch === '<') out += '&lt;'
    else if (ch === '>') out += '&gt;'
    else if (
      cp <= 0x20 ||
      cp === 0x7f ||
      ch === '"' ||
      ch === '\\' ||
      ch === '[' ||
      ch === ']' ||
      ch === '\u0060'
    ) {
      out += '%' + cp.toString(16).toUpperCase().padStart(2, '0')
    } else if (cp > 0x7f) {
      for (const b of new TextEncoder().encode(ch)) {
        out += '%' + b.toString(16).toUpperCase().padStart(2, '0')
      }
    } else out += ch
  }
  return out
}

/** CommonMark label normalization: Unicode case fold + collapse whitespace. */
export { normalizeLabel }

interface Def {
  dest: string
  title: string | null
}

const MARKS = new Set([
  'HeaderMark',
  'EmphasisMark',
  'CodeMark',
  'LinkMark',
  'ListMark',
  'QuoteMark',
  'StrikethroughMark',
  'HighlightMark',
  'SuperscriptMark',
  'SubscriptMark',
  'TaskMarker',
  'TableDelimiter',
  'ProcessingInstructionMark',
  'CommentMark',
  'InlineMathMark',
  'BlockMathMark',
  'FrontMatterMark',
  'WikiLinkMark',
])

/** Strip one level of backslash escapes in link labels/destinations. */
function unescapeBackslash(s: string): string {
  return s.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1')
}

function decodePunctuation(s: string): string {
  return decodeHTML(unescapeBackslash(s))
}

interface Ctx {
  src: string
  defs: Map<string, Def>
  opts: RenderOptions
  usesMath: boolean
  usesMermaid: boolean
  headingIds: Set<string> | null
  /** Normalized footnote id → 1-based display number. Pre-computed before rendering. */
  fnIdToNumber: Map<string, number>
  /** Rendered reference anchors for each 1-based display number. */
  fnRefIds: string[][]
}

function headingIdAttr(title: string, ctx: Ctx): string {
  if (!ctx.headingIds) return ''
  const slug = (ctx.opts.headingId ?? exportHeadingId)(title)
  // Match findHeadingLine: a repeated heading resolves to its first occurrence.
  if (!slug || ctx.headingIds.has(slug)) return ''
  ctx.headingIds.add(slug)
  return ` id="${escapeAttr(slug)}"`
}

function text(node: SyntaxNode, ctx: Ctx): string {
  return ctx.src.slice(node.from, node.to)
}

function child(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let c = node.firstChild; c; c = c.nextSibling) if (c.name === name) return c
  return null
}

function children(node: SyntaxNode, name?: string): SyntaxNode[] {
  const out: SyntaxNode[] = []
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (!name || c.name === name) out.push(c)
  }
  return out
}

/** Is there a blank (whitespace-only) line in the source range? */
function hasBlankLine(ctx: Ctx, from: number, to: number): boolean {
  const seg = ctx.src.slice(from, to)
  if (!seg.includes('\n')) return false
  const lines = seg.split('\n')
  const blankish = (l: string) => /^(\s*>)*\s*$/.test(l)
  // First and last entries are partial lines; a blank middle line is decisive.
  for (let i = 1; i < lines.length - 1; i++) {
    if (blankish(lines[i])) return true
  }
  // The ends count only if the boundary itself is at a line edge; be lenient
  // — the container markers make exactness rare to matter here.
  if (lines.length > 1 && blankish(lines[0]) && from > 0 && ctx.src[from - 1] === '\n') return true
  if (
    lines.length > 1 &&
    blankish(lines[lines.length - 1]) &&
    to < ctx.src.length &&
    ctx.src[to] === '\n'
  )
    return true
  return false
}

function listIsLoose(list: SyntaxNode, ctx: Ctx): boolean {
  const items = children(list, 'ListItem')
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const blocks = children(item).filter((c) => c.name !== 'ListMark' && c.name !== 'QuoteMark')
    for (let j = 0; j + 1 < blocks.length; j++) {
      if (hasBlankLine(ctx, blocks[j].to, blocks[j + 1].from)) return true
    }
    // Blank line before the end of a non-final item is covered by the
    // inter-item gap; trailing blanks at the very end of the list don't count.
    if (i + 1 < items.length && hasBlankLine(ctx, item.to, items[i + 1].from)) return true
  }
  return false
}

// ---------- inline rendering ----------

/** A text gap that begins at a line start (in source, or right after a
 * container quote mark) has its leading whitespace stripped — continuation
 * line indentation is not content. */
function gapText(ctx: Ctx, from: number, to: number, afterQuoteMark: boolean): string {
  let s = ctx.src.slice(from, to)
  if (afterQuoteMark) s = s.replace(/^ /, '')
  else if (from === 0 || ctx.src[from - 1] === '\n') s = s.replace(/^[ \t]+/, '')
  return renderTextGap(s)
}

function renderInlineChildren(node: SyntaxNode, ctx: Ctx, out: string[]): void {
  let pos = node.from
  let afterQuote = false
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.from > pos) out.push(gapText(ctx, pos, c.from, afterQuote))
    if (!MARKS.has(c.name)) renderInline(c, ctx, out)
    afterQuote = c.name === 'QuoteMark'
    pos = Math.max(pos, c.to)
  }
  if (node.to > pos) out.push(gapText(ctx, pos, node.to, afterQuote))
}

/** Plain text in between inline nodes. Entities and escapes inside gaps are
 * not possible (they are nodes), so this is a plain escape — except soft line
 * breaks, which stay newlines with trailing spaces stripped. */
function renderTextGap(s: string): string {
  // Trailing spaces before soft line breaks are not output; leading
  // whitespace of continuation lines is stripped (CommonMark paragraph rule).
  return escapeText(s.replace(/[ \t]+(?=\n)/g, '').replace(/\n[ \t]+/g, '\n'))
}

/** Plain-text rendering of an inline node (for image alt text). Parsed
 * links/images contribute only their visible text; bracket marks that form
 * no construct stay literal. */
function plainWalk(n: SyntaxNode, ctx: Ctx): string {
  if (MARKS.has(n.name)) return ''
  if (n.name === 'Link' || n.name === 'Image') {
    const kids = children(n)
    const open = kids.find((k) => k.name === 'LinkMark')
    let closeIdx = -1
    for (let i = kids.indexOf(open!) + 1; i < kids.length; i++) {
      if (kids[i].name === 'LinkMark' && text(kids[i], ctx) === ']') {
        closeIdx = i
        break
      }
    }
    return plainRange(ctx, n, open ? open.to : n.from, closeIdx >= 0 ? kids[closeIdx].from : n.to)
  }
  if (n.name === 'Autolink') {
    const u = child(n, 'URL')
    return u ? decodeHTML(text(u, ctx)) : text(n, ctx).slice(1, -1)
  }
  if (!n.firstChild) {
    if (n.name === 'Entity') return decodeHTML(text(n, ctx))
    if (n.name === 'Escape') return text(n, ctx).slice(1)
    if (n.name === 'HardBreak') return '\n'
    if (n.name === 'InlineCode') {
      const marks = children(n, 'CodeMark')
      const from = marks.length ? marks[0].to : n.from
      const to = marks.length > 1 ? marks[marks.length - 1].from : n.to
      return ctx.src.slice(from, to).replace(/\r?\n/g, ' ')
    }
    return text(n, ctx)
  }
  return plainRange(ctx, n, n.from, n.to)
}

function plainRange(ctx: Ctx, node: SyntaxNode, from: number, to: number): string {
  let out = ''
  let pos = from
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.to <= from || c.from >= to) continue
    if (c.from > pos) out += ctx.src.slice(pos, c.from)
    out += plainWalk(c, ctx)
    pos = Math.max(pos, c.to)
  }
  if (to > pos) out += ctx.src.slice(pos, to)
  return out
}

function plainTextChildren(node: SyntaxNode, ctx: Ctx): string {
  return plainWalk(node, ctx)
}

function renderLinkOpen(dest: string, title: string | null): string {
  let s = '<a href="' + escapeUrl(dest) + '"'
  if (title !== null) s += ' title="' + escapeAttr(decodePunctuation(title)) + '"'
  return s + '>'
}

function parseLinkDestination(raw: string): string {
  let d = raw
  if (d.startsWith('<') && d.endsWith('>')) d = d.slice(1, -1)
  return decodePunctuation(d)
}

function parseLinkTitle(raw: string): string {
  // Strip the surrounding quotes/parens.
  if (raw.length >= 2) return raw.slice(1, -1)
  return raw
}

function renderLink(node: SyntaxNode, ctx: Ctx, out: string[]): void {
  const kids = children(node)
  // Content runs between the first '[' LinkMark and the ']' LinkMark.
  const open = kids.find((k) => k.name === 'LinkMark' && text(k, ctx) === '[')
  const afterOpen = open ? kids.indexOf(open) : -1
  let closeIdx = -1
  for (let i = afterOpen + 1; i < kids.length; i++) {
    if (kids[i].name === 'LinkMark' && text(kids[i], ctx) === ']') {
      closeIdx = i
      break
    }
  }
  const linkTextFrom = open ? open.to : node.from
  const linkTextTo = closeIdx >= 0 ? kids[closeIdx].from : node.to

  const urlNode = child(node, 'URL')
  const titleNode = child(node, 'LinkTitle')
  const labelNode = child(node, 'LinkLabel')
  const hasParens = kids.some(
    (k, i) => i > closeIdx && closeIdx >= 0 && k.name === 'LinkMark' && text(k, ctx) === '(',
  )

  let dest: string | null = null
  let title: string | null = null
  let labelForLookup: string | null = null

  if (urlNode || hasParens) {
    dest = urlNode ? parseLinkDestination(text(urlNode, ctx)) : ''
    if (titleNode) title = parseLinkTitle(text(titleNode, ctx))
  } else {
    // Reference link: full [t][l], collapsed [t][], or shortcut [t].
    if (labelNode) {
      const inner = text(labelNode, ctx).slice(1, -1)
      labelForLookup = inner.length > 0 ? inner : ctx.src.slice(linkTextFrom, linkTextTo)
    } else {
      labelForLookup = ctx.src.slice(linkTextFrom, linkTextTo)
    }
    const def = ctx.defs.get(normalizeLabel(labelForLookup))
    if (def) {
      dest = def.dest
      title = def.title
    }
  }

  if (dest !== null) {
    out.push(renderLinkOpen(dest, title))
    renderInlineRange(ctx, out, node, linkTextFrom, linkTextTo)
    out.push('</a>')
  } else {
    // Undefined reference: render literally — brackets as text, inner
    // inlines still parse (CommonMark fallback; lezer parses as link
    // regardless, ADR 0006 §2.1).
    renderUndefinedLink(node, ctx, out, kids, linkTextFrom, linkTextTo, closeIdx)
  }
}

function renderUndefinedLink(
  node: SyntaxNode,
  ctx: Ctx,
  out: string[],
  kids: SyntaxNode[],
  linkTextFrom: number,
  linkTextTo: number,
  closeIdx: number,
): void {
  out.push('[')
  renderInlineRange(ctx, out, node, linkTextFrom, linkTextTo)
  out.push(']')
  // Whatever followed the ']' — a label or empty — is literal text.
  if (closeIdx >= 0) {
    const rest = kids
      .slice(closeIdx + 1)
      .filter((k) => k.name !== 'LinkMark' || text(k, ctx) !== ']')
    if (rest.length > 0) {
      const from = rest[0].from
      const to = rest[rest.length - 1].to
      // The label portion reverts to ordinary inline text: backslash escapes
      // and entities are decoded as in normal parsing.
      out.push(renderTextGap(decodeHTML(unescapeBackslash(ctx.src.slice(from, to)))))
    }
  }
}

/** Render the inline content of `node` restricted to [from, to). */
function renderInlineRange(
  ctx: Ctx,
  out: string[],
  node: SyntaxNode,
  from: number,
  to: number,
): void {
  let pos = from
  let afterQuote = false
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.to <= from || c.from >= to) {
      if (c.name === 'QuoteMark') afterQuote = true
      continue
    }
    if (c.from > pos) out.push(gapText(ctx, pos, c.from, afterQuote))
    if (!MARKS.has(c.name)) renderInline(c, ctx, out)
    afterQuote = c.name === 'QuoteMark'
    pos = Math.max(pos, c.to)
  }
  if (to > pos) out.push(gapText(ctx, pos, to, afterQuote))
}

interface ResolvedImageData {
  dest: string
  alt: string
  title: string | null
}

function resolveImageData(node: SyntaxNode, ctx: Ctx): ResolvedImageData | null {
  const kids = children(node)
  const urlNode = child(node, 'URL')
  const titleNode = child(node, 'LinkTitle')
  // Alt text: between the opening '![' (2-wide LinkMark) and ']'.
  const open = kids.find((k) => k.name === 'LinkMark')
  let closeIdx = -1
  for (let i = kids.indexOf(open!) + 1; i < kids.length; i++) {
    if (kids[i].name === 'LinkMark' && text(kids[i], ctx) === ']') {
      closeIdx = i
      break
    }
  }
  const altFrom = open ? open.to : node.from
  const altTo = closeIdx >= 0 ? kids[closeIdx].from : node.to
  let alt = ''
  {
    let pos = altFrom
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.to <= altFrom || c.from >= altTo) continue
      if (c.from > pos) alt += ctx.src.slice(pos, c.from)
      if (!MARKS.has(c.name)) alt += plainTextChildren(c, ctx)
      pos = Math.max(pos, c.to)
    }
    if (altTo > pos) alt += ctx.src.slice(pos, altTo)
  }
  const hasParens = kids.some(
    (k, i) => i > closeIdx && closeIdx >= 0 && k.name === 'LinkMark' && text(k, ctx) === '(',
  )
  let dest = ''
  let title: string | null = null
  if (urlNode || hasParens) {
    dest = urlNode ? parseLinkDestination(text(urlNode, ctx)) : ''
    if (titleNode) title = parseLinkTitle(text(titleNode, ctx))
  } else {
    const labelNode = child(node, 'LinkLabel')
    let label: string
    if (labelNode) {
      const inner = text(labelNode, ctx).slice(1, -1)
      label = inner.length > 0 ? inner : ctx.src.slice(altFrom, altTo)
    } else {
      label = ctx.src.slice(altFrom, altTo)
    }
    const def = ctx.defs.get(normalizeLabel(label))
    if (def) {
      dest = def.dest
      title = def.title
    } else {
      return null
    }
  }
  return { dest, alt, title }
}

function formatImgTag(data: ResolvedImageData, ctx: Ctx): string {
  const resolve = ctx.opts.resolveImage ?? ((d: string) => d)
  let s = '<img src="' + escapeUrl(resolve(data.dest)) + '" alt="' + escapeAttr(data.alt) + '"'
  if (data.title !== null) s += ' title="' + escapeAttr(decodePunctuation(data.title)) + '"'
  return s + ' />'
}

function renderImage(node: SyntaxNode, ctx: Ctx, out: string[]): void {
  const data = resolveImageData(node, ctx)
  if (!data) {
    // Undefined reference — literal.
    out.push(renderTextGap(text(node, ctx)))
    return
  }
  out.push(formatImgTag(data, ctx))
}

/**
 * Returns the sole `Image` child when `paragraph` contains only a single
 * image (and optional whitespace / QuoteMark), otherwise null (ADR 0012 §2.4).
 */
function findStandaloneParagraphImage(paragraph: SyntaxNode, ctx: Ctx): SyntaxNode | null {
  let imageNode: SyntaxNode | null = null
  let pos = paragraph.from
  for (let c = paragraph.firstChild; c; c = c.nextSibling) {
    if (c.from > pos && ctx.src.slice(pos, c.from).trim() !== '') return null
    if (c.name === 'Image') {
      if (imageNode) return null
      imageNode = c
      pos = c.to
      continue
    }
    if (c.name === 'QuoteMark') {
      pos = c.to
      continue
    }
    return null
  }
  if (paragraph.to > pos && ctx.src.slice(pos, paragraph.to).trim() !== '') return null
  return imageNode
}

const RAW_IMG_PRESENT_RE = /<img\b/i

/**
 * Rewrites `src` attributes on `<img>` tags inside raw HTML blocks/tags via
 * `resolveImage` (used by `embedded` and `pdf` export modes so local HTML
 * `<img src="assets/...">` resolves identically to Markdown images). Skips
 * HTML comments and returns the original text unchanged whenever `resolveImage`
 * returns the same string (preserving verbatim HTML in normal `html` export).
 */
function rewriteRawHtmlImgSrcs(raw: string, resolveImage: (dest: string) => string): string {
  if (!RAW_IMG_PRESENT_RE.test(raw)) return raw
  const len = raw.length
  let out = ''
  let last = 0
  let i = 0
  while (i < len) {
    const lt = raw.indexOf('<', i)
    if (lt < 0) break
    if (raw.startsWith('<!--', lt)) {
      const end = raw.indexOf('-->', lt + 4)
      if (end < 0) break
      i = end + 3
      continue
    }
    // Skip raw-text `<script>` / `<style>` elements so JS/CSS strings are never rewritten.
    const rawElem = /^<(script|style)(?=[\s/>])/i.exec(raw.slice(lt, lt + 10))
    if (rawElem) {
      const closeRe = new RegExp(`</${rawElem[1]}\\s*>`, 'i')
      const closeMatch = closeRe.exec(raw.slice(lt + rawElem[0].length))
      if (!closeMatch) break
      i = lt + rawElem[0].length + closeMatch.index + closeMatch[0].length
      continue
    }
    // Check if this starts an `<img` tag (followed by whitespace, `/`, or `>`).
    if (
      raw.slice(lt + 1, lt + 4).toLowerCase() === 'img' &&
      lt + 4 < len &&
      /[\s/>]/.test(raw[lt + 4])
    ) {
      const gt = findTagClose(raw, lt + 4)
      if (gt < 0) break
      const tag = raw.slice(lt, gt + 1)
      const rewritten = rewriteImgTagSrc(tag, resolveImage)
      if (rewritten !== tag) {
        out += raw.slice(last, lt) + rewritten
        last = gt + 1
      }
      i = gt + 1
      continue
    }
    // Skip any other HTML tag/declaration respecting quoted attribute values so
    // attribute text like `title="<img src='assets/a.png'>"` is never rewritten.
    const nextCh = raw[lt + 1]
    if (nextCh && /[a-zA-Z/!?]/.test(nextCh)) {
      const gt = findTagClose(raw, lt + 2)
      if (gt < 0) break
      i = gt + 1
      continue
    }
    i = lt + 1
  }
  return last === 0 ? raw : out + raw.slice(last)
}

function findTagClose(raw: string, start: number): number {
  let quote: string | null = null
  for (let k = start; k < raw.length; k++) {
    const ch = raw[k]
    if (quote) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return k
    }
  }
  return -1
}

function rewriteImgTagSrc(tag: string, resolveImage: (dest: string) => string): string {
  // Scan attributes after `<img`
  const len = tag.length
  let i = 4
  while (i < len - 1) {
    while (i < len - 1 && /[\s/]/.test(tag[i])) i++
    if (i >= len - 1) break
    const nameStart = i
    while (i < len - 1 && !/[\s=/>]/.test(tag[i])) i++
    const name = tag.slice(nameStart, i).toLowerCase()
    while (i < len - 1 && /\s/.test(tag[i])) i++
    if (tag[i] !== '=') continue
    i++ // skip `=`
    while (i < len - 1 && /\s/.test(tag[i])) i++
    const valStart = i
    let rawVal = ''
    let valEnd = i
    if (tag[i] === '"' || tag[i] === "'") {
      const q = tag[i]
      i++
      const innerStart = i
      while (i < len - 1 && tag[i] !== q) i++
      rawVal = tag.slice(innerStart, i)
      if (tag[i] === q) i++
      valEnd = i
    } else {
      while (i < len - 1 && !/[\s>]/.test(tag[i]) && !(tag[i] === '/' && tag[i + 1] === '>')) i++
      rawVal = tag.slice(valStart, i)
      valEnd = i
    }
    if (name === 'src' && rawVal !== '') {
      const decoded = decodeHTML(rawVal)
      const resolved = resolveImage(decoded)
      if (resolved !== decoded) {
        return tag.slice(0, valStart) + '"' + escapeAttr(resolved) + '"' + tag.slice(valEnd)
      }
      return tag
    }
  }
  return tag
}

function renderInline(node: SyntaxNode, ctx: Ctx, out: string[]): void {
  switch (node.name) {
    case 'Emphasis':
      out.push('<em>')
      renderInlineChildren(node, ctx, out)
      out.push('</em>')
      return
    case 'StrongEmphasis':
      out.push('<strong>')
      renderInlineChildren(node, ctx, out)
      out.push('</strong>')
      return
    case 'Strikethrough':
      out.push('<del>')
      renderInlineChildren(node, ctx, out)
      out.push('</del>')
      return
    case 'Highlight':
      out.push('<mark>')
      renderInlineChildren(node, ctx, out)
      out.push('</mark>')
      return
    case 'Superscript':
      out.push('<sup>')
      renderInlineChildren(node, ctx, out)
      out.push('</sup>')
      return
    case 'Subscript':
      out.push('<sub>')
      renderInlineChildren(node, ctx, out)
      out.push('</sub>')
      return
    case 'InlineCode': {
      // Code span normalization: line endings → spaces; if the content both
      // starts and ends with a space (and isn't all spaces), strip one.
      const marks = children(node, 'CodeMark')
      const from = marks.length ? marks[0].to : node.from
      const to = marks.length > 1 ? marks[marks.length - 1].from : node.to
      let code = ctx.src.slice(from, to).replace(/\r?\n/g, ' ')
      // Inside table cells the pipe escape is cell-level (GFM): the
      // backslash never reaches the code span.
      for (let a = node.parent; a; a = a.parent) {
        if (a.name === 'TableCell') {
          code = code.replace(/\\\|/g, '|')
          break
        }
        if (a.name === 'Table' || a.name === 'Document') break
      }
      if (
        code.length > 1 &&
        (code.startsWith(' ') || code.startsWith('\n')) &&
        (code.endsWith(' ') || code.endsWith('\n')) &&
        !/^\s*$/.test(code)
      ) {
        code = code.slice(1, -1)
      }
      out.push('<code>' + escapeText(code) + '</code>')
      return
    }
    case 'Link':
      renderLink(node, ctx, out)
      return
    case 'Image':
      renderImage(node, ctx, out)
      return
    case 'Autolink': {
      const url = child(node, 'URL')
      const raw = url ? text(url, ctx) : text(node, ctx).slice(1, -1)
      const isEmail = !/^[a-zA-Z][a-zA-Z0-9+.-]{1,31}:/.test(raw) && raw.includes('@')
      const href = isEmail ? 'mailto:' + raw : raw
      out.push('<a href="' + escapeUrl(href) + '">' + escapeText(decodeHTML(raw)) + '</a>')
      return
    }
    case 'URL': {
      // Extended autolink (GFM): bare www./http(s) link or email address.
      const raw = text(node, ctx)
      let href = raw
      if (raw.startsWith('www.')) href = 'http://' + raw
      else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) && raw.includes('@')) href = 'mailto:' + raw
      out.push('<a href="' + escapeUrl(href) + '">' + escapeText(decodeHTML(raw)) + '</a>')
      return
    }
    case 'HardBreak':
      out.push('<br />\n')
      return
    case 'Entity':
      out.push(escapeText(decodeHTML(text(node, ctx))))
      return
    case 'Escape': {
      const raw = text(node, ctx)
      out.push(escapeText(raw.slice(1)))
      return
    }
    case 'HTMLTag': {
      // Inline raw HTML passes through verbatim (CommonMark semantics); in
      // embedded/pdf export modes rewrite local `<img src>` via `resolveImage`.
      const raw = text(node, ctx)
      if ((ctx.opts.rawHtml ?? 'pass') === 'escape') out.push(escapeText(raw))
      else out.push(ctx.opts.resolveImage ? rewriteRawHtmlImgSrcs(raw, ctx.opts.resolveImage) : raw)
      return
    }
    case 'Comment':
    case 'ProcessingInstruction':
      // Inline raw HTML passes through verbatim (CommonMark semantics).
      if ((ctx.opts.rawHtml ?? 'pass') === 'escape') out.push(escapeText(text(node, ctx)))
      else out.push(text(node, ctx))
      return
    case 'Emoji': {
      // `:name:` → the emoji character when the name is in the table; an
      // unknown name stays as written (ADR 0012 §2.2).
      const raw = text(node, ctx)
      const emoji = ctx.opts.emojiNames?.get(raw.slice(1, -1))
      // `||`: an empty entry must not delete the shortcode silently.
      out.push(escapeText(emoji || raw))
      return
    }
    case 'InlineMath': {
      const marks = children(node, 'InlineMathMark')
      const from = marks.length ? marks[0].to : node.from + 1
      const to = marks.length > 1 ? marks[marks.length - 1].from : node.to - 1
      const tex = ctx.src.slice(from, to)
      ctx.usesMath = true
      if (ctx.opts.renderMath) out.push(ctx.opts.renderMath(tex, false))
      else out.push('<span class="math inline">' + escapeText(tex) + '</span>')
      return
    }
    case 'FootnoteRef': {
      const raw = ctx.src.slice(node.from, node.to)
      const rawId = footnoteRefId(raw)
      if (!rawId) {
        out.push(escapeText(raw))
        return
      }
      const id = normalizeFootnoteId(rawId)
      const num = ctx.fnIdToNumber.get(id)
      if (num === undefined) {
        // Undefined reference (no matching definition): render as plain text.
        out.push(escapeText(raw))
        return
      }
      const fnId = escapeAttr(id)
      const refIds = ctx.fnRefIds[num - 1]
      // A dot cannot occur in a source footnote id, unlike a hyphen or underscore.
      const suffix = refIds.length ? `.${refIds.length + 1}` : ''
      const refId = `fnref-${fnId}${suffix}`
      refIds.push(refId)
      out.push(`<sup class="footnote-ref"><a href="#fn-${fnId}" id="${refId}">${num}</a></sup>`)
      return
    }
    case 'WikiLink': {
      const raw = ctx.src.slice(node.from, node.to)
      const parsed = parseWikiLinkRaw(raw)
      if (!parsed) {
        out.push(escapeText(raw))
        return
      }
      let href: string | null = null
      let label = parsed.displayText
      if (ctx.opts.resolveWikiLink) {
        const res = ctx.opts.resolveWikiLink(parsed)
        if (res) {
          href = res.href
          if (res.label !== undefined) label = res.label
        }
      } else if (!parsed.target && parsed.heading) {
        const slug = (ctx.opts.headingId ?? exportHeadingId)(parsed.heading)
        href = slug ? `#${slug}` : null
      }
      // Reject dangerous URL schemes (e.g., javascript:, data:) and protocol-relative `//` URLs.
      if (href !== null) {
        const trimmedHref = href.trim()
        const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]+):/.exec(trimmedHref)
        if (!trimmedHref || trimmedHref.startsWith('//') || schemeMatch) {
          href = null
        }
      }
      if (href) {
        out.push(`<a class="wb-wikilink" href="${escapeUrl(href)}">${escapeText(label)}</a>`)
      } else {
        out.push(`<span class="wb-wikilink-unresolved">${escapeText(label)}</span>`)
      }
      return
    }
    default:
      // Unknown inline: recurse to not lose content.
      renderInlineChildren(node, ctx, out)
  }
}

// ---------- block rendering ----------

function renderBlocks(container: SyntaxNode, ctx: Ctx, out: string[]): void {
  for (let c = container.firstChild; c; c = c.nextSibling) {
    renderBlock(c, ctx, out)
  }
}

function renderTable(table: SyntaxNode, ctx: Ctx, out: string[]): void {
  const header = child(table, 'TableHeader')
  const rows = children(table, 'TableRow')
  // Delimiter row: bare TableDelimiter child covering the whole line.
  const aligns: (string | null)[] = []
  for (const c of children(table)) {
    if (c.name === 'TableDelimiter' && c.firstChild) {
      for (const d of children(c)) {
        if (d.name !== 'TableDelimiter') continue
      }
    }
  }
  // Parse alignments from the raw delimiter line (between header and first
  // row): simpler and exact.
  let delimFrom = -1
  let delimTo = -1
  for (const c of children(table)) {
    if (c.name === 'TableDelimiter' && !c.firstChild) {
      delimFrom = c.from
      delimTo = c.to
    }
  }
  if (delimFrom >= 0) {
    const line = ctx.src.slice(delimFrom, delimTo).trim()
    const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|')
    for (const cell of cells) {
      const t = cell.trim()
      if (t.startsWith(':') && t.endsWith(':') && t.length > 2) aligns.push('center')
      else if (t.startsWith(':')) aligns.push('left')
      else if (t.endsWith(':')) aligns.push('right')
      else aligns.push(null)
    }
  }
  const alignAttr = (i: number) => (aligns[i] ? ` style="text-align: ${aligns[i]}"` : '')
  out.push('<table>\n<thead>\n<tr>\n')
  if (header) {
    const cells = children(header, 'TableCell')
    cells.forEach((cell, i) => {
      out.push('<th' + alignAttr(i) + '>')
      renderInlineChildren(cell, ctx, out)
      out.push('</th>\n')
    })
  }
  out.push('</tr>\n</thead>\n')
  if (rows.length > 0) {
    out.push('<tbody>\n')
    const colCount = header ? children(header, 'TableCell').length : 0
    for (const row of rows) {
      out.push('<tr>\n')
      const cells = children(row, 'TableCell').slice(0, colCount)
      while (cells.length < colCount) cells.push(null as unknown as SyntaxNode)
      cells.forEach((cell, i) => {
        out.push('<td' + alignAttr(i) + '>')
        if (cell) renderInlineChildren(cell, ctx, out)
        out.push('</td>\n')
      })
      out.push('</tr>\n')
    }
    out.push('</tbody>\n')
  }
  out.push('</table>\n')
}

function taskMarkerOf(item: SyntaxNode, ctx: Ctx): boolean | null {
  // Returns checked state for task list items, null for normal items.
  for (let c = item.firstChild; c; c = c.nextSibling) {
    if (c.name === 'Task') {
      const marker = child(c, 'TaskMarker')
      if (marker) return /x/i.test(text(marker, ctx))
    }
    if (c.name === 'Paragraph' || c.name === 'BulletList' || c.name === 'OrderedList') break
  }
  return null
}

function renderListItem(item: SyntaxNode, ctx: Ctx, out: string[], loose: boolean): void {
  const task = taskMarkerOf(item, ctx)
  const taskNode = child(item, 'Task')
  const blocks = children(item).filter(
    (c) =>
      c.name !== 'ListMark' &&
      c.name !== 'QuoteMark' &&
      c.name !== 'Task' &&
      c.name !== 'TaskMarker',
  )
  out.push('<li>')
  if (task !== null) {
    out.push('<input type="checkbox" disabled=""' + (task ? ' checked=""' : '') + ' />')
    if (taskNode) renderInlineChildren(taskNode, ctx, out)
    if (!loose && blocks.length > 0) out.push('\n')
  }
  let first = true
  for (const b of blocks) {
    if (!loose && b.name === 'Paragraph') {
      // Tight list: unwrap paragraph content.
      if (!first) out.push('\n')
      renderInlineChildren(b, ctx, out)
    } else {
      if (!first) out.push('\n')
      renderBlock(b, ctx, out)
    }
    first = false
  }
  out.push('</li>\n')
}

/** Raw passthrough text of an HTML-ish block: leading indent of the first
 * line is included (up to 3 spaces), container quote marks stripped along
 * with one following space, trailing newline removed (caller re-adds). */
function rawBlockText(node: SyntaxNode, ctx: Ctx): string {
  let from = node.from
  const lineStart = ctx.src.lastIndexOf('\n', from - 1) + 1
  const prefix = ctx.src.slice(lineStart, from)
  if (/^[ ]{1,3}$/.test(prefix)) from = lineStart
  const marks: { from: number; to: number }[] = []
  const collect = (n: SyntaxNode) => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.name === 'QuoteMark') marks.push({ from: c.from, to: c.to })
      collect(c)
    }
  }
  collect(node)
  let out = ''
  let pos = from
  const sortedEnd = node.to
  const events = marks
    .filter((m) => m.from >= from && m.to <= sortedEnd)
    .sort((a, b) => a.from - b.from)
  for (const m of events) {
    if (m.from < pos) continue
    out += ctx.src.slice(pos, m.from)
    pos = m.to
    if (ctx.src[pos] === ' ') pos++
  }
  out += ctx.src.slice(pos, node.to)
  return out.replace(/\n$/, '')
}

// ---------- GFM alert block helpers (ADR 0012 §2.3) ----------

/**
 * Returns the alert type for a Blockquote whose first content line is exactly
 * `[!NOTE]` etc., or null for regular blockquotes and nested ones.
 */
function detectBlockquoteAlertType(node: SyntaxNode, ctx: Ctx): AlertType | null {
  // Not nested inside another Blockquote.
  for (let p = node.parent; p; p = p.parent) {
    if (p.name === 'Blockquote') return null
  }
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.name === 'QuoteMark') {
      let pos = c.to
      if (ctx.src[pos] === ' ') pos++
      const eol = ctx.src.indexOf('\n', pos)
      const lineContent = ctx.src.slice(pos, eol < 0 ? node.to : eol)
      return alertTypeFromLine(lineContent)
    }
  }
  return null
}

/**
 * Renders the body of a GFM alert blockquote — that is, the blockquote's
 * content with the first line (`> [!NOTE]`) removed.
 *
 * Strategy: take the raw source lines, drop the first, strip the `> ` prefix
 * from each, re-parse, and render. This is correct for all nesting patterns
 * and handles both "content on the same line" and "blank line after marker".
 */
function renderAlertBody(blockquote: SyntaxNode, ctx: Ctx, out: string[]): void {
  const bqSrc = ctx.src.slice(blockquote.from, blockquote.to)
  const firstNl = bqSrc.indexOf('\n')
  if (firstNl < 0) return // only the marker line, no body

  const bodyRaw = bqSrc.slice(firstNl + 1)
  // Strip up to 3 leading spaces + `>` + optional space from each line.
  const bodyText = bodyRaw
    .split('\n')
    .map((l) => l.replace(/^[ \t]{0,3}>[ \t]?/, ''))
    .join('\n')

  if (!bodyText.trim()) return

  const bodyTree = exportParser.parse(bodyText)
  const bodyCtx: Ctx = { ...ctx, src: bodyText }
  renderBlocks(bodyTree.topNode, bodyCtx, out)
  // Propagate flags mutated by render functions.
  if (bodyCtx.usesMath) ctx.usesMath = true
  if (bodyCtx.usesMermaid) ctx.usesMermaid = true
}

const BLOCKQUOTE_PREFIX_RE = /^(?:[ ]{0,3}> ?)+/

/**
 * Counts leading real `\t` characters on the first line of a document-level or
 * blockquote paragraph (ADR 0012 §2.5, Issue #191). Excludes list-item
 * paragraphs where leading `\t` may serve as CommonMark list continuation
 * indentation.
 */
function leadingParagraphTabs(node: SyntaxNode, ctx: Ctx): number {
  const parentName = node.parent?.name
  if (parentName !== 'Document' && parentName !== 'Blockquote') return 0
  const lineStart = ctx.src.lastIndexOf('\n', node.from - 1) + 1
  let prefix = ctx.src.slice(lineStart, node.from)
  if (parentName === 'Blockquote') {
    const m = BLOCKQUOTE_PREFIX_RE.exec(prefix)
    if (m) prefix = prefix.slice(m[0].length)
  }
  let tabs = 0
  while (tabs < prefix.length && prefix.charCodeAt(tabs) === 9) tabs++
  return tabs
}

// ---------- block renderer ----------

function renderBlock(node: SyntaxNode, ctx: Ctx, out: string[]): void {
  switch (node.name) {
    case 'Paragraph': {
      // Standalone image with non-empty title exports as <figure> with
      // <figcaption> (ADR 0012 §2.4).
      const soloImage = findStandaloneParagraphImage(node, ctx)
      if (soloImage) {
        const data = resolveImageData(soloImage, ctx)
        if (data && data.title !== null) {
          const decodedTitle = decodePunctuation(data.title)
          if (decodedTitle !== '') {
            out.push(
              '<figure>' +
                formatImgTag(data, ctx) +
                '<figcaption>' +
                escapeText(decodedTitle) +
                '</figcaption></figure>\n',
            )
            return
          }
        }
      }
      const inner: string[] = []
      const importedTabs =
        node.parent?.name === 'Document' && (node.from === 0 || ctx.src[node.from - 1] === '\n')
          ? legacyParagraphTabs(ctx.src, node.from)
          : 0
      if (importedTabs) renderInlineRange(ctx, inner, node, node.from + 1 + importedTabs, node.to)
      else renderInlineChildren(node, ctx, inner)
      const indentTabs = importedTabs || leadingParagraphTabs(node, ctx)
      const openTag =
        indentTabs === 1
          ? '<p class="wb-indent">'
          : indentTabs > 1
            ? `<p class="wb-indent" style="text-indent: ${indentTabs * 2}em">`
            : '<p>'
      out.push(openTag + inner.join('').replace(/[ \t\n]+$/, '') + '</p>\n')
      return
    }
    case 'ATXHeading1':
    case 'ATXHeading2':
    case 'ATXHeading3':
    case 'ATXHeading4':
    case 'ATXHeading5':
    case 'ATXHeading6': {
      const level = node.name.slice(-1)
      // Content excludes marks; trim the whitespace right after the opening
      // mark and before the closing sequence.
      const inner: string[] = []
      renderInlineChildren(node, ctx, inner)
      let html = inner.join('')
      html = html.replace(/^\s+/, '').replace(/\s+$/, '')
      const plainHeading = ctx.src
        .slice(node.from, node.to)
        .replace(/^\s{0,3}#{1,6}\s*/, '')
        .replace(/\s+#+\s*$/, '')
        .trim()
      const idAttr = headingIdAttr(plainHeading, ctx)
      out.push('<h' + level + idAttr + '>' + html + '</h' + level + '>\n')
      return
    }
    case 'SetextHeading1':
    case 'SetextHeading2': {
      const level = node.name.slice(-1)
      const inner: string[] = []
      renderInlineChildren(node, ctx, inner)
      const plainHeading = ctx.src.slice(node.from, node.to).replace(/\r?\n[^\n]*$/, '')
      const idAttr = headingIdAttr(plainHeading, ctx)
      out.push(
        '<h' + level + idAttr + '>' + inner.join('').replace(/\s+$/, '') + '</h' + level + '>\n',
      )
      return
    }
    case 'HorizontalRule':
      out.push('<hr />\n')
      return
    case 'Blockquote': {
      const alertType = detectBlockquoteAlertType(node, ctx)
      if (alertType) {
        const title = t(`alert.${alertType}` as Key)
        out.push(`<div class="markdown-alert markdown-alert-${alertType}">\n`)
        out.push(`<p class="markdown-alert-title">${escapeText(title)}</p>\n`)
        renderAlertBody(node, ctx, out)
        out.push('</div>\n')
      } else {
        out.push('<blockquote>\n')
        renderBlocks(node, ctx, out)
        out.push('</blockquote>\n')
      }
      return
    }
    case 'BulletList':
    case 'OrderedList': {
      const loose = listIsLoose(node, ctx)
      const ordered = node.name === 'OrderedList'
      if (ordered) {
        const firstItem = child(node, 'ListItem')
        const mark = firstItem ? child(firstItem, 'ListMark') : null
        const digits = mark ? /^(\d+)/.exec(text(mark, ctx)) : null
        if (digits && Number(digits[1]) !== 1) out.push(`<ol start="${Number(digits[1])}">\n`)
        else out.push('<ol>\n')
      } else {
        out.push('<ul>\n')
      }
      for (const item of children(node, 'ListItem')) {
        renderListItem(item, ctx, out, loose)
      }
      out.push(ordered ? '</ol>\n' : '</ul>\n')
      return
    }
    case 'FencedCode': {
      const infoNode = child(node, 'CodeInfo')
      const textNode = child(node, 'CodeText')
      let code = textNode ? text(textNode, ctx) : ''
      // Content lines are stripped of up to N spaces, where N is the opening
      // fence's indentation.
      const lineStart = ctx.src.lastIndexOf('\n', node.from - 1) + 1
      const indent = node.from - lineStart
      if (indent > 0 && code) {
        code = code
          .split('\n')
          .map((l) => {
            let i = 0
            while (i < indent && i < l.length && l[i] === ' ') i++
            return l.slice(i)
          })
          .join('\n')
      }
      if (code && !code.endsWith('\n')) code += '\n'
      const info = infoNode ? decodePunctuation(text(infoNode, ctx).trim()) : ''
      const lang = info.split(/\s+/)[0] ?? ''
      if (lang.toLowerCase() === 'mermaid') {
        ctx.usesMermaid = true
        out.push('<pre class="mermaid">' + escapeText(code) + '</pre>\n')
        return
      }
      const highlighted = lang && ctx.opts.highlight ? ctx.opts.highlight(code, lang) : null
      if (highlighted) {
        out.push(highlighted + '\n')
        return
      }
      out.push('<pre><code')
      if (lang) out.push(' class="language-' + escapeAttr(lang) + '"')
      out.push('>' + escapeText(code) + '</code></pre>\n')
      return
    }
    case 'IndentedCode':
    case 'CodeBlock': {
      const texts = children(node, 'CodeText')
      let code = texts.map((c) => text(c, ctx)).join('')
      if (!texts.length) code = text(node, ctx)
      if (code && !code.endsWith('\n')) code += '\n'
      out.push('<pre><code>' + escapeText(code) + '</code></pre>\n')
      return
    }
    case 'HTMLBlock': {
      const raw = rawBlockText(node, ctx)
      if ((ctx.opts.rawHtml ?? 'pass') === 'escape') {
        out.push('<p>' + escapeText(raw) + '</p>\n')
      } else {
        const html = ctx.opts.resolveImage ? rewriteRawHtmlImgSrcs(raw, ctx.opts.resolveImage) : raw
        const parsedImg = parseStandaloneImgTag(html)
        if (parsedImg && parsedImg.title !== null) {
          out.push(
            '<figure>' +
              html.trim() +
              '<figcaption>' +
              escapeText(parsedImg.title) +
              '</figcaption></figure>\n',
          )
        } else {
          out.push(html + '\n')
        }
      }
      return
    }
    case 'CommentBlock':
    case 'ProcessingInstructionBlock': {
      const raw = rawBlockText(node, ctx)
      if ((ctx.opts.rawHtml ?? 'pass') === 'escape') out.push('<p>' + escapeText(raw) + '</p>\n')
      else out.push(raw + '\n')
      return
    }
    case 'LinkReference':
      // Definitions produce no output.
      return
    case 'Table':
      renderTable(node, ctx, out)
      return
    case 'FrontMatter':
      // Omitted from output; title extracted separately.
      return
    case 'FootnoteDefinition':
      // Omitted from inline output; rendered as the footnote section at the end.
      return
    case 'BlockMath': {
      const content = child(node, 'BlockMathContent')
      const tex = content ? text(content, ctx).replace(/\n$/, '') : ''
      ctx.usesMath = true
      if (ctx.opts.renderMath) out.push(ctx.opts.renderMath(tex, true) + '\n')
      else out.push('<div class="math display">' + escapeText(tex) + '</div>\n')
      return
    }
    case 'Task':
      // Handled inside ListItem.
      return
    default:
      // Unknown container: recurse.
      if (node.firstChild) renderBlocks(node, ctx, out)
  }
}

function collectDefinitions(tree: Tree, ctx: Ctx): void {
  tree.iterate({
    enter(node) {
      if (node.name === 'LinkReference') {
        const n = node.node
        const labelNode = child(n, 'LinkLabel')
        const urlNode = child(n, 'URL')
        const titleNode = child(n, 'LinkTitle')
        if (labelNode && urlNode) {
          const label = normalizeLabel(text(labelNode, ctx).slice(1, -1))
          if (!ctx.defs.has(label)) {
            ctx.defs.set(label, {
              dest: parseLinkDestination(text(urlNode, ctx)),
              title: titleNode ? parseLinkTitle(text(titleNode, ctx)) : null,
            })
          }
        }
        return false
      }
      return true
    },
  })
}

function extractFrontMatterTitle(tree: Tree, src: string): string | null {
  let title: string | null = null
  tree.iterate({
    enter(node) {
      if (node.name === 'FrontMatter') {
        const n = node.node
        const content = child(n, 'FrontMatterContent')
        if (content) {
          const raw = src.slice(content.from, content.to)
          const m = /^title:\s*(.+?)\s*$/m.exec(raw)
          if (m) {
            let v = m[1]
            if (
              v.length >= 2 &&
              ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
            ) {
              v = v.slice(1, -1)
            }
            title = v
          }
        }
        return false
      }
      return true
    },
  })
  return title
}

export function renderHtml(source: string, opts: RenderOptions = {}): RenderResult {
  const tree = exportParser.parse(source)

  // ---- Pass 1: collect footnote refs (in order) and definitions ----
  // Two sub-passes: first collect definitions, then walk refs (only number
  // refs whose definition exists — per spec, undefined refs render as plain
  // text; unreferenced definitions are omitted from the footnote section).
  const fnDefContent = new Map<string, string>()
  tree.iterate({
    enter(node) {
      if (node.name === 'FootnoteDefinition') {
        const markNode = node.node.getChild('FootnoteDefinitionMark')
        if (markNode) {
          const rawMark = source.slice(markNode.from, markNode.to)
          const rawId = footnoteDefId(rawMark)
          if (rawId) {
            const id = normalizeFootnoteId(rawId)
            if (!fnDefContent.has(id)) {
              fnDefContent.set(id, source.slice(markNode.to, node.to))
            }
          }
        }
        return false
      }
    },
  })

  const fnIdToNumber = new Map<string, number>()
  const fnNumberedIds: string[] = []
  let nextFnNumber = 1
  // Workspace exports can be targeted by other documents. Standalone
  // CommonMark rendering only needs anchors for same-page links.
  let linkableHeadings = !!opts.resolveWikiLink

  tree.iterate({
    enter(node) {
      if (node.name === 'FootnoteRef') {
        const raw = source.slice(node.from, node.to)
        const rawId = footnoteRefId(raw)
        if (rawId) {
          const id = normalizeFootnoteId(rawId)
          // Only assign a number when there is a definition (spec: undefined
          // refs show as plain text).
          if (!fnIdToNumber.has(id) && fnDefContent.has(id)) {
            fnIdToNumber.set(id, nextFnNumber++)
            fnNumberedIds.push(id)
          }
        }
        return false
      }
      if (node.name === 'WikiLink' && !linkableHeadings) {
        const parsed = parseWikiLinkRaw(source.slice(node.from, node.to))
        if (parsed && !parsed.target && parsed.heading) {
          linkableHeadings = true
        }
        return false
      }
    },
  })

  const ctx: Ctx = {
    src: source,
    defs: new Map(),
    opts,
    usesMath: false,
    usesMermaid: false,
    headingIds: linkableHeadings ? new Set() : null,
    fnIdToNumber,
    fnRefIds: fnNumberedIds.map(() => []),
  }
  collectDefinitions(tree, ctx)
  const title = extractFrontMatterTitle(tree, source)
  const out: string[] = []
  renderBlocks(tree.topNode, ctx, out)

  // ---- Footnote section ----
  if (fnNumberedIds.length > 0) {
    // A later definition may itself cite an earlier note. Collect those
    // anchors before emitting any return links, without rendering twice.
    const definitions = fnNumberedIds.map((id) => {
      const rawContent = fnDefContent.get(id) ?? ''
      const bodyText = rawContent.replace(/^[ \t]/, '') // strip optional leading space
      // Render inline content of the definition.
      const defTree = exportParser.parse(bodyText)
      const defCtx: Ctx = { ...ctx, src: bodyText }
      const bodyParts: string[] = []
      renderBlocks(defTree.topNode, defCtx, bodyParts)
      if (defCtx.usesMath) ctx.usesMath = true
      if (defCtx.usesMermaid) ctx.usesMermaid = true
      // bodyParts may contain a <p> wrapper; unwrap it for single-paragraph defs.
      let bodyHtml = bodyParts.join('')
      const singleParagraph = /^<p>([\s\S]*)<\/p>\n?$/.exec(bodyHtml.trim())
      if (singleParagraph) bodyHtml = singleParagraph[1]
      return { id, bodyHtml }
    })

    out.push('<section class="footnotes">\n<ol>\n')
    for (const [index, { id, bodyHtml }] of definitions.entries()) {
      const fnId = escapeAttr(id)
      const refIds = ctx.fnRefIds[index]
      const backrefs = refIds.map((refId, occurrence) => {
        const label = refIds.length > 1 ? `↩${occurrence + 1}` : '↩'
        return `<a href="#${refId}" class="footnote-backref">${label}</a>`
      })
      out.push(`<li id="fn-${fnId}"><p>${bodyHtml} ${backrefs.join(' ')}</p></li>\n`)
    }
    out.push('</ol>\n</section>\n')
  }

  return { body: out.join(''), title, usesMath: ctx.usesMath, usesMermaid: ctx.usesMermaid }
}
