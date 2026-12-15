// Paste URL auto-link (Issue #59): when pasting a single safe URL
// (`http://`, `https://`, `mailto:`) over selected text outside code/link
// contexts, wrap the selection as `[text](url)` in a single undoable
// transaction. Otherwise fall through to normal paste.
import {
  EditorSelection,
  type ChangeSet,
  type EditorState,
  type Extension,
} from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'

// Nodes where any overlap with the selection suppresses auto-linking:
// code/math/frontmatter/HTML blocks, and link/image/footnote constructs
// (nesting a link inside or around these produces broken Markdown).
const DISALLOWED_ANY_OVERLAP = new Set([
  'FencedCode',
  'CodeBlock',
  'BlockMath',
  'FrontMatter',
  'HTMLBlock',
  'CommentBlock',
  'Link',
  'Image',
  'Autolink',
  'URL',
  'LinkReference',
  'FootnoteRef',
  'FootnoteDefinitionMark',
])

// Inline atomic nodes where selecting strictly inside or partially across the
// node would inject `[` / `](url)` into the construct, whereas wrapping the
// whole span (e.g. ``[`code`](url)``) produces valid Markdown.
const DISALLOWED_INSIDE_OR_PARTIAL = new Set(['InlineCode', 'InlineMath', 'HTMLTag', 'Comment'])

function hasControlOrSpace(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return /\s/.test(s)
}

/**
 * Validates that `raw` is a single safe URL (`http://`, `https://`, or
 * `mailto:`) with no whitespace, newlines, control chars, or angle brackets.
 * Returns `raw` verbatim on success so user formatting is preserved, or `null`.
 */
export function parsePasteUrl(raw: string): string | null {
  if (!raw || hasControlOrSpace(raw) || /[<>]/.test(raw)) return null

  if (/^https?:\/\//i.test(raw)) {
    // Reject empty authority forms like `http:///foo` or `https://?q=1`.
    if (!/^https?:\/\/[^/\s?#]+/i.test(raw)) return null
    try {
      // Mirror links.ts: keep backslashes literal instead of WHATWG path separators.
      const parsed = new URL(raw.replace(/\\/g, '%5C'))
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        return raw
      }
    } catch {
      return null
    }
    return null
  }

  if (/^mailto:/i.test(raw)) {
    const rest = raw.slice(7)
    const qIdx = rest.indexOf('?')
    const addrPart = qIdx >= 0 ? rest.slice(0, qIdx) : rest
    if (!addrPart) return null
    const addrs = addrPart.split(',')
    if (addrs.some((a) => !/^[^\s@<>/?#]+@[^\s@<>/?#]+$/.test(a))) return null
    try {
      const parsed = new URL(raw)
      if (parsed.protocol === 'mailto:') return raw
    } catch {
      return null
    }
    return null
  }

  return null
}

function hasBalancedParens(s: string): boolean {
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth < 0) return false
    }
  }
  return depth === 0
}

/** Escapes unescaped `[` and `]` in link label text so CommonMark stays valid. */
export function escapeLinkText(text: string): string {
  let out = ''
  let backslashes = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      backslashes++
      out += ch
      continue
    }
    if ((ch === '[' || ch === ']') && backslashes % 2 === 0) {
      out += '\\' + ch
    } else {
      out += ch
    }
    backslashes = 0
  }
  return out
}

/** Formats `[text](url)`, wrapping destinations with unbalanced parens in `<…>`. */
export function formatMarkdownLink(text: string, url: string): string {
  const safeText = escapeLinkText(text)
  const dest = hasBalancedParens(url) ? url : `<${url}>`
  return `[${safeText}](${dest})`
}

/**
 * Checks whether selection `[from, to]` is eligible for paste-to-link
 * conversion. Uses O(log N) `syntaxTree.iterate` over the selection range only
 * (no whole-document walk).
 */
export function canAutoLinkRange(state: EditorState, from: number, to: number): boolean {
  if (from >= to) return false
  if (state.doc.lineAt(from).number !== state.doc.lineAt(to).number) return false

  const selected = state.sliceDoc(from, to)
  if (selected.trim().length === 0) return false
  // Pasting a URL over an already-selected URL replaces it instead of nesting.
  if (parsePasteUrl(selected.trim()) !== null) return false

  let blocked = false
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (blocked) return false
      // Ignore sibling nodes that merely touch an endpoint without interior overlap.
      if (node.to <= from || node.from >= to) return false
      const name = node.name
      if (DISALLOWED_ANY_OVERLAP.has(name)) {
        blocked = true
        return false
      }
      if (DISALLOWED_INSIDE_OR_PARTIAL.has(name) && (node.from < from || node.to > to)) {
        blocked = true
        return false
      }
      return undefined
    },
  })
  return !blocked
}

/**
 * Computes the single-transaction paste-to-link replacement for `state` and
 * `rawClipboardText`, or returns `null` when normal paste should proceed.
 */
export function pasteUrlTransaction(
  state: EditorState,
  rawClipboardText: string,
): { changes: ChangeSet; selection: EditorSelection } | null {
  if (state.readOnly) return null
  const url = parsePasteUrl(rawClipboardText)
  if (!url) return null
  const ranges = state.selection.ranges
  if (ranges.length === 0) return null
  for (const r of ranges) {
    if (!canAutoLinkRange(state, r.from, r.to)) return null
  }
  return state.changeByRange((range) => {
    const selected = state.sliceDoc(range.from, range.to)
    const link = formatMarkdownLink(selected, url)
    return {
      changes: { from: range.from, to: range.to, insert: link },
      range: EditorSelection.cursor(range.from + link.length),
    }
  })
}

/** CM6 paste handler that turns selected text into `[text](url)` on URL paste. */
export function pasteUrlExtension(): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      if (event.defaultPrevented) return false
      if (view.composing || view.state.readOnly) return false
      if (event.target instanceof Element) {
        const editable = event.target.closest('[contenteditable]')
        if (editable && editable !== view.contentDOM) return false
      }
      const text = event.clipboardData?.getData('text/plain')
      if (!text) return false
      const trSpec = pasteUrlTransaction(view.state, text)
      if (!trSpec) return false
      event.preventDefault()
      view.dispatch({
        ...trSpec,
        userEvent: 'input.paste',
        scrollIntoView: true,
      })
      return true
    },
  })
}
