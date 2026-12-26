// Context-aware Tab / Shift-Tab indentation for `editor.tabSize === 'tab'`
// (ADR 0012 §2.5, Issue #191). Space modes (`'2' | '4' | '8'`) continue to
// delegate directly to CodeMirror's built-in `indentMore` / `indentLess`.
import {
  EditorSelection,
  Facet,
  type ChangeSpec,
  type EditorState,
  type Line,
} from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import type { Settings } from '../../settings/store'
import { legacyParagraphTabs } from './parserConfig'

export type TabIndentMode = Settings['editor.tabSize']
export type TabIndentInput = TabIndentMode | number

export function normalizeTabIndent(input: TabIndentInput): TabIndentMode {
  if (input === 'tab') return 'tab'
  if (input === '4' || input === 4) return '4'
  if (input === '8' || input === 8) return '8'
  return '2'
}

export const tabIndentSettingFacet = Facet.define<TabIndentMode, TabIndentMode>({
  combine: (values) => (values.length > 0 ? values[values.length - 1] : '2'),
})

// Per view: the two editable panes in split mode share a document but not a mode.
export const inlineProseTabs = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
})

/** Same eligibility for insertion at a caret and rendering an existing tab run. */
export function betweenProseText(state: EditorState, from: number, to = from): boolean {
  if (from === 0 || to === state.doc.length) return false
  if (/[\s\u200b]/.test(state.sliceDoc(from - 1, from) + state.sliceDoc(to, to + 1))) return false
  const node = syntaxTree(state).resolveInner(from)
  return node.name === 'Paragraph' && node.parent?.name === 'Document'
}

const BLOCKQUOTE_PREFIX_RE = /^(?:[ ]{0,3}> ?)+/
const LIST_MARKER_RE = /^[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/
const LIST_INDENT = '  '

type LineIndentContext =
  | { kind: 'code' }
  | { kind: 'list'; insertAt: number }
  | { kind: 'blockquote'; insertAt: number }
  | { kind: 'prose'; insertAt: number }

function classifyLineContext(state: EditorState, line: Line): LineIndentContext {
  const tree = syntaxTree(state)
  let probeOffset = 0
  while (
    probeOffset < line.text.length &&
    (line.text.charCodeAt(probeOffset) === 32 || line.text.charCodeAt(probeOffset) === 9)
  ) {
    probeOffset++
  }
  const node: SyntaxNode | null = tree.resolveInner(line.from + probeOffset, 1)

  let inFencedCode = false
  let inListItem = false
  let inBlockquote = false
  for (let cur: SyntaxNode | null = node; cur; cur = cur.parent) {
    if (cur.name === 'FencedCode') {
      inFencedCode = true
      break
    }
    if (cur.name === 'ListItem') {
      if (!inBlockquote) inListItem = true
    } else if (cur.name === 'Blockquote') {
      inBlockquote = true
    }
  }

  if (inFencedCode) return { kind: 'code' }

  const bqMatch = BLOCKQUOTE_PREFIX_RE.exec(line.text)
  const afterBqText = bqMatch ? line.text.slice(bqMatch[0].length) : line.text

  if (inListItem) {
    if (inBlockquote && bqMatch) {
      return { kind: 'list', insertAt: line.from + bqMatch[0].length }
    }
    return { kind: 'list', insertAt: line.from }
  }

  if (inBlockquote && bqMatch) {
    if (LIST_MARKER_RE.test(afterBqText)) {
      return { kind: 'list', insertAt: line.from + bqMatch[0].length }
    }
    return { kind: 'blockquote', insertAt: line.from + bqMatch[0].length }
  }

  if (LIST_MARKER_RE.test(line.text)) {
    return { kind: 'list', insertAt: line.from }
  }

  const imported =
    node.name === 'Paragraph' &&
    node.parent?.name === 'Document' &&
    node.from === line.from &&
    legacyParagraphTabs(line.text) > 0
  return { kind: 'prose', insertAt: line.from + (imported ? 1 : 0) }
}

function selectedLineNumbers(state: EditorState): number[] {
  const seen = new Set<number>()
  const out: number[] = []
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from)
    let endPos = range.to
    // Exclude a trailing line when a non-empty selection ends right at col 0.
    if (!range.empty && endPos > startLine.to) {
      const endLine = state.doc.lineAt(endPos)
      if (endLine.from === endPos) endPos -= 1
    }
    const endLine = state.doc.lineAt(endPos)
    for (let n = startLine.number; n <= endLine.number; n++) {
      if (!seen.has(n)) {
        seen.add(n)
        out.push(n)
      }
    }
  }
  out.sort((a, b) => a - b)
  return out
}

/**
 * Context-aware `Tab` / `Mod-]` handler when `editor.tabSize === 'tab'`:
 * - Tab alone between ordinary prose characters inserts at the caret.
 * - Other prose & blockquote paragraphs: inserts a single real `\t` (after `> ` for blockquotes).
 * - Lists / task lists: inserts standard 2 spaces to preserve CommonMark nesting.
 * - Fenced code blocks: inserts a single real `\t` (4-col monospace display).
 */
export function indentMoreRealTab(view: EditorView, tab = false): boolean {
  const { state } = view
  if (
    tab &&
    state.facet(inlineProseTabs) &&
    state.selection.ranges.length === 1 &&
    state.selection.main.empty &&
    betweenProseText(state, state.selection.main.head)
  ) {
    view.dispatch({
      ...state.replaceSelection('\t'),
      userEvent: 'input.indent',
      scrollIntoView: true,
    })
    return true
  }
  const lineNums = selectedLineNumbers(state)
  const changes: ChangeSpec[] = []
  for (const n of lineNums) {
    const line = state.doc.line(n)
    const ctx = classifyLineContext(state, line)
    changes.push({
      from: ctx.kind === 'code' ? line.from : ctx.insertAt,
      insert: ctx.kind === 'list' ? LIST_INDENT : '\t',
    })
  }
  if (changes.length === 0) return true
  const changeSet = state.changes(changes)
  const selection = EditorSelection.create(
    state.selection.ranges.map((r) =>
      EditorSelection.range(changeSet.mapPos(r.anchor, 1), changeSet.mapPos(r.head, 1)),
    ),
    state.selection.mainIndex,
  )
  view.dispatch({
    changes: changeSet,
    selection,
    userEvent: 'input.indent',
    scrollIntoView: true,
  })

  // WebKit can keep the native caret on the line DIV after replacing its
  // empty <br>. CM considers that equivalent to the tab's text end, but the
  // two paint differently until the first character arrives (#232).
  if (selection.ranges.length === 1 && selection.main.empty) {
    const native = view.dom.ownerDocument.getSelection()
    if (
      native?.isCollapsed &&
      native.anchorNode?.nodeType === Node.ELEMENT_NODE &&
      view.contentDOM.contains(native.anchorNode)
    ) {
      const { node, offset } = view.domAtPos(selection.main.head, -1)
      if (node.parentElement?.classList.contains('wb-para-tab')) native.collapse(node, offset)
    }
  }
  return true
}

/**
 * Context-aware `Shift-Tab` / `Mod-[` handler when `editor.tabSize === 'tab'`:
 * removes one leading `\t` (or standard 2 spaces in lists; graceful space
 * dedent on legacy space-indented lines) and always consumes the event so
 * focus never leaks out of the editor.
 */
export function indentLessRealTab(view: EditorView): boolean {
  const { state } = view
  const lineNums = selectedLineNumbers(state)
  const changes: ChangeSpec[] = []
  for (const n of lineNums) {
    const line = state.doc.line(n)
    const ctx = classifyLineContext(state, line)
    const absStart = ctx.kind === 'code' ? line.from : ctx.insertAt
    const rest = line.text.slice(absStart - line.from)

    if (ctx.kind === 'list') {
      if (rest.startsWith('  ')) {
        changes.push({ from: absStart, to: absStart + 2 })
      } else if (rest.startsWith(' ') || rest.startsWith('\t')) {
        changes.push({ from: absStart, to: absStart + 1 })
      }
    } else if (rest.startsWith('\t')) {
      changes.push({ from: absStart, to: absStart + 1 })
    } else if (rest.startsWith(' ')) {
      let count = 0
      while (count < 4 && count < rest.length && rest.charCodeAt(count) === 32) count++
      if (count > 0) changes.push({ from: absStart, to: absStart + count })
    }
  }
  if (changes.length > 0) {
    view.dispatch({
      changes,
      userEvent: 'delete.dedent',
      scrollIntoView: true,
    })
  }
  return true
}
