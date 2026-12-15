// Pure block-HTML tag scanner, multi-block container matcher, and lazy
// renderer loader (ADR 0013 §2.1, ADR 0008, Issue #57). Dependency-free so
// DOMPurify and `renderHtml` stay out of the startup bundle until the viewport
// first sees an allowed HTML block.
import type { EditorState } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { EDITOR_BLOCK_HTML_TAGS } from '../../export/editorHtmlAllowlist'
import type { EmojiNames } from '../emoji'

/** Standard HTML void elements that never have a closing tag. */
const HTML_VOID_TAGS = new Set<string>([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/** Bounded sibling/byte search limits when pairing split container HTML blocks
 * (e.g. `<details>...\n\nMarkdown\n\n</details>`) so an unclosed opener in a
 * 10MB document never scans the whole tree (ADR 0008 §2.2). */
export const MAX_CONTAINER_PAIR_SIBLINGS = 200
export const MAX_CONTAINER_PAIR_BYTES = 64 * 1024

export interface HtmlBlockTagAnalysis {
  /** First HTML tag found in the block, or null for comments/declarations/empty. */
  leadingTag: { name: string; isClose: boolean } | null
  /** Open non-void tags still unclosed at the end of this HTMLBlock. */
  unclosed: string[]
  /** Closing tags that had no matching open tag inside this HTMLBlock. */
  unmatchedCloses: string[]
}

const TAG_NAME_START_RE = /[a-zA-Z]/
const TAG_NAME_CHAR_RE = /[a-zA-Z0-9-]/

/**
 * Linear-time HTML tag scanner over a single `HTMLBlock`'s raw text.
 * Skips HTML comments (`<!-- ... -->`) and quoted attribute values so `>`
 * inside attributes (e.g. `title="a>b"`) does not terminate tags early.
 */
export function analyzeHtmlBlockTags(raw: string): HtmlBlockTagAnalysis {
  const stack: string[] = []
  const unmatchedCloses: string[] = []
  let leadingTag: { name: string; isClose: boolean } | null = null
  const len = raw.length
  let i = 0

  // Skip leading ASCII whitespace to check declarations/comments early.
  while (i < len && (raw[i] === ' ' || raw[i] === '\t' || raw[i] === '\n' || raw[i] === '\r')) i++
  if (i >= len || raw[i] !== '<') {
    return { leadingTag: null, unclosed: [], unmatchedCloses: [] }
  }
  if (raw[i + 1] === '!' || raw[i + 1] === '?') {
    return { leadingTag: null, unclosed: [], unmatchedCloses: [] }
  }

  while (i < len) {
    const lt = raw.indexOf('<', i)
    if (lt < 0) break

    // Skip HTML comments `<!-- ... -->`.
    if (raw.startsWith('<!--', lt)) {
      const end = raw.indexOf('-->', lt + 4)
      if (end < 0) break
      i = end + 3
      continue
    }

    // Skip declarations / processing instructions inside the block.
    const next = raw[lt + 1]
    if (next === '!' || next === '?') {
      const gt = raw.indexOf('>', lt + 2)
      if (gt < 0) break
      i = gt + 1
      continue
    }

    let pos = lt + 1
    let isClose = false
    if (raw[pos] === '/') {
      isClose = true
      pos++
    }
    if (pos >= len || !TAG_NAME_START_RE.test(raw[pos])) {
      i = lt + 1
      continue
    }
    const nameStart = pos
    pos++
    while (pos < len && TAG_NAME_CHAR_RE.test(raw[pos])) pos++
    const tagName = raw.slice(nameStart, pos).toLowerCase()

    // Tag name must be followed by whitespace, `/`, or `>`.
    if (
      pos < len &&
      raw[pos] !== '>' &&
      raw[pos] !== '/' &&
      raw[pos] !== ' ' &&
      raw[pos] !== '\t' &&
      raw[pos] !== '\n' &&
      raw[pos] !== '\r'
    ) {
      i = lt + 1
      continue
    }

    // Find closing `>`, respecting quoted attribute values.
    let quote: string | null = null
    let gt = -1
    for (let k = pos; k < len; k++) {
      const ch = raw[k]
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        gt = k
        break
      }
    }
    if (gt < 0) break

    // Check for self-closing `/>` before `>`.
    let selfClose = false
    if (!isClose) {
      let back = gt - 1
      while (
        back >= pos &&
        (raw[back] === ' ' || raw[back] === '\t' || raw[back] === '\n' || raw[back] === '\r')
      ) {
        back--
      }
      if (back >= pos && raw[back] === '/') selfClose = true
    }

    if (!leadingTag) {
      leadingTag = { name: tagName, isClose }
    }

    if (isClose) {
      // Pop up to the nearest matching open tag (handles HTML5 optional closes
      // like `<table><tr><td>1<td>2</table>` cleanly).
      let found = -1
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s] === tagName) {
          found = s
          break
        }
      }
      if (found >= 0) {
        stack.length = found
      } else if (!HTML_VOID_TAGS.has(tagName)) {
        unmatchedCloses.push(tagName)
      }
    } else if (!selfClose && !HTML_VOID_TAGS.has(tagName)) {
      // Skip raw-text element bodies (`<script>`, `<style>`) so closing tags
      // inside JS/CSS strings cannot spoof container balance.
      if (tagName === 'script' || tagName === 'style') {
        const closeRe = new RegExp(`</${tagName}\\s*>`, 'i')
        const closeMatch = closeRe.exec(raw.slice(gt + 1))
        if (closeMatch) {
          i = gt + 1 + closeMatch.index + closeMatch[0].length
          continue
        }
        break
      }
      stack.push(tagName)
    }

    i = gt + 1
  }

  return { leadingTag, unclosed: stack, unmatchedCloses }
}

function applyBlockTags(stack: string[], analysis: HtmlBlockTagAnalysis): void {
  for (const closeTag of analysis.unmatchedCloses) {
    for (let s = stack.length - 1; s >= 0; s--) {
      if (stack[s] === closeTag) {
        stack.length = s
        break
      }
    }
  }
  for (const openTag of analysis.unclosed) {
    stack.push(openTag)
  }
}

export interface MatchedBlockHtml {
  from: number
  to: number
  data: { raw: string; multiBlock: boolean }
}

/**
 * Matches a top-level `HTMLBlock` node against ADR 0013 §2.1:
 * - Complete single-node HTML blocks whose leading tag is in
 *   `EDITOR_BLOCK_HTML_TAGS` (e.g. `<details>...</details>`, `<img width>`,
 *   `<div align>...</div>`, `<table>...</table>`, `<hr>`).
 * - Split multi-block HTML containers where blank lines separate inner
 *   Markdown blocks (e.g. `<details>\n<summary>T</summary>\n\n**md**\n\n</details>`),
 *   paired across top-level `Document` siblings within bounded sibling/byte
 *   limits so unclosed tags never scan a 10MB document.
 * - Disallowed leading tags (`<script>`, `<style>`, `<iframe>`, `<video>`,
 *   `<audio>`, `<svg>`, `<!DOCTYPE>`, etc.) and unclosed / stray tags return
 *   `null` so they remain raw source.
 */
export function matchBlockHtmlNode(state: EditorState, node: SyntaxNode): MatchedBlockHtml | null {
  const raw = state.doc.sliceString(node.from, node.to)
  const analysis = analyzeHtmlBlockTags(raw)
  if (!analysis.leadingTag) return null

  const rootTag = analysis.leadingTag.name
  if (!EDITOR_BLOCK_HTML_TAGS.has(rootTag)) return null

  // Case 1: Standalone closing tag (`</details>`, `</div>`): look backward for
  // an unclosed matching opener when an incremental edit just inserted/changed
  // the closing tag.
  if (analysis.leadingTag.isClose) {
    if (analysis.unmatchedCloses.length === 0) return null
    const closerTag = analysis.unmatchedCloses[analysis.unmatchedCloses.length - 1]
    if (!EDITOR_BLOCK_HTML_TAGS.has(closerTag)) return null
    // Walk backward to find the earliest matching opener within bounded limits,
    // tracking nesting depth for `closerTag`.
    let depth = 0
    for (const c of analysis.unmatchedCloses) {
      if (c === closerTag) depth++
    }
    let cur = node.prevSibling
    let steps = 0
    while (cur && steps < MAX_CONTAINER_PAIR_SIBLINGS) {
      if (node.to - cur.from > MAX_CONTAINER_PAIR_BYTES) break
      steps++
      if (cur.name === 'HTMLBlock') {
        const curRaw = state.doc.sliceString(cur.from, cur.to)
        const curAnalysis = analyzeHtmlBlockTags(curRaw)
        for (const c of curAnalysis.unmatchedCloses) {
          if (c === closerTag) depth++
        }
        for (const o of curAnalysis.unclosed) {
          if (o === closerTag) depth--
        }
        if (
          depth <= 0 &&
          curAnalysis.leadingTag &&
          !curAnalysis.leadingTag.isClose &&
          curAnalysis.leadingTag.name === closerTag
        ) {
          // Verify forward from `cur` to ensure complete stack balance.
          return matchBlockHtmlNode(state, cur)
        }
      }
      cur = cur.prevSibling
    }
    return null
  }

  // Case 2: Complete single-node HTML block (void tag like `<img>`/`<hr>` or
  // root opening tag is closed within this `HTMLBlock`).
  if (!analysis.unclosed.includes(rootTag)) {
    return { from: node.from, to: node.to, data: { raw, multiBlock: false } }
  }

  // Case 3: Unclosed allowed container block (e.g. `<details>\n<summary>T</summary>`
  // followed by blank line + Markdown + `</details>`). Scan forward across
  // top-level siblings within bounded limits to find the matching closer.
  const stack = [...analysis.unclosed]
  let cur = node.nextSibling
  let steps = 0
  while (cur && steps < MAX_CONTAINER_PAIR_SIBLINGS) {
    if (cur.to - node.from > MAX_CONTAINER_PAIR_BYTES) break
    steps++
    if (cur.name === 'HTMLBlock') {
      const curRaw = state.doc.sliceString(cur.from, cur.to)
      const curAnalysis = analyzeHtmlBlockTags(curRaw)
      applyBlockTags(stack, curAnalysis)
      if (!stack.includes(rootTag)) {
        const fullRaw = state.doc.sliceString(node.from, cur.to)
        return { from: node.from, to: cur.to, data: { raw: fullRaw, multiBlock: true } }
      }
    }
    cur = cur.nextSibling
  }

  return null
}

export interface BlockHtmlRendererModule {
  renderBlockHtml: (
    raw: string,
    multiBlock: boolean,
    docPath: string | null,
    localImageUrl: (path: string) => string | null,
    emojiNames: EmojiNames | null,
  ) => string
  cachedBlockHtml: (
    raw: string,
    multiBlock: boolean,
    docPath: string | null,
    localImageUrl: (path: string) => string | null,
    emojiNames: EmojiNames | null,
  ) => string | undefined
}

let rendererMod: BlockHtmlRendererModule | null = null
let pendingLoad: Promise<BlockHtmlRendererModule | null> | null = null

/** Returns the lazily loaded block HTML renderer module, or null before load. */
export function loadedBlockHtmlRenderer(): BlockHtmlRendererModule | null {
  return rendererMod
}

/** Loads `blockHtmlRender.ts` (DOMPurify + renderHtml) once on demand; load
 * failure resolves to null so block HTML stays raw text without throwing. */
export function loadBlockHtmlRenderer(): Promise<BlockHtmlRendererModule | null> {
  pendingLoad ??= import('./blockHtmlRender')
    .then((m) => {
      rendererMod = {
        renderBlockHtml: m.renderBlockHtml,
        cachedBlockHtml: m.cachedBlockHtml,
      }
      return rendererMod
    })
    .catch(() => null)
  return pendingLoad
}
