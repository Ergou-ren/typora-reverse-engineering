// Shared @lezer/markdown syntax extensions: FrontMatter, BlockMath,
// InlineMath, Highlight, Superscript, Subscript, Emoji. Pure lezer — no DOM,
// no CodeMirror view imports — so the exporter (ADR 0006) can reuse this exact
// module. Rules per ADR 0006 §2.2 and ADR 0012 §2.2.
import {
  InlineContext,
  Subscript,
  Superscript,
  parser as defaultMarkdownParser,
  type MarkdownConfig,
  type BlockContext,
  type Line,
  type DelimiterType,
} from '@lezer/markdown'
import type { Input } from '@lezer/common'

function space(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13
}

/** The full text of the line's content (after any indent). */
function lineContent(line: Line): string {
  return line.text.slice(line.pos)
}

function isExactDelim(line: Line, delim: string): boolean {
  return lineContent(line) === delim
}

/**
 * Reads the whole parse input. `input` is a runtime property of BlockContext
 * that the type declarations mark internal; it is stable in the pinned
 * @lezer/markdown version and is the only way to look ahead without consuming
 * lines (front matter may not be guessed — an unclosed one must fall back to
 * normal parsing).
 */
function fullInput(cx: BlockContext): string {
  const input = (cx as unknown as { input: Input }).input
  return input.read(0, input.length)
}

/** Scans raw document text line by line; returns positions of each line's
 * start. Only used for the front-matter pre-scan, which only runs when the
 * document starts with `---`. */
function scanLines(text: string): { start: number; text: string }[] {
  const lines: { start: number; text: string }[] = []
  let pos = 0
  while (pos <= text.length) {
    const nl = text.indexOf('\n', pos)
    const end = nl < 0 ? text.length : nl
    lines.push({ start: pos, text: text.slice(pos, end) })
    if (nl < 0) break
    pos = nl + 1
  }
  return lines
}

const TAB = 9

type InternalMarkdownParser = {
  blockNames: readonly string[]
  blockParsers: readonly (((cx: BlockContext, line: Line) => boolean | null) | undefined)[]
}

const defaultIndentedCodeParser = (() => {
  const internal = defaultMarkdownParser as unknown as InternalMarkdownParser
  const idx = internal.blockNames.indexOf('IndentedCode')
  return idx >= 0 ? internal.blockParsers[idx] : undefined
})()

/**
 * Overrides `@lezer/markdown`'s `IndentedCode` block parser (ADR 0012 §2.5,
 * Issue #191): a line whose indentation beyond composite `baseIndent` starts
 * with a real `\t` (U+0009) is prose first-line indentation rather than an
 * indented code block. Lines starting with 4+ spaces still parse as
 * `CodeBlock` (including continuation lines inside that block).
 */
const IndentedCodeParser = {
  name: 'IndentedCode',
  parse(cx: BlockContext, line: Line): boolean | null {
    if (line.basePos < line.text.length && line.text.charCodeAt(line.basePos) === TAB) {
      return false
    }
    return defaultIndentedCodeParser ? defaultIndentedCodeParser(cx, line) : false
  },
}

const FrontMatterParser = {
  name: 'FrontMatter',
  before: 'HorizontalRule',
  parse(cx: BlockContext, line: Line): boolean {
    // Only at the very start of the document, first line exactly "---".
    if (cx.lineStart !== 0 || line.pos !== 0 || !isExactDelim(line, '---')) return false
    // Pre-scan for a closing line ("---" or "...", exact). No closer ⇒ not
    // front matter at all (fall back to normal parsing).
    const docLines = scanLines(fullInput(cx))
    let closerIdx = -1
    for (let i = 1; i < docLines.length; i++) {
      const t = docLines[i].text
      if (t === '---' || t === '...') {
        closerIdx = i
        break
      }
    }
    if (closerIdx < 0) return false
    const closeLineStart = docLines[closerIdx].start
    // Consume lines up to and including the closer.
    const openFrom = cx.lineStart + line.pos
    const openTo = openFrom + 3
    let contentFrom = -1
    let contentTo = -1
    let closeFrom = -1
    let closeTo = -1
    while (cx.nextLine()) {
      if (cx.lineStart >= closeLineStart) {
        closeFrom = cx.lineStart + line.pos
        closeTo = closeFrom + 3
        cx.nextLine() // consume the closing line itself
        break
      }
      if (contentFrom < 0) contentFrom = cx.lineStart + line.pos
      contentTo = cx.lineStart + line.text.length
    }
    if (closeFrom < 0) return false // unreachable given the pre-scan, be safe
    const children = []
    children.push(cx.elt('FrontMatterMark', openFrom, openTo))
    if (contentFrom >= 0 && contentTo >= contentFrom) {
      children.push(cx.elt('FrontMatterContent', contentFrom, contentTo))
    }
    children.push(cx.elt('FrontMatterMark', closeFrom, closeTo))
    cx.addElement(cx.elt('FrontMatter', openFrom, closeTo, children))
    return true
  },
}

const BlockMathParser = {
  name: 'BlockMath',
  before: 'FencedCode',
  parse(cx: BlockContext, line: Line): boolean {
    // A line that is exactly "$$" (up to 3 spaces indent).
    if (line.indent - line.baseIndent > 3 || !isExactDelim(line, '$$')) return false
    const openFrom = cx.lineStart + line.pos
    const openTo = openFrom + 2
    let contentFrom = -1
    let contentTo = -1
    let closeFrom = -1
    let closeTo = -1
    // Consume until a closing "$$" line; unclosed runs to document end.
    while (cx.nextLine()) {
      if (line.indent - line.baseIndent <= 3 && isExactDelim(line, '$$')) {
        closeFrom = cx.lineStart + line.pos
        closeTo = closeFrom + 2
        cx.nextLine() // consume the closing line itself
        break
      }
      if (contentFrom < 0) contentFrom = cx.lineStart + line.pos
      contentTo = cx.lineStart + line.text.length
    }
    const children = []
    children.push(cx.elt('BlockMathMark', openFrom, openTo))
    if (contentFrom >= 0 && contentTo >= contentFrom) {
      children.push(cx.elt('BlockMathContent', contentFrom, contentTo))
    }
    if (closeFrom >= 0) children.push(cx.elt('BlockMathMark', closeFrom, closeTo))
    const endTo = closeFrom >= 0 ? closeTo : contentTo >= 0 ? contentTo : openTo
    cx.addElement(cx.elt('BlockMath', openFrom, endTo, children))
    return true
  },
}

const DOLLAR = 36
// Shared between parseInlineMath and parseSpaceImageEnd below.
const BACKSLASH = 92
const NEWLINE = 10

function isDigit(ch: number): boolean {
  return ch >= 48 && ch <= 57
}

function parseInlineMath(cx: InlineContext, next: number, pos: number): number {
  if (next !== DOLLAR) return -1
  const after = cx.char(pos + 1)
  // Opening $ not followed by whitespace, not followed by another $
  // ($$ inline is not inline math), and must exist inside this section.
  if (after < 0 || space(after) || after === DOLLAR || pos + 1 >= cx.end) return -1
  // Scan for the closing $ within this inline section.
  for (let i = pos + 1; i < cx.end; i++) {
    const ch = cx.char(i)
    if (ch === NEWLINE) return -1 // no crossing line boundaries
    if (ch === BACKSLASH) {
      i++ // skip the escaped character
      continue
    }
    if (ch !== DOLLAR) continue
    const before = cx.char(i - 1)
    const afterClose = cx.char(i + 1)
    // Closing $ not preceded by whitespace or $, not followed by a digit or $.
    if (space(before) || before === DOLLAR) continue
    if (isDigit(afterClose) || afterClose === DOLLAR) continue
    if (i === pos + 1) return -1 // empty content
    const marks = [cx.elt('InlineMathMark', pos, pos + 1), cx.elt('InlineMathMark', i, i + 1)]
    return cx.addElement(cx.elt('InlineMath', pos, i + 1, marks))
  }
  return -1
}

// ---- Highlight (inline) ----
// `==文字==`. ADR 0012 §2.2: the boundary rule is the one @lezer/markdown
// uses for Strikethrough (`~~`) — opening `==` not followed by whitespace,
// closing `==` not preceded by whitespace, a third `=` disqualifies the run.
// So `a == b == c` stays literal text.
const EQUALS = 61

// lezer's own punctuation class for the flanking rule; it is not exported,
// so it is mirrored here (ASCII fallback plus the Unicode property version
// lezer prefers when the engine supports it).
let Punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~\xA1\u2010-\u2027]/
try {
  Punctuation = new RegExp('[\\p{S}|\\p{P}]', 'u')
} catch (e) {
  if (!(e instanceof SyntaxError)) throw e
  // keep the ASCII class, as lezer does
}

const HighlightDelim: DelimiterType = { resolve: 'Highlight', mark: 'HighlightMark' }

function parseHighlight(cx: InlineContext, next: number, pos: number): number {
  if (next !== EQUALS || cx.char(pos + 1) !== EQUALS || cx.char(pos + 2) === EQUALS) return -1
  const before = cx.slice(pos - 1, pos)
  const after = cx.slice(pos + 2, pos + 3)
  const sBefore = /\s|^$/.test(before)
  const sAfter = /\s|^$/.test(after)
  const pBefore = Punctuation.test(before)
  const pAfter = Punctuation.test(after)
  return cx.addDelimiter(
    HighlightDelim,
    pos,
    pos + 2,
    !sAfter && (!pAfter || sBefore || pBefore),
    !sBefore && (!pBefore || sAfter || pAfter),
  )
}

// ---- Emoji shortcode (inline) ----
// `:name:` (ADR 0012 §2.2): between the two colons only lowercase letters,
// digits, `_`, `+`, `-`. Whether the name exists is decided by the name table,
// which loads on demand — the parser only recognizes the shape, so a name it
// does not know still parses and stays literal text.
// HYPHEN/UNDERSCORE are shared with footnote ids (below), so they are declared
// here first — a function may only read a `const` after its declaration.
const HYPHEN = 45 // -
const UNDERSCORE = 95 // _
const COLON = 58
const PLUS = 43

function isEmojiNameChar(ch: number): boolean {
  return (
    (ch >= 97 && ch <= 122) || // a-z
    (ch >= 48 && ch <= 57) || // 0-9
    ch === UNDERSCORE ||
    ch === PLUS ||
    ch === HYPHEN
  )
}

function parseEmoji(cx: InlineContext, next: number, pos: number): number {
  if (next !== COLON) return -1
  let i = pos + 1
  while (i < cx.end && isEmojiNameChar(cx.char(i))) i++
  if (i === pos + 1 || i >= cx.end || cx.char(i) !== COLON) return -1
  return cx.addElement(cx.elt('Emoji', pos, i + 1))
}

// ---- Footnote definition (block) ----
// Matches `[^id]:` at the start of a line (up to 3 spaces indent).
// Single-line body only for v0.5; multi-paragraph continuation is a future
// enhancement.
const FOOTNOTE_DEF_RE = /^[ \t]{0,3}\[\^([a-zA-Z0-9_-]+)\]:(.*)/

const FootnoteDefinitionParser = {
  name: 'FootnoteDefinition',
  // Before LinkReference so `[^1]:` is never mistaken for a link ref.
  before: 'LinkReference',
  parse(cx: BlockContext, line: Line): boolean {
    if (!FOOTNOTE_DEF_RE.test(line.text)) return false
    const from = cx.lineStart
    // Determine the end of the `[^id]:` marker (excluding trailing content).
    const markerEnd = from + line.text.indexOf(':') + 1
    const to = from + line.text.length
    // Advance past the current line so the main parse loop starts on the next.
    cx.nextLine()
    cx.addElement(
      cx.elt('FootnoteDefinition', from, to, [cx.elt('FootnoteDefinitionMark', from, markerEnd)]),
    )
    return true
  },
}

// ---- Footnote reference (inline) ----
const L_BRACKET = 91 // [
const CARET = 94 // ^
const R_BRACKET = 93 // ]
const BANG = 33 // !
const HASH = 35 // #
const PIPE = 124 // |
const CR = 13 // \r

// ---- WikiLink (inline, ADR 0017 §2.1) ----
// Supports single-line `[[target]]`, `[[target|alias]]`, `[[target#heading]]`,
// `[[target#heading|alias]]`, `[[#heading]]`, and `[[#heading|alias]]`.
// Rejects `![[...]]` embeds, cross-line spans, nested brackets, single `]`
// inside (preserving CommonMark `[[text](url)]`), empty targets, empty `#`
// headings, and empty `|` aliases.
function parseWikiLink(cx: InlineContext, next: number, pos: number): number {
  if (next !== L_BRACKET || cx.char(pos + 1) !== L_BRACKET) return -1
  // v0.8 non-goal: never parse `![[...]]` block embeds or `[[[...]]]` triple brackets.
  if (pos > 0 && (cx.char(pos - 1) === BANG || cx.char(pos - 1) === L_BRACKET)) return -1
  if (pos + 2 < cx.end && cx.char(pos + 2) === L_BRACKET) return -1

  let closePos = -1
  for (let i = pos + 2; i < cx.end; i++) {
    const ch = cx.char(i)
    if (ch === NEWLINE || ch === CR || ch === L_BRACKET) return -1
    if (ch === R_BRACKET) {
      if (i + 1 < cx.end && cx.char(i + 1) === R_BRACKET) {
        if (i + 2 < cx.end && cx.char(i + 2) === R_BRACKET) return -1
        closePos = i
        break
      }
      return -1
    }
  }
  if (closePos < 0) return -1

  const innerFrom = pos + 2
  const innerTo = closePos
  if (innerFrom >= innerTo) return -1

  let pipePos = -1
  for (let i = innerFrom; i < innerTo; i++) {
    if (cx.char(i) === PIPE) {
      pipePos = i
      break
    }
  }

  const leftEnd = pipePos >= 0 ? pipePos : innerTo
  let hashPos = -1
  for (let i = innerFrom; i < leftEnd; i++) {
    if (cx.char(i) === HASH) {
      hashPos = i
      break
    }
  }

  const targetEnd = hashPos >= 0 ? hashPos : leftEnd
  const targetTrimmed = cx.slice(innerFrom, targetEnd).trim()
  const headingTrimmed = hashPos >= 0 ? cx.slice(hashPos + 1, leftEnd).trim() : ''
  const aliasTrimmed = pipePos >= 0 ? cx.slice(pipePos + 1, innerTo).trim() : ''

  if (hashPos < 0) {
    if (!targetTrimmed) return -1
  } else {
    if (!headingTrimmed) return -1
  }
  if (pipePos >= 0 && !aliasTrimmed) return -1

  const children = [cx.elt('WikiLinkMark', pos, innerFrom)]
  if (targetEnd > innerFrom && targetTrimmed) {
    children.push(cx.elt('WikiLinkTarget', innerFrom, targetEnd))
  }
  if (hashPos >= 0) {
    children.push(cx.elt('WikiLinkMark', hashPos, hashPos + 1))
    children.push(cx.elt('WikiLinkHeading', hashPos + 1, leftEnd))
  }
  if (pipePos >= 0) {
    children.push(cx.elt('WikiLinkMark', pipePos, pipePos + 1))
    children.push(cx.elt('WikiLinkAlias', pipePos + 1, innerTo))
  }
  children.push(cx.elt('WikiLinkMark', closePos, closePos + 2))
  return cx.addElement(cx.elt('WikiLink', pos, closePos + 2, children))
}

function isFootnoteIdChar(ch: number): boolean {
  return (
    (ch >= 97 && ch <= 122) || // a-z
    (ch >= 65 && ch <= 90) || // A-Z
    (ch >= 48 && ch <= 57) || // 0-9
    ch === HYPHEN ||
    ch === UNDERSCORE
  )
}

function parseFootnoteRef(cx: InlineContext, next: number, pos: number): number {
  if (next !== L_BRACKET) return -1
  if (cx.char(pos + 1) !== CARET) return -1
  const idStart = pos + 2
  if (idStart >= cx.end) return -1
  let i = idStart
  while (i < cx.end && isFootnoteIdChar(cx.char(i))) i++
  if (i === idStart) return -1 // empty id
  if (i >= cx.end || cx.char(i) !== R_BRACKET) return -1
  const marks = [cx.elt('FootnoteRefMark', pos, pos + 2), cx.elt('FootnoteRefMark', i, i + 1)]
  return cx.addElement(cx.elt('FootnoteRef', pos, i + 1, marks))
}

// ---- Raw-space inline image paths (R10I-06, ADR 0012 §2.4) ----
// Standard CommonMark rejects spaces in unbracketed destinations, so lezer's
// LinkEnd falls back to a shortcut reference image `![alt]`. For images only
// (never links), when `(...)` contains a space, no quotes, and ends with a
// common image extension (case-insensitive), treat the whole inner slice as
// the image URL. Produces the exact same Image AST shape as standard inline
// images so both hybrid view and HTML export handle it identically.
// Reuses BACKSLASH (declared above for parseInlineMath) and R_BRACKET (footnote ref).
const SPACE = 32
const DQUOTE = 34 // "
const SQUOTE = 39 // '
const L_PAREN = 40 // (
const R_PAREN = 41 // )
const LT = 60 // <
const SPACE_IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i

function parseSpaceImageEnd(cx: InlineContext, next: number, pos: number): number {
  if (next !== R_BRACKET || cx.char(pos + 1) !== L_PAREN) return -1
  const imgIdx = cx.findOpeningDelimiter(InlineContext.imageStart)
  if (imgIdx === null) return -1
  // Only apply when the closest open bracket delimiter is `![`, not `[`.
  const linkIdx = cx.findOpeningDelimiter(InlineContext.linkStart)
  if (linkIdx !== null && linkIdx > imgIdx) return -1

  let closeParen = -1
  let parenDepth = 0
  let escaped = false
  for (let i = pos + 2; i < cx.end; i++) {
    const ch = cx.char(i)
    if (ch < 32 || ch === 127) return -1
    if (ch === DQUOTE || ch === SQUOTE) return -1
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === BACKSLASH) {
      escaped = true
      continue
    }
    if (ch === L_PAREN) {
      parenDepth++
    } else if (ch === R_PAREN) {
      if (parenDepth === 0) {
        closeParen = i
        break
      }
      parenDepth--
    }
  }
  if (closeParen < 0) return -1

  let urlFrom = pos + 2
  while (urlFrom < closeParen && cx.char(urlFrom) === SPACE) urlFrom++
  let urlTo = closeParen
  while (urlTo > urlFrom && cx.char(urlTo - 1) === SPACE) urlTo--
  if (urlFrom >= urlTo || cx.char(urlFrom) === LT) return -1

  const dest = cx.slice(urlFrom, urlTo)
  if (!dest.includes(' ') || !SPACE_IMAGE_EXT_RE.test(dest)) return -1

  const openDelim = cx.getDelimiterAt(imgIdx)
  if (!openDelim) return -1
  const content = cx.takeContent(imgIdx)
  content.unshift(cx.elt('LinkMark', openDelim.from, openDelim.to))
  content.push(cx.elt('LinkMark', pos, pos + 1))
  content.push(cx.elt('LinkMark', pos + 1, pos + 2))
  content.push(cx.elt('URL', urlFrom, urlTo))
  content.push(cx.elt('LinkMark', closeParen, closeParen + 1))
  return cx.addElement(cx.elt('Image', openDelim.from, closeParen + 1, content))
}

export const workbenchSyntaxExtensions: MarkdownConfig[] = [
  // Pandoc-style `X^2^` / `H~2~O` (ADR 0012 §2.2). Subscript rejects `~~`, so
  // GFM strikethrough keeps working.
  Superscript,
  Subscript,
  {
    defineNodes: [
      { name: 'FrontMatter', block: true },
      { name: 'FrontMatterMark' },
      { name: 'FrontMatterContent' },
      { name: 'BlockMath', block: true },
      { name: 'BlockMathMark' },
      { name: 'BlockMathContent' },
      { name: 'InlineMath' },
      { name: 'InlineMathMark' },
      { name: 'Highlight' },
      { name: 'HighlightMark' },
      { name: 'Emoji' },
      { name: 'FootnoteDefinition', block: true },
      { name: 'FootnoteDefinitionMark' },
      { name: 'FootnoteRef' },
      { name: 'FootnoteRefMark' },
      { name: 'WikiLink' },
      { name: 'WikiLinkMark' },
      { name: 'WikiLinkTarget' },
      { name: 'WikiLinkHeading' },
      { name: 'WikiLinkAlias' },
    ],
    parseBlock: [IndentedCodeParser, FrontMatterParser, BlockMathParser, FootnoteDefinitionParser],
    parseInline: [
      { name: 'InlineMath', parse: parseInlineMath, before: 'Emphasis' },
      { name: 'Highlight', parse: parseHighlight, after: 'Emphasis' },
      { name: 'Emoji', parse: parseEmoji, after: 'Emphasis' },
      { name: 'FootnoteRef', parse: parseFootnoteRef, before: 'Link' },
      { name: 'WikiLink', parse: parseWikiLink, before: 'Link' },
      { name: 'SpaceImageEnd', parse: parseSpaceImageEnd, before: 'LinkEnd' },
    ],
  },
]
