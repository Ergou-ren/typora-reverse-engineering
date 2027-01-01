// Pure hybrid-mode decoration computation: given an EditorState and a set of
// document ranges to process, returns the delimiter ranges to hide, the
// content ranges to style, line classes, and widget descriptors. No DOM,
// no CM6 view — testable in Node.
import type { EditorState, Text } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import { decodeMarkdownTitle, parseMarkdownTitle, resolveImageSrc, type ImageSrc } from './images'
import { eligibleRanges, anyIntersects, intersectsInclusive, type SelRange } from './eligibility'
import { alertTypeFromLine, type AlertType } from './alertInfo'
import { t, type Key } from '../../i18n'
import { footnoteNumberingField } from './footnoteNumbering'
import { normalizeFootnoteId, footnoteRefId, footnoteDefId } from './footnoteInfo'
import { linkDefinitionsField, parseLinkOrImageNode, EMPTY_LINK_REFS } from './linkRefs'
import { findInlineHtmlSpans } from './inlineHtml'
import { looksLikeShortcode, type EmojiNames } from './emoji'
import { parseWikiLinkRaw, type ParsedWikiLink } from './wikilink'
import { classifyTaskDate, extractTaskDueDate, formatLocalDate } from '../tasks/taskModel'
import { betweenProseText, tabIndentSettingFacet } from './tabIndent'
import { legacyParagraphTabs } from './parserConfig'
import { collectParagraphGapLines } from './paragraphGap'

export interface HiddenRange {
  from: number
  to: number
}

export interface MarkRange {
  from: number
  to: number
  class: string
}

export interface LineClass {
  from: number
  class: string
}

export type WidgetDescriptor =
  | { from: number; to: number; kind: 'bullet' }
  | { from: number; to: number; kind: 'inlineMath'; data: { tex: string } }
  | { from: number; to: number; kind: 'fenceHeader'; data: { lang: string } }
  | { from: number; to: number; kind: 'checkbox'; data: { checked: boolean } }
  | {
      from: number
      to: number
      kind: 'image'
      data: {
        alt: string
        title: string | null
        src: ImageSrc
        rawDest: string
        block: boolean
        standalone: boolean
      }
    }
  | { from: number; to: number; kind: 'alertHeader'; data: { type: AlertType; title: string } }
  | { from: number; to: number; kind: 'footnoteRef'; data: { number: number } }
  | { from: number; to: number; kind: 'footnoteDefMark'; data: { number: number } }
  | { from: number; to: number; kind: 'emoji'; data: { emoji: string } }
  | { from: number; to: number; kind: 'inlineHtml'; data: { html: string } }

export interface HybridDecorations {
  hidden: HiddenRange[]
  marks: MarkRange[]
  lines: LineClass[]
  widgets: WidgetDescriptor[]
  /** A `:name:` shape was seen with no table supplied (`emojiNames` was
   * null/undefined), so nothing could be replaced. This is the lazy-load
   * trigger: load the table, then recompute. Unknown names are not reported
   * here — they stay literal and need no reload. */
  tableNotLoaded: boolean
  /** An allowed inline HTML construct was seen while `renderInlineHtml` was
   * null/undefined — lazy-load trigger for `inlineHtmlRender.ts`. */
  inlineHtmlRendererNotLoaded: boolean
}

export interface HybridOptions {
  docPath: string | null
  /** Ranges replaced by the block layer — no inline decorations inside. */
  skipRanges?: readonly SelRange[]
  /** Shortcode name table; null while it is not loaded (ADR 0012 §2.2). */
  emojiNames?: EmojiNames | null
  /** Lazily loaded inline HTML renderer (`inlineHtmlRender.ts`); null while
   * not loaded (ADR 0013 §2.1). */
  renderInlineHtml?: ((raw: string, voidTag: boolean) => string) | null
  /** O(1) existence check for WikiLink targets; when omitted defaults to true. */
  wikiLinkExists?: (parsed: ParsedWikiLink) => boolean
  /** Local date (`YYYY-MM-DD`) used to classify task due-date badges; defaults to today. */
  today?: string
}

const HEADING_RE = /^ATXHeading([1-6])$/
const SETEXT_RE = /^SetextHeading([12])$/
const BLOCKQUOTE_PREFIX_RE = /^(?:[ ]{0,3}> ?)+/
const BLANK_TAB_LINE_RE = /^((?:[ ]{0,3}> ?)*)(\t+)$/
const TAB_INDENT_EXCLUDED_ANCESTORS = new Set([
  'FencedCode',
  'CodeBlock',
  'FrontMatter',
  'BlockMath',
  'HTMLBlock',
  'CommentBlock',
  'Table',
  'ListItem',
  'BulletList',
  'OrderedList',
])
const INLINE_RE =
  /^(StrongEmphasis|Emphasis|InlineCode|Strikethrough|Link|WikiLink|ATXHeading[1-6]|InlineMath|Highlight|Superscript|Subscript|Emoji)$/
const INLINE_HTML_CONTAINER_RE =
  /^(Paragraph|ATXHeading[1-6]|SetextHeading[12]|Task|StrongEmphasis|Emphasis|Link|Strikethrough|Highlight|Superscript|Subscript)$/

/**
 * Computes hybrid-mode decorations for the given document ranges.
 * Inline reveal rule: a construct is expanded iff any selection range
 * intersects it, boundaries inclusive. Block-marker reveal rule: markers
 * show their source when any selection range touches the marker's line.
 *
 * Each range is iterated with its own `tree.iterate({from,to})` so nodes
 * outside the viewport are never descended into.
 */
export function computeHybridDecorations(
  state: EditorState,
  ranges: readonly SelRange[],
  opts: HybridOptions = { docPath: null },
): HybridDecorations {
  const hidden: HiddenRange[] = []
  const marks: MarkRange[] = []
  const lines: LineClass[] = []
  const widgets: WidgetDescriptor[] = []
  let tableNotLoaded = false
  let inlineHtmlRendererNotLoaded = false
  // Selection-reveal eligibility (R05RT-18/19): a range is eligible iff it
  // is empty, OR it sits on one line without covering that whole line.
  // Ineligible ranges (select-all, full-line triple-click, multi-line)
  // reveal nothing.
  const sel: readonly SelRange[] = eligibleRanges(state)
  const tree = syntaxTree(state)
  const today = opts.today ?? formatLocalDate()

  // Footnote numbering (debounced; may be empty on first render).
  const fnNumbering = state.field(footnoteNumberingField, false) ?? {
    idToNumber: new Map<string, number>(),
    defPositions: new Map<string, number>(),
  }

  // Link reference definitions (debounced cache; O(1) lookup, never walks doc).
  const linkRefs = state.field(linkDefinitionsField, false) ?? EMPTY_LINK_REFS

  // QuoteMark positions that belong to the first line of an alert blockquote
  // and are covered by an alertHeader widget — handleQuoteMark skips them.
  const alertFirstQuoteMarks = new Set<number>()
  // Line start offsets whose leading prose `\t` line class was already emitted.
  const decoratedTabLines = new Set<number>()

  function lineTouched(pos: number): boolean {
    const line = state.doc.lineAt(pos)
    return sel.some((r) => intersectsInclusive(r, { from: line.from, to: line.to }))
  }

  function pushLine(from: number, cls: string): void {
    lines.push({ from, class: cls })
  }

  function blockLineRange(node: SelRange): { from: number; to: number }[] {
    const first = state.doc.lineAt(node.from)
    const last = state.doc.lineAt(Math.max(node.to - 1, node.from))
    const out: { from: number; to: number }[] = []
    for (let n = first.number; n <= last.number; n++) {
      const l = state.doc.line(n)
      out.push({ from: l.from, to: l.to })
    }
    return out
  }

  function handleFencedCode(n: SyntaxNode): void {
    const blockLines = blockLineRange(n)
    const firstLine = blockLines[0]
    const lastLine = blockLines[blockLines.length - 1]
    for (const l of blockLines) {
      let cls = 'wb-codeblock'
      if (l.from === firstLine.from) cls += ' wb-codeblock-first'
      if (l.from === lastLine.from) cls += ' wb-codeblock-last'
      pushLine(l.from, cls)
    }
    // Fence lines become thin chrome unless the caret line touches them
    // (same reveal rule as other block markers): the opening fence line is
    // replaced by a header bar showing the language, the closing fence line
    // by a thin rule. Untouched fence lines show raw source.
    const info = n.getChild('CodeInfo')
    const lang = info ? state.doc.sliceString(info.from, info.to) : ''
    if (!lineTouched(firstLine.from)) {
      widgets.push({
        from: firstLine.from,
        to: firstLine.to,
        kind: 'fenceHeader',
        data: { lang },
      })
    }
    if (lastLine.from !== firstLine.from && !lineTouched(lastLine.from)) {
      hidden.push({ from: lastLine.from, to: lastLine.to })
      pushLine(lastLine.from, 'wb-fence-close')
    }
  }

  function handleIndentedCode(n: SyntaxNode): void {
    const blockLines = blockLineRange(n)
    const firstLine = blockLines[0]
    const lastLine = blockLines[blockLines.length - 1]
    for (const l of blockLines) {
      let cls = 'wb-codeblock'
      if (l.from === firstLine.from) cls += ' wb-codeblock-first'
      if (l.from === lastLine.from) cls += ' wb-codeblock-last'
      pushLine(l.from, cls)
    }
  }

  function quoteDepth(n: SyntaxNode): number {
    let depth = 0
    let cur: SyntaxNode | null = n
    while (cur) {
      if (cur.name === 'Blockquote') depth += 1
      cur = cur.parent
    }
    return depth
  }

  function handleQuoteMark(n: SyntaxNode): void {
    if (lineTouched(n.from)) return
    // Skip marks covered by an alertHeader widget on the first line.
    if (alertFirstQuoteMarks.has(n.from)) return
    // Hide the `>` plus one following space.
    let to = n.to
    if (state.doc.sliceString(to, to + 1) === ' ') to += 1
    hidden.push({ from: n.from, to })
  }

  function handleBlockquote(n: SyntaxNode): void {
    const depth = quoteDepth(n)
    const blockLines = blockLineRange(n)
    let cls = 'wb-quote'
    if (depth === 2) cls += ' wb-quote-d2'
    else if (depth >= 3) cls += ' wb-quote-d3'
    // Lines inside a nested quote are classed by the nested quote itself
    // (deepest wins), so skip lines covered by a child Blockquote.
    const nested: SyntaxNode[] = []
    collectNestedQuotes(n, nested)
    for (const l of blockLines) {
      const inNested = nested.some((q) => q.from <= l.from && q.to >= l.to)
      if (!inNested) pushLine(l.from, cls)
    }
  }

  // Direct-child Blockquotes only (deeper nesting is handled by those
  // children themselves).
  function collectNestedQuotes(n: SyntaxNode, out: SyntaxNode[]): void {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.name === 'Blockquote') {
        out.push(c)
      } else if (c.name !== 'Document') {
        collectNestedQuotes(c, out)
      }
    }
  }

  /**
   * Returns the GFM alert type for a top-level Blockquote whose first content
   * line is exactly `[!NOTE]` etc., or null for regular blockquotes / nested
   * ones (ADR 0012 §2.3).
   */
  function detectAlertType(n: SyntaxNode): AlertType | null {
    // Nested blockquotes are not alerts.
    for (let p = n.parent; p; p = p.parent) {
      if (p.name === 'Blockquote') return null
    }
    // Find the first QuoteMark child and read the content on that line.
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.name === 'QuoteMark') {
        let pos = c.to
        if (state.doc.sliceString(pos, pos + 1) === ' ') pos++
        const lineEnd = state.doc.lineAt(pos).to
        return alertTypeFromLine(state.doc.sliceString(pos, lineEnd))
      }
    }
    return null
  }

  /**
   * Applies alert decorations for a GFM alert blockquote:
   *   - `wb-alert wb-alert-{type}` line class on all non-nested lines.
   *   - When the first line is not touched: an alertHeader widget replaces it,
   *     and the first QuoteMark is recorded so handleQuoteMark skips it.
   */
  function handleAlertBlockquote(n: SyntaxNode, alertType: AlertType): void {
    const blockLines = blockLineRange(n)
    const cls = `wb-alert wb-alert-${alertType}`
    const nested: SyntaxNode[] = []
    collectNestedQuotes(n, nested)
    for (const l of blockLines) {
      const inNested = nested.some((q) => q.from <= l.from && q.to >= l.to)
      if (!inNested) pushLine(l.from, cls)
    }

    const firstLine = blockLines[0]
    if (!lineTouched(firstLine.from)) {
      widgets.push({
        from: firstLine.from,
        to: firstLine.to,
        kind: 'alertHeader',
        data: {
          type: alertType,
          title: t(`alert.${alertType}` as Key),
        },
      })
      // Record the first QuoteMark so handleQuoteMark won't create a hidden
      // range that would overlap the widget's replace range.
      for (let c = n.firstChild; c; c = c.nextSibling) {
        if (c.name === 'QuoteMark') {
          alertFirstQuoteMarks.add(c.from)
          break
        }
      }
    }
  }

  function handleFootnoteRef(n: SyntaxNode): void {
    if (anyIntersects(sel, n)) return // cursor inside: show raw source
    const raw = state.doc.sliceString(n.from, n.to)
    const rawId = footnoteRefId(raw)
    if (!rawId) return
    const id = normalizeFootnoteId(rawId)
    // If the numbering hasn't been computed yet, show the id as a placeholder.
    const num = fnNumbering.idToNumber.get(id) ?? 0
    widgets.push({ from: n.from, to: n.to, kind: 'footnoteRef', data: { number: num } })
  }

  function handleFootnoteDefinition(n: SyntaxNode): void {
    const markNode = n.getChild('FootnoteDefinitionMark')
    if (!markNode) return
    const rawMark = state.doc.sliceString(markNode.from, markNode.to)
    const rawId = footnoteDefId(rawMark)
    if (!rawId) return
    const id = normalizeFootnoteId(rawId)
    const num = fnNumbering.idToNumber.get(id) ?? 0
    // Add a line class to the whole definition line.
    pushLine(n.from, 'wb-footnote-def')
    // Replace the `[^id]:` marker with a styled number, unless cursor is on
    // this line (reveal the raw marker text).
    if (!lineTouched(n.from)) {
      widgets.push({
        from: markNode.from,
        to: markNode.to,
        kind: 'footnoteDefMark',
        data: { number: num },
      })
    }
  }

  function handleListMark(n: SyntaxNode): void {
    const item = n.parent
    const list = item?.parent
    if (list?.name === 'OrderedList') {
      // Ordered markers stay as text, muted.
      marks.push({ from: n.from, to: n.to, class: 'wb-list-ordered' })
      return
    }
    if (lineTouched(n.from)) return
    widgets.push({ from: n.from, to: n.to, kind: 'bullet' })
  }

  function handleTaskMarker(n: SyntaxNode): void {
    if (insideCode(n)) return
    const text = state.doc.sliceString(n.from, n.to)
    const checked = text.includes('x') || text.includes('X')
    if (!lineTouched(n.from)) {
      widgets.push({ from: n.from, to: n.to, kind: 'checkbox', data: { checked } })
    }
    const line = state.doc.lineAt(n.from)
    if (n.to < line.to) {
      const body = state.doc.sliceString(n.to, line.to)
      const match = extractTaskDueDate(body)
      if (match) {
        const from = n.to + match.from
        const to = n.to + match.to
        if (!inSkip(from, to) && !anyIntersects(sel, { from, to })) {
          const cls = checked
            ? 'wb-task-date wb-task-date-done'
            : `wb-task-date wb-task-date-${classifyTaskDate(match.date, today)}`
          marks.push({ from, to, class: cls })
        }
      }
    }
  }

  function handleHorizontalRule(n: SyntaxNode): void {
    const line = state.doc.lineAt(n.from)
    if (lineTouched(n.from)) return
    hidden.push({ from: line.from, to: line.to })
    pushLine(line.from, 'wb-hr')
  }

  function handleSetext(n: SyntaxNode, level: string): void {
    // Style the text line like an ATX heading; the underline stays visible
    // but muted. HeaderMark is the underline run.
    const headerMark = n.getChild('HeaderMark')
    const textTo = headerMark ? headerMark.from : n.to
    // Trim trailing newline before the underline.
    let end = textTo
    while (end > n.from && /[\n\r ]/.test(state.doc.sliceString(end - 1, end))) end -= 1
    if (n.from < end) {
      marks.push({ from: n.from, to: end, class: `wb-h${level}` })
    }
    if (headerMark) {
      marks.push({ from: headerMark.from, to: headerMark.to, class: 'wb-setext-underline' })
    }
  }

  function isStandaloneImageInParagraph(imgNode: SyntaxNode): boolean {
    const para = imgNode.parent
    if (!para || para.name !== 'Paragraph') return false
    let pos = para.from
    for (let c = para.firstChild; c; c = c.nextSibling) {
      if (c.from > pos && state.doc.sliceString(pos, c.from).trim() !== '') return false
      if (c.from === imgNode.from && c.to === imgNode.to && c.name === 'Image') {
        pos = c.to
        continue
      }
      if (c.name === 'QuoteMark') {
        pos = c.to
        continue
      }
      return false
    }
    if (para.to > pos && state.doc.sliceString(pos, para.to).trim() !== '') return false
    return true
  }

  function handleImage(n: SyntaxNode): void {
    const parsed = parseLinkOrImageNode(n, state.doc)
    if (!parsed) return
    let rawDest: string | null = null
    let title: string | null = null
    if (parsed.kind === 'inline') {
      rawDest = parsed.rawDest
      const titleNode = n.getChild('LinkTitle')
      if (titleNode) {
        const decoded = parseMarkdownTitle(state.doc.sliceString(titleNode.from, titleNode.to))
        title = decoded !== '' ? decoded : null
      }
    } else {
      const def = linkRefs.get(parsed.normalizedLabel)
      if (!def) {
        // Undefined reference image: render as plain text (ADR 0012 §2.4).
        marks.push({ from: n.from, to: n.to, class: 'wb-link-plain' })
        return
      }
      rawDest = def.rawDest
      if (def.title !== null) {
        const decoded = decodeMarkdownTitle(def.title)
        title = decoded !== '' ? decoded : null
      }
    }
    if (rawDest === null) return
    if (anyIntersects(sel, n)) return // revealed: raw source only
    const alt = state.doc.sliceString(parsed.open.to, parsed.close.from)
    // Block display when the image is alone on its line; caption applies only
    // when the image occupies its own paragraph (ADR 0012 §2.4).
    const line = state.doc.lineAt(n.from)
    const before = state.doc.sliceString(line.from, n.from).trim()
    const after = state.doc.sliceString(n.to, line.to).trim()
    const block = before === '' && after === ''
    const standalone = isStandaloneImageInParagraph(n)
    widgets.push({
      from: n.from,
      to: n.to,
      kind: 'image',
      data: {
        alt,
        title,
        src: resolveImageSrc(rawDest, opts.docPath),
        rawDest,
        block,
        standalone,
      },
    })
  }

  function handleLinkReference(n: SyntaxNode): void {
    for (const l of blockLineRange(n)) pushLine(l.from, 'wb-link-def')
  }

  function handleTable(n: SyntaxNode): void {
    for (const l of blockLineRange(n)) pushLine(l.from, 'wb-table-raw')
  }

  /**
   * Marks the first line of a document-level or blockquote paragraph that has
   * leading real `\t` characters with `.wb-para-tab-line` (`tab-size: 2em` in
   * CSS) so Chinese first-line indentation scales with `--editor-font-size`
   * without wrapping `\t` in an `inline-block` `<span>` or hiding the
   * underlying `\t` character (ADR 0012 §2.5, Issue #191, #356).
   */
  function handleParagraphIndent(n: SyntaxNode): void {
    const parentName = n.parent?.name
    if (parentName !== 'Document' && parentName !== 'Blockquote') return
    const firstLine = state.doc.lineAt(n.from)
    if (decoratedTabLines.has(firstLine.from)) return
    const prefix = firstLine.text
    let tabOffset = parentName === 'Document' && legacyParagraphTabs(prefix) ? 1 : 0
    if (parentName === 'Blockquote') {
      const m = BLOCKQUOTE_PREFIX_RE.exec(prefix)
      if (m) tabOffset = m[0].length
    }
    if (tabOffset >= prefix.length || prefix.charCodeAt(tabOffset) !== 9) return
    let tabEnd = tabOffset
    while (tabEnd < prefix.length && prefix.charCodeAt(tabEnd) === 9) tabEnd++
    if (inSkip(firstLine.from + tabOffset, firstLine.from + tabEnd)) return
    decoratedTabLines.add(firstLine.from)
    pushLine(firstLine.from, 'wb-para-tab-line')
  }

  /**
   * Marks inline tabs in visible prose with `.wb-para-tab` and whitespace-only
   * lines containing leading `\t` with `.wb-para-tab-line` within the visible
   * viewport so pressing `Tab` on an empty line immediately positions the caret
   * at `2em` before the user types the first character.
   */
  function decorateVisibleTabLines(range: SelRange): void {
    const firstLineNum = state.doc.lineAt(range.from).number
    const lastLineNum = state.doc.lineAt(range.to).number
    for (let lineNum = firstLineNum; lineNum <= lastLineNum; lineNum++) {
      const line = state.doc.line(lineNum)
      if (!line.text.includes('\t')) continue
      if (state.facet(tabIndentSettingFacet) === 'tab') {
        const start = Math.max(line.from, range.from)
        const visible = line.text.slice(start - line.from, range.to - line.from)
        for (const run of visible.matchAll(/\t+/g)) {
          const from = start + run.index
          const to = from + run[0].length
          if (!betweenProseText(state, from, to) || inSkip(from, to)) continue
          for (let pos = from; pos < to; pos++) {
            marks.push({ from: pos, to: pos + 1, class: 'wb-para-tab' })
          }
        }
      }
      if (decoratedTabLines.has(line.from)) continue
      const m = BLANK_TAB_LINE_RE.exec(line.text)
      if (!m) continue
      const tabStart = line.from + m[1].length
      const tabEnd = line.to
      if (inSkip(tabStart, tabEnd)) continue
      let excluded = false
      for (let cur: SyntaxNode | null = tree.resolveInner(line.from, 1); cur; cur = cur.parent) {
        if (TAB_INDENT_EXCLUDED_ANCESTORS.has(cur.name)) {
          excluded = true
          break
        }
      }
      if (excluded) continue
      decoratedTabLines.add(line.from)
      pushLine(line.from, 'wb-para-tab-line')
    }
  }

  // Node types that suppress inline hybrid processing inside them.
  function insideCode(n: SyntaxNode): boolean {
    let cur: SyntaxNode | null = n.parent
    while (cur) {
      if (cur.name === 'FencedCode' || cur.name === 'CodeBlock') return true
      cur = cur.parent
    }
    return false
  }

  const skip = opts.skipRanges ?? []
  const inlineHtmlReplaced: SelRange[] = []
  function inSkip(from: number, to: number): boolean {
    if (skip.length > 0 && skip.some((s) => s.from <= from && to <= s.to)) return true
    if (inlineHtmlReplaced.length > 0) {
      // Spans are appended in document order; scanning from the tail breaks on
      // the first earlier span for O(1) cost on nodes after the last HTML span.
      for (let i = inlineHtmlReplaced.length - 1; i >= 0; i--) {
        const s = inlineHtmlReplaced[i]
        if (s.from <= from && to <= s.to) return true
        if (s.to <= from) break
      }
    }
    return false
  }

  function handleInlineHtmlContainer(container: SyntaxNode, range: SelRange): void {
    const spans = findInlineHtmlSpans(container, state.doc)
    for (const span of spans) {
      if (span.to < range.from || span.from > range.to) continue
      if (inlineHtmlReplaced.some((s) => s.from === span.from && s.to === span.to)) continue
      if (anyIntersects(sel, span)) continue // cursor inside: reveal raw source
      if (!opts.renderInlineHtml) {
        inlineHtmlRendererNotLoaded = true
        continue
      }
      const raw = state.doc.sliceString(span.from, span.to)
      if (!opts.emojiNames && !span.voidTag && looksLikeShortcode(raw)) {
        tableNotLoaded = true
      }
      const html = opts.renderInlineHtml(raw, span.voidTag)
      if (html === '') continue
      widgets.push({ from: span.from, to: span.to, kind: 'inlineHtml', data: { html } })
      inlineHtmlReplaced.push({ from: span.from, to: span.to })
    }
  }

  function handleFrontMatter(n: SyntaxNode): void {
    const blockLines = blockLineRange(n)
    for (const l of blockLines) pushLine(l.from, 'wb-frontmatter')
    // Delimiter lines become thin rules unless the caret line touches them.
    const fmarks = n.getChildren('FrontMatterMark')
    for (const m of fmarks) {
      const l = state.doc.lineAt(m.from)
      pushLine(l.from, 'wb-frontmatter-delim')
      if (!lineTouched(m.from)) {
        hidden.push({ from: l.from, to: l.to })
      }
    }
  }

  function handleInlineMath(n: SyntaxNode): void {
    if (anyIntersects(sel, n)) {
      // Revealed: raw source; the $ marks dim like other delimiters.
      for (const m of n.getChildren('InlineMathMark')) {
        marks.push({ from: m.from, to: m.to, class: 'wb-math-delim' })
      }
      return
    }
    const tex = state.doc.sliceString(n.from + 1, n.to - 1)
    widgets.push({ from: n.from, to: n.to, kind: 'inlineMath', data: { tex } })
  }

  function handleEmoji(n: SyntaxNode): void {
    if (!opts.emojiNames) tableNotLoaded = true
    const emoji = opts.emojiNames?.get(state.doc.sliceString(n.from + 1, n.to - 1))
    // Unknown name, or the table is not loaded yet: the source stays as
    // written, with no styling.
    if (!emoji) return
    if (anyIntersects(sel, n)) return // cursor inside: show raw source
    widgets.push({ from: n.from, to: n.to, kind: 'emoji', data: { emoji } })
  }

  for (const range of ranges) {
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(node) {
        const name = node.name

        // Nothing inside a block-layer or inline-HTML replacement gets inner decorations.
        if (inSkip(node.from, node.to)) return false

        // HTML comments: dim raw source, never hide (ADR 0013 §2.1).
        if (name === 'Comment') {
          marks.push({ from: node.from, to: node.to, class: 'wb-html-comment' })
          return false
        }
        if (name === 'CommentBlock') {
          for (const l of blockLineRange(node.node)) pushLine(l.from, 'wb-html-comment')
          return false
        }

        // Inline HTML spans among direct children of this container are
        // matched before descending so inner Markdown inside active spans is
        // skipped via `inlineHtmlReplaced`.
        if (INLINE_HTML_CONTAINER_RE.test(name) && !insideCode(node.node)) {
          handleInlineHtmlContainer(node.node, range)
        }

        // Block-level handling first.
        if (name === 'FencedCode') {
          handleFencedCode(node.node)
          return false
        }
        if (name === 'FrontMatter') {
          handleFrontMatter(node.node)
          return false
        }
        if (name === 'CodeBlock') {
          handleIndentedCode(node.node)
          return false
        }
        if (name === 'Blockquote') {
          const alertType = detectAlertType(node.node)
          if (alertType) {
            handleAlertBlockquote(node.node, alertType)
          } else {
            handleBlockquote(node.node)
          }
        } else if (name === 'QuoteMark') {
          handleQuoteMark(node.node)
          return
        } else if (name === 'ListMark') {
          handleListMark(node.node)
          return
        } else if (name === 'TaskMarker') {
          handleTaskMarker(node.node)
          return
        } else if (name === 'HorizontalRule') {
          handleHorizontalRule(node.node)
          return
        } else if (name === 'Image') {
          handleImage(node.node)
          return false
        } else if (name === 'FootnoteRef') {
          handleFootnoteRef(node.node)
          return false
        } else if (name === 'FootnoteDefinition') {
          handleFootnoteDefinition(node.node)
          return false
        } else if (name === 'LinkReference') {
          handleLinkReference(node.node)
          return false
        } else if (name === 'Paragraph') {
          handleParagraphIndent(node.node)
        } else if (name === 'Table') {
          handleTable(node.node)
        } else {
          const sm = SETEXT_RE.exec(name)
          if (sm) handleSetext(node.node, sm[1])
        }

        if (!INLINE_RE.test(name)) return
        const n = node.node
        if (insideCode(n)) return

        if (n.name === 'StrongEmphasis' || n.name === 'Emphasis') {
          const cls = n.name === 'StrongEmphasis' ? 'wb-strong' : 'wb-em'
          const marks2 = n.getChildren('EmphasisMark')
          if (marks2.length >= 2) {
            const open = marks2[0]
            const close = marks2[marks2.length - 1]
            if (open.to < close.from) {
              marks.push({ from: open.to, to: close.from, class: cls })
            }
            if (!anyIntersects(sel, n)) {
              for (const m of marks2) hidden.push({ from: m.from, to: m.to })
            }
          }
        } else if (n.name === 'InlineCode') {
          const codeMarks = n.getChildren('CodeMark')
          if (codeMarks.length >= 2) {
            const open = codeMarks[0]
            const close = codeMarks[codeMarks.length - 1]
            if (open.to < close.from) {
              marks.push({ from: open.to, to: close.from, class: 'wb-code' })
            }
            if (!anyIntersects(sel, n)) {
              for (const m of codeMarks) hidden.push({ from: m.from, to: m.to })
            }
          }
        } else if (n.name === 'Strikethrough') {
          const sMarks = n.getChildren('StrikethroughMark')
          if (sMarks.length >= 2) {
            const open = sMarks[0]
            const close = sMarks[sMarks.length - 1]
            if (open.to < close.from) {
              marks.push({ from: open.to, to: close.from, class: 'wb-strike' })
            }
            if (!anyIntersects(sel, n)) {
              for (const m of sMarks) hidden.push({ from: m.from, to: m.to })
            }
          }
        } else if (n.name === 'Highlight' || n.name === 'Superscript' || n.name === 'Subscript') {
          const cls =
            n.name === 'Highlight' ? 'wb-mark' : n.name === 'Superscript' ? 'wb-sup' : 'wb-sub'
          // Each construct's delimiter nodes are named after it: HighlightMark,
          // SuperscriptMark, SubscriptMark.
          const dMarks = n.getChildren(`${n.name}Mark`)
          if (dMarks.length >= 2) {
            const open = dMarks[0]
            const close = dMarks[dMarks.length - 1]
            if (open.to < close.from) {
              marks.push({ from: open.to, to: close.from, class: cls })
            }
            if (!anyIntersects(sel, n)) {
              for (const m of dMarks) hidden.push({ from: m.from, to: m.to })
            }
          }
        } else if (n.name === 'InlineMath') {
          handleInlineMath(n)
        } else if (n.name === 'Emoji') {
          handleEmoji(n)
        } else if (n.name === 'WikiLink') {
          const raw = state.doc.sliceString(n.from, n.to)
          const parsed = parseWikiLinkRaw(raw)
          if (parsed) {
            const exists = opts.wikiLinkExists ? opts.wikiLinkExists(parsed) : true
            const cls = exists ? 'wb-wikilink' : 'wb-wikilink-missing'
            if (anyIntersects(sel, n)) {
              marks.push({ from: n.from, to: n.to, class: cls })
            } else {
              const aliasNode = n.getChild('WikiLinkAlias')
              if (aliasNode && aliasNode.from < aliasNode.to) {
                if (n.from < aliasNode.from) hidden.push({ from: n.from, to: aliasNode.from })
                marks.push({ from: aliasNode.from, to: aliasNode.to, class: cls })
                if (aliasNode.to < n.to) hidden.push({ from: aliasNode.to, to: n.to })
              } else if (n.from + 2 < n.to - 2) {
                hidden.push({ from: n.from, to: n.from + 2 })
                marks.push({ from: n.from + 2, to: n.to - 2, class: cls })
                hidden.push({ from: n.to - 2, to: n.to })
              }
            }
          }
        } else if (n.name === 'Link') {
          const parsed = parseLinkOrImageNode(n, state.doc)
          if (parsed) {
            if (parsed.kind === 'ref' && !linkRefs.has(parsed.normalizedLabel)) {
              // Undefined reference link: display as plain text (ADR 0012 §2.4).
              marks.push({ from: n.from, to: n.to, class: 'wb-link-plain' })
            } else {
              if (parsed.open.to <= parsed.close.from) {
                marks.push({
                  from: parsed.open.to,
                  to: parsed.close.from,
                  class: 'wb-link',
                })
              }
              if (!anyIntersects(sel, n)) {
                hidden.push({ from: parsed.open.from, to: parsed.open.to })
                // Hide everything from `]` through the end of the Link:
                // `](url "title")`, `][id]`, `][]`, or `]`.
                hidden.push({ from: parsed.close.from, to: n.to })
              }
            }
          }
        } else {
          const hm = HEADING_RE.exec(n.name)
          if (hm) {
            const level = hm[1]
            const headerMark = n.getChild('HeaderMark')
            // Content starts after the mark and one following space.
            let contentFrom = n.from
            if (headerMark) {
              contentFrom = headerMark.to
              if (state.doc.sliceString(contentFrom, contentFrom + 1) === ' ') {
                contentFrom += 1
              }
            }
            if (contentFrom < n.to) {
              marks.push({ from: contentFrom, to: n.to, class: `wb-h${level}` })
            }
            if (headerMark) {
              if (!lineTouched(n.from)) {
                hidden.push({ from: headerMark.from, to: contentFrom })
              }
            }
          }
        }
      },
    })
    decorateVisibleTabLines(range)
  }

  for (const gap of collectParagraphGapLines(state, ranges, skip)) {
    pushLine(gap.from, gap.class)
  }

  return { hidden, marks, lines, widgets, tableNotLoaded, inlineHtmlRendererNotLoaded }
}

/**
 * Compute the document change that toggles the task marker starting at `pos`
 * (the `[` of `[ ]` / `[x]` / `[X]`). Returns null when the three characters
 * at `pos` are not a task marker — callers must bail in that case.
 */
export function toggleTaskAt(
  doc: Text,
  pos: number,
): { from: number; to: number; insert: string } | null {
  const marker = doc.sliceString(pos, pos + 3)
  if (!/^\[[ xX]\]$/.test(marker)) return null
  return { from: pos + 1, to: pos + 2, insert: marker[1] === ' ' ? 'x' : ' ' }
}
