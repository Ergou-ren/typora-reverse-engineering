// Lightweight inline HTML span matcher and lazy renderer loader (ADR 0013 §2.1,
// Issue #56). Keeps DOMPurify and the export renderer out of the startup chunk:
// `inlineHtmlRender.ts` is imported only when the viewport first sees an
// allowed inline HTML construct.
import type { Text } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { EDITOR_INLINE_HTML_TAGS, EDITOR_INLINE_VOID_TAGS } from '../export/editorHtmlAllowlist'
import type { EmojiNames } from './emoji'

export type InlineHtmlTagKind = 'open' | 'close' | 'void'

export interface ClassifiedHtmlTag {
  kind: InlineHtmlTagKind
  tag: string
}

export interface InlineHtmlSpan {
  from: number
  to: number
  tag: string
  voidTag: boolean
}

export type InlineHtmlRenderer = (
  raw: string,
  voidTag: boolean,
  docPath: string | null,
  localImageUrl: (path: string) => string | null,
  emojiNames: EmojiNames | null,
) => string

const CLOSE_TAG_RE = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>$/
const OPEN_TAG_RE = /^<([a-zA-Z][a-zA-Z0-9-]*)(?:[\s/>]|$)/
const SELF_CLOSE_RE = /\/\s*>$/

/**
 * Classifies a single `HTMLTag` token text against ADR 0013 §2.1's inline
 * allowlist. Returns `null` for disallowed tags, comments/declarations, stray
 * closing tags for void elements, or self-closing syntax on non-void tags.
 */
export function classifyInlineHtmlTag(raw: string): ClassifiedHtmlTag | null {
  if (!raw.startsWith('<') || !raw.endsWith('>')) return null
  const closeMatch = CLOSE_TAG_RE.exec(raw)
  if (closeMatch) {
    const tag = closeMatch[1].toLowerCase()
    if (!EDITOR_INLINE_HTML_TAGS.has(tag) || EDITOR_INLINE_VOID_TAGS.has(tag)) return null
    return { kind: 'close', tag }
  }
  const openMatch = OPEN_TAG_RE.exec(raw)
  if (!openMatch) return null
  const tag = openMatch[1].toLowerCase()
  if (!EDITOR_INLINE_HTML_TAGS.has(tag)) return null
  if (EDITOR_INLINE_VOID_TAGS.has(tag)) return { kind: 'void', tag }
  if (SELF_CLOSE_RE.test(raw)) return null
  return { kind: 'open', tag }
}

function subtreeHasTaint(node: SyntaxNode, doc: Text): boolean {
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.name === 'Comment') return true
    if (c.name === 'HTMLTag') {
      if (classifyInlineHtmlTag(doc.sliceString(c.from, c.to)) === null) return true
    } else if (c.firstChild && subtreeHasTaint(c, doc)) {
      return true
    }
  }
  return false
}

/**
 * Finds outermost matched inline HTML spans among the direct `HTMLTag`
 * children of `container`, staying strictly within single lines:
 * - Void tags (`<br>`, `<wbr>`, `<img>`) match immediately.
 * - Paired tags (`<kbd>…</kbd>`, `<sup>…</sup>`, …) match via a per-line strict
 *   stack.
 * - Unclosed tags, stray closing tags, crossed tags, cross-line tags, and
 *   disallowed tags produce no span and stay raw text without breaking later
 *   constructs.
 * - If any disallowed `HTMLTag` (e.g. `<Enter>`, `<script>`, `<video>`, `<foo>`)
 *   or inline `Comment` appears while outer tags are open on the stack, those
 *   outer tags are tainted and left as raw source so disallowed content and
 *   comments are never swallowed (ADR 0013 §2.1). Already-closed clean inner
 *   spans (e.g. `<b>x</b>` in `<span><b>x</b> <foo></span>`) may still render
 *   individually.
 * - Because only siblings of the same AST container are paired, a span never
 *   partially overlaps any enclosing or sibling Markdown node.
 */
export function findInlineHtmlSpans(container: SyntaxNode, doc: Text): InlineHtmlSpan[] {
  // Fast path: bail with zero allocations if no direct HTMLTag child exists.
  let hasHtmlTag = false
  for (let c = container.firstChild; c; c = c.nextSibling) {
    if (c.name === 'HTMLTag') {
      hasHtmlTag = true
      break
    }
  }
  if (!hasHtmlTag) return []

  const stack: { tag: string; from: number; to: number; tainted: boolean }[] = []
  const matched: InlineHtmlSpan[] = []
  let currentLine = -1

  function taintStack(): void {
    for (const entry of stack) entry.tainted = true
  }

  for (let c = container.firstChild; c; c = c.nextSibling) {
    if (c.name === 'Comment') {
      if (stack.length > 0) taintStack()
      continue
    }
    if (c.name !== 'HTMLTag') {
      if (stack.length > 0 && subtreeHasTaint(c, doc)) taintStack()
      continue
    }
    const startLine = doc.lineAt(c.from).number
    const endLine = doc.lineAt(c.to).number
    if (startLine !== endLine) {
      // Tag itself crosses a newline — cannot be replaced in a CM6 ViewPlugin.
      stack.length = 0
      currentLine = endLine
      continue
    }
    if (startLine !== currentLine) {
      // Cross-line pairing is intentionally skipped so unclosed/cross-line
      // tags never break following lines or violate CM6's single-line plugin
      // replace constraint.
      stack.length = 0
      currentLine = startLine
    }
    const info = classifyInlineHtmlTag(doc.sliceString(c.from, c.to))
    if (!info) {
      // Disallowed tag (e.g. <Enter>, <script>, <video>, <foo>): keep raw and
      // taint any enclosing open tags so this tag is never swallowed.
      if (stack.length > 0) taintStack()
      continue
    }
    if (info.kind === 'void') {
      matched.push({ from: c.from, to: c.to, tag: info.tag, voidTag: true })
    } else if (info.kind === 'open') {
      stack.push({ tag: info.tag, from: c.from, to: c.to, tainted: false })
    } else {
      // Strict nesting: only match when the top of the stack has the same tag.
      // If a matching open tag sits deeper under unclosed inner tags (crossed
      // nesting like `<kbd>text<strong>more</kbd></strong>`), discard the
      // crossed entries and taint any outer open tags without emitting a broken
      // span so raw text stays intact.
      const top = stack[stack.length - 1]
      if (top && top.tag === info.tag) {
        stack.pop()
        if (!top.tainted) {
          matched.push({ from: top.from, to: c.to, tag: info.tag, voidTag: false })
        }
      } else {
        for (let i = stack.length - 2; i >= 0; i--) {
          if (stack[i].tag === info.tag) {
            stack.length = i
            break
          }
        }
        if (stack.length > 0) taintStack()
      }
    }
  }

  if (matched.length <= 1) return matched
  // Spans produced by strict stack pairing form a laminar family (disjoint or
  // strictly nested). Sorting by `from` ascending then `to` descending ensures
  // any outer span always precedes inner spans (even with identical `from`),
  // so `s.from >= lastEnd` keeps only outermost spans without advancing
  // `lastEnd` on a shorter inner span.
  matched.sort((a, b) => a.from - b.from || b.to - a.to)
  const outermost: InlineHtmlSpan[] = []
  let lastEnd = -1
  for (const s of matched) {
    if (s.from >= lastEnd) {
      outermost.push(s)
      lastEnd = s.to
    }
  }
  return outermost
}

let renderer: InlineHtmlRenderer | null = null
let pending: Promise<InlineHtmlRenderer | null> | null = null

/** The loaded inline HTML renderer, or null while its chunk has not loaded. */
export function loadedInlineHtmlRenderer(): InlineHtmlRenderer | null {
  return renderer
}

/** Loads `inlineHtmlRender.ts` (DOMPurify + renderHtml) on first call; later
 * calls reuse the same promise. Load failure resolves to null so inline HTML
 * stays raw text without throwing. */
export function loadInlineHtmlRenderer(): Promise<InlineHtmlRenderer | null> {
  pending ??= import('./inlineHtmlRender')
    .then((m) => {
      renderer = m.renderInlineHtml
      return renderer
    })
    .catch(() => null)
  return pending
}
