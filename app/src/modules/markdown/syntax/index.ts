// Shared @lezer/markdown syntax extensions: FrontMatter, BlockMath,
// InlineMath. Pure lezer — no DOM, no CodeMirror view imports — so the
// exporter (ADR 0006) can reuse this exact module. Rules per ADR 0006 §2.2.
import type { MarkdownConfig, BlockContext, InlineContext, Line } from '@lezer/markdown'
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

export const workbenchSyntaxExtensions: MarkdownConfig[] = [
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
    ],
    parseBlock: [FrontMatterParser, BlockMathParser],
    parseInline: [{ name: 'InlineMath', parse: parseInlineMath, before: 'Emphasis' }],
  },
]
