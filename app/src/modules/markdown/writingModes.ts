// Paragraph focus mode and typewriter scrolling mode (Issue #64).
//
// Performance contract (ADR 0001 §6):
// - Paragraph focus walks only `view.visibleRanges` and resolves the active
//   block via O(log N) `syntaxTree(state).resolveInner(...)` (with a strictly
//   bounded 50-line local fallback when the background parser has not reached
//   the end of a 10MB document yet). Zero `doc.toString()`, zero full-doc walk.
// - IME guard: while `view.composing` is true, focus decorations only map
//   through changes and typewriter mode never scrolls — preventing CJK
//   candidate-window jitter.
// - Split-view contract: typewriter centering runs only on the currently
//   focused/active pane (`isActiveView`) and skips mirrored `splitSyncOrigin`
//   transactions so it never fights `scrollSync`.
import { RangeSetBuilder, type EditorState, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import { splitSyncOrigin } from './splitSync'

export interface FocusedRange {
  from: number
  to: number
}

export interface TypewriterScrollInput {
  scrollTop: number
  viewportHeight: number
  caretTop: number
  caretBottom: number
  containerTop: number
  deadzonePx?: number
}

export interface WritingModesOptions {
  focusParagraph: boolean
  typewriterMode: boolean
  /** In split mode, return true only for the active/focused EditorView so
   * typewriter centering never fights `scrollSync` on the inactive pane. */
  isActiveView?: (view: EditorView) => boolean
  /** Resolves the vertically scrolling container for `view`. */
  getScrollContainer?: (view: EditorView) => HTMLElement | null
}

const FOCUS_BLOCK_NODES = new Set([
  'Paragraph',
  'ATXHeading1',
  'ATXHeading2',
  'ATXHeading3',
  'ATXHeading4',
  'ATXHeading5',
  'ATXHeading6',
  'SetextHeading1',
  'SetextHeading2',
  'FencedCode',
  'CodeBlock',
  'IndentedCode',
  'Table',
  'BlockMath',
  'HTMLBlock',
  'FrontMatter',
  'HorizontalRule',
  'LinkReference',
  'FootnoteDefinition',
  'CommentBlock',
  'ProcessingInstructionBlock',
])

const MAX_UNPARSED_SCAN_LINES = 50
const DEFAULT_TYPEWRITER_DEADZONE_PX = 6

function alignToLineBounds(state: EditorState, from: number, to: number): FocusedRange {
  const doc = state.doc
  const clampedFrom = Math.max(0, Math.min(from, doc.length))
  const clampedTo = Math.max(clampedFrom, Math.min(to, doc.length))
  const startLine = doc.lineAt(clampedFrom)
  const effectiveEnd =
    clampedTo > clampedFrom && doc.sliceString(clampedTo - 1, clampedTo) === '\n'
      ? clampedTo - 1
      : clampedTo
  const endLine = doc.lineAt(Math.max(clampedFrom, effectiveEnd))
  return { from: startLine.from, to: endLine.to }
}

function findBlockNodeAt(state: EditorState, pos: number): SyntaxNode | null {
  const tree = syntaxTree(state)
  for (const side of [-1, 1] as const) {
    let cur: SyntaxNode | null = tree.resolveInner(pos, side)
    while (cur && cur.name !== 'Document') {
      if (FOCUS_BLOCK_NODES.has(cur.name)) return cur
      if (cur.name === 'ListItem') {
        // When caret sits on a list marker (`- ` / `1. `), focus the paragraph
        // starting on that same line if one exists; otherwise focus the item.
        const line = state.doc.lineAt(pos)
        for (let c = cur.firstChild; c; c = c.nextSibling) {
          if (FOCUS_BLOCK_NODES.has(c.name) && c.from >= line.from && c.from <= line.to) {
            return c
          }
        }
        return cur
      }
      cur = cur.parent
    }
  }
  return null
}

/**
 * Computes the line-aligned block range focused by a single cursor position
 * in O(log N) via `syntaxTree(state).resolveInner`. Falls back to a strictly
 * bounded 50-line non-blank run if the background parser has not yet parsed
 * that part of a large document.
 */
export function computeFocusedBlockRangeAt(state: EditorState, pos: number): FocusedRange {
  const doc = state.doc
  const clamped = Math.max(0, Math.min(pos, doc.length))
  const line = doc.lineAt(clamped)
  if (line.text.trim() === '') {
    return { from: line.from, to: line.to }
  }

  const node = findBlockNodeAt(state, clamped)
  if (node) {
    return alignToLineBounds(state, node.from, node.to)
  }

  // Bounded local paragraph scan for unparsed regions of large documents.
  let startNo = line.number
  let steps = 0
  while (startNo > 1 && steps < MAX_UNPARSED_SCAN_LINES) {
    const prev = doc.line(startNo - 1)
    if (prev.text.trim() === '') break
    startNo--
    steps++
  }
  let endNo = line.number
  steps = 0
  while (endNo < doc.lines && steps < MAX_UNPARSED_SCAN_LINES) {
    const next = doc.line(endNo + 1)
    if (next.text.trim() === '') break
    endNo++
    steps++
  }
  return { from: doc.line(startNo).from, to: doc.line(endNo).to }
}

/**
 * Computes sorted, merged line-aligned focus ranges covering all active
 * selection ranges in `state`.
 */
export function computeFocusedRanges(state: EditorState): FocusedRange[] {
  const raw: FocusedRange[] = []
  for (const r of state.selection.ranges) {
    const startBlock = computeFocusedBlockRangeAt(state, r.from)
    if (r.empty) {
      raw.push(startBlock)
    } else {
      const endPos = r.to > r.from ? r.to - 1 : r.to
      const endBlock = computeFocusedBlockRangeAt(state, endPos)
      raw.push({
        from: Math.min(startBlock.from, endBlock.from),
        to: Math.max(startBlock.to, endBlock.to),
      })
    }
  }
  if (raw.length <= 1) return raw
  raw.sort((a, b) => a.from - b.from || a.to - b.to)
  const merged: FocusedRange[] = [raw[0]]
  for (let i = 1; i < raw.length; i++) {
    const prev = merged[merged.length - 1]
    const cur = raw[i]
    if (cur.from <= prev.to + 1) {
      prev.to = Math.max(prev.to, cur.to)
    } else {
      merged.push(cur)
    }
  }
  return merged
}

/**
 * Returns sorted, deduplicated line start offsets within `visibleRanges` that
 * lie completely outside every focused range (to receive `.wb-dimmed`).
 */
export function computeDimmedLineStarts(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  focused: readonly FocusedRange[],
): number[] {
  const doc = state.doc
  const out: number[] = []
  let lastLineFrom = -1

  for (const vr of visibleRanges) {
    const from = Math.max(0, Math.min(vr.from, doc.length))
    const to = Math.max(from, Math.min(vr.to, doc.length))
    let line = doc.lineAt(from)
    while (true) {
      if (line.from > lastLineFrom) {
        lastLineFrom = line.from
        let isFocused = false
        for (const f of focused) {
          if (line.from <= f.to && line.to >= f.from) {
            isFocused = true
            break
          }
        }
        if (!isFocused) out.push(line.from)
      }
      if (line.to >= to || line.number >= doc.lines) break
      line = doc.line(line.number + 1)
    }
  }
  return out
}

/**
 * Computes the target `scrollTop` that centers the caret vertically inside the
 * scroll container, or `null` when already within `deadzonePx` of center.
 */
export function computeTypewriterScrollTop(input: TypewriterScrollInput): number | null {
  const {
    scrollTop,
    viewportHeight,
    caretTop,
    caretBottom,
    containerTop,
    deadzonePx = DEFAULT_TYPEWRITER_DEADZONE_PX,
  } = input
  if (viewportHeight <= 0) return null
  const caretCenterY = (caretTop + caretBottom) / 2 - containerTop
  const delta = caretCenterY - viewportHeight / 2
  if (Math.abs(delta) <= deadzonePx) return null
  return Math.max(0, Math.round(scrollTop + delta))
}

const dimmedLineDeco = Decoration.line({ class: 'wb-dimmed' })

function buildFocusDecorationsFromRanges(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  focused: readonly FocusedRange[],
): DecorationSet {
  if (visibleRanges.length === 0) return Decoration.none
  const dimmed = computeDimmedLineStarts(state, visibleRanges, focused)
  if (dimmed.length === 0) return Decoration.none
  const builder = new RangeSetBuilder<Decoration>()
  for (const pos of dimmed) {
    builder.add(pos, pos, dimmedLineDeco)
  }
  return builder.finish()
}

function isSameLineSingleCharEdit(update: ViewUpdate): boolean {
  if (!update.docChanged || update.viewportChanged) return false
  if (update.state.selection.ranges.length !== 1) return false
  const r = update.state.selection.main
  if (!r.empty) return false
  const prevR = update.startState.selection.main
  if (!prevR.empty) return false
  let hasNewline = false
  let touchedOtherLine = false
  const prevLine = update.startState.doc.lineAt(prevR.head)
  update.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (fromA < prevLine.from || toA > prevLine.to) touchedOtherLine = true
    if (inserted.lines > 1) hasNewline = true
  })
  if (hasNewline || touchedOtherLine) return false
  // If the line became empty or transitioned from empty to non-empty, rebuild so
  // blank-line focus transitions to the new paragraph block cleanly.
  const prevEmpty = prevLine.text.trim() === ''
  const nextLine = update.state.doc.lineAt(r.head)
  const nextEmpty = nextLine.text.trim() === ''
  return !prevEmpty && !nextEmpty
}

function isPosInVisibleRanges(
  visibleRanges: readonly { from: number; to: number }[],
  pos: number,
): boolean {
  for (const r of visibleRanges) {
    if (pos >= r.from && pos <= r.to) return true
  }
  return false
}

function sameFocusedRanges(a: readonly FocusedRange[], b: readonly FocusedRange[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].from !== b[i].from || a[i].to !== b[i].to) return false
  }
  return true
}

function paragraphFocusExtension(): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      private focused: FocusedRange[]

      constructor(view: EditorView) {
        this.focused = computeFocusedRanges(view.state)
        this.decorations = buildFocusDecorationsFromRanges(
          view.state,
          view.visibleRanges,
          this.focused,
        )
      }

      update(update: ViewUpdate): void {
        if (update.view.composing) {
          this.decorations = this.decorations.map(update.changes)
          return
        }
        const treeChanged = syntaxTree(update.startState) !== syntaxTree(update.state)
        if (!update.docChanged && !update.selectionSet && !update.viewportChanged && !treeChanged) {
          return
        }
        const nextFocused = computeFocusedRanges(update.state)
        // Fast path: when visible viewport is unchanged and single-line editing
        // keeps the exact same focused block bounds (after mapping changes),
        // map existing line decorations in O(1) without rebuilding the RangeSet.
        if (!update.viewportChanged && isSameLineSingleCharEdit(update)) {
          const mappedPrev = this.focused.map((r) => ({
            from: update.changes.mapPos(r.from, -1),
            to: update.changes.mapPos(r.to, 1),
          }))
          if (sameFocusedRanges(mappedPrev, nextFocused)) {
            this.focused = nextFocused
            this.decorations = this.decorations.map(update.changes)
            return
          }
        }
        this.focused = nextFocused
        this.decorations = buildFocusDecorationsFromRanges(
          update.state,
          update.view.visibleRanges,
          nextFocused,
        )
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        compositionend(_event, view) {
          setTimeout(() => {
            if (!view.composing && view.dom.isConnected) view.dispatch({})
          }, 0)
        },
      },
    },
  )

  return [EditorView.editorAttributes.of({ class: 'wb-focus-paragraph' }), plugin]
}

function defaultScrollContainer(view: EditorView): HTMLElement | null {
  let cur: HTMLElement | null = view.dom.parentElement
  while (cur) {
    const style = getComputedStyle(cur)
    if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && cur.clientHeight > 0) {
      return cur
    }
    cur = cur.parentElement
  }
  return null
}

function isMirroredSplitSync(update: ViewUpdate): boolean {
  return (
    update.transactions.length > 0 &&
    update.transactions.every((tr) => tr.annotation(splitSyncOrigin) !== undefined)
  )
}

function typewriterModeExtension(opts: {
  isActiveView?: (view: EditorView) => boolean
  getScrollContainer?: (view: EditorView) => HTMLElement | null
}): Extension {
  const resolveScroll = opts.getScrollContainer ?? defaultScrollContainer

  return ViewPlugin.fromClass(
    class {
      private dead = false
      private rafId: number | null = null
      private lastCenteredLine = -1
      private lastLineHeight = -1
      private readonly view: EditorView

      constructor(view: EditorView) {
        this.view = view
        this.scheduleCenter()
      }

      scheduleCenter(): void {
        if (this.dead || this.rafId !== null) return
        if (this.view.composing) return
        if (opts.isActiveView && !opts.isActiveView(this.view)) return
        this.rafId = requestAnimationFrame(() => {
          this.rafId = null
          if (this.dead || this.view.composing || !this.view.dom.isConnected) return
          if (opts.isActiveView && !opts.isActiveView(this.view)) return
          const scrollEl = resolveScroll(this.view)
          if (!scrollEl || scrollEl.clientHeight <= 0) return
          const head = this.view.state.selection.main.head
          const lineNo = this.view.state.doc.lineAt(head).number
          const block = this.view.lineBlockAt(head)
          const coords = this.view.coordsAtPos(head)
          if (!coords) return
          this.lastCenteredLine = lineNo
          this.lastLineHeight = block.height
          const containerRect = scrollEl.getBoundingClientRect()
          const nextTop = computeTypewriterScrollTop({
            scrollTop: scrollEl.scrollTop,
            viewportHeight: scrollEl.clientHeight,
            caretTop: coords.top,
            caretBottom: coords.bottom,
            containerTop: containerRect.top,
          })
          if (nextTop !== null) {
            scrollEl.scrollTop = nextTop
          }
        })
      }

      update(update: ViewUpdate): void {
        if (update.view.composing) return
        if (!update.docChanged && !update.selectionSet) return
        if (isMirroredSplitSync(update)) return
        const head = update.state.selection.main.head
        const wantsScrollIntoView = update.transactions.some((tr) => tr.scrollIntoView)
        const headInViewport = isPosInVisibleRanges(update.view.visibleRanges, head)
        // Do not yank the viewport to an off-screen caret on non-scrolling
        // programmatic transactions (e.g. background edits while user scrolled
        // elsewhere). Interactive typing, cursor movement, clicks, and search
        // jumps either set `scrollIntoView` or target a visible position.
        if (!wantsScrollIntoView && !headInViewport) return
        const lineNo = update.state.doc.lineAt(head).number
        // Only query `lineBlockAt` when `head` is inside the measured viewport
        // (O(1) lookup in `viewportLines`), avoiding off-viewport HeightMap walks.
        const blockHeight = headInViewport ? update.view.lineBlockAt(head).height : -1
        // Fast path: when typing on an already-centered line whose wrapped
        // height has not changed, skip layout reads and scroll writes so
        // 10MB typing stays well inside the 16ms frame budget.
        if (
          headInViewport &&
          this.lastCenteredLine === lineNo &&
          Math.abs(this.lastLineHeight - blockHeight) < 1 &&
          isSameLineSingleCharEdit(update)
        ) {
          return
        }
        this.scheduleCenter()
      }

      destroy(): void {
        this.dead = true
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId)
          this.rafId = null
        }
      }
    },
    {
      eventHandlers: {
        compositionend(_event, view) {
          setTimeout(() => {
            if (!view.composing && view.dom.isConnected) {
              // Trigger a lightweight selection-preserving update after IME
              // settles so typewriter centers the committed line cleanly.
              view.dispatch({ selection: view.state.selection })
            }
          }, 0)
        },
      },
    },
  )
}

/**
 * Composes the CM6 extensions for paragraph focus and/or typewriter mode.
 * Returns an empty array when both are disabled (zero runtime overhead).
 */
export function writingModesExtension(opts: WritingModesOptions): Extension {
  const exts: Extension[] = []
  if (opts.focusParagraph) exts.push(paragraphFocusExtension())
  if (opts.typewriterMode) {
    exts.push(
      typewriterModeExtension({
        isActiveView: opts.isActiveView,
        getScrollContainer: opts.getScrollContainer,
      }),
    )
  }
  return exts
}
