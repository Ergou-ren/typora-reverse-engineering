// Toggle of an inline delimiter pair (`*`, `**`, `==`, `^`, `~`) around the selection:
// wraps the selected text, or removes the pair that already delimits it.
// Pure — text in, change set and selection out — so it is unit-testable
// without a CodeMirror view (ADR 0012 §2.2).
import { parser } from '@lezer/markdown'
import { ChangeSet, EditorSelection, type Text } from '@codemirror/state'
import { sharedMarkdownExtensions } from './parserConfig'

const markdown = parser.configure(sharedMarkdownExtensions)

export interface MarkSelectionRange {
  from: number
  to: number
  anchor: number
  head: number
}

export interface MarkToggle {
  changes: ChangeSet
  selection: EditorSelection
}

/** A pre-change position plus the side it must land on in the new document. */
interface Target {
  pos: number
  assoc: -1 | 1
  /** Shift applied after mapping — used to park the caret inside a pair. */
  bias: number
}

interface RangeEdit {
  changes: { from: number; to: number; insert?: string }[]
  start: Target
  end: Target
}

function charAt(doc: Text, pos: number): string {
  return pos < 0 || pos >= doc.length ? '' : doc.sliceString(pos, pos + 1)
}

// A run of three stars can contain both marks. Use the parsed pairs, so
// selecting across two separate bold spans never removes their outer stars.
function emphasisEdit(doc: Text, from: number, to: number, delim: string): RangeEdit | null {
  const line = doc.lineAt(from)
  const name = delim === '**' ? 'StrongEmphasis' : 'Emphasis'
  const len = delim.length
  if (from === line.from && line.text.startsWith('\u200b\t')) from++
  const text = doc.sliceString(from, to)
  const selected = text.trim()
  if (!selected) return null
  from += text.length - text.trimStart().length
  to = from + selected.length
  const edit = wrapRange(from, to, delim)
  const onlyStars = (a: number, b: number) =>
    /^\**$/.test(doc.sliceString(Math.min(a, b), Math.max(a, b)))
  // The command already excluded code using the document tree. A prose
  // continuation may look like indented code when parsed in isolation.
  const content = line.text.trimStart()
  const offset = line.to - content.length
  markdown.parse(content).iterate({
    from: from - offset,
    to: to - offset,
    enter(node) {
      if (node.name !== name) return
      const left = offset + node.from
      const right = offset + node.to
      const open = { from: left, to: left + len }
      const close = { from: right - len, to: right }
      if (charAt(doc, left) === '_') {
        if ((open.to === from && close.from === to) || (left === from && right === to)) {
          edit.changes = [open, close]
          return false
        }
        return
      }
      // Join touching spans by removing their inner delimiters. When
      // toggling just a prefix/suffix off, move the matching boundary back.
      if (right === from) edit.changes[0] = close
      else if (left === to) edit.changes[1] = open
      else if (onlyStars(open.to, from) && onlyStars(close.from, to)) {
        edit.changes = [open, close]
        return false
      } else if (open.to <= from && close.from >= to) {
        // Splitting a formatted phrase leaves whitespace outside both pairs.
        const before = doc.sliceString(open.to, from).trimEnd()
        const after = doc.sliceString(to, close.from).trimStart()
        const end = open.to + before.length
        const start = close.from - after.length
        edit.changes[0] = before ? { from: end, to: end, insert: delim } : open
        edit.changes[1] = after ? { from: start, to: start, insert: delim } : close
      }
    },
  })
  // In runs such as **甲**与**乙**, another star can bind to an
  // inner delimiter. Only use underscores if they enclose the full span.
  if (edit.changes.every((c) => c.insert) && /[^*]\*+[^*]/.test(selected)) {
    const start = from - offset
    const wraps = (mark: string) => {
      const candidate =
        content.slice(0, start) + mark + selected + mark + content.slice(to - offset)
      const pair = markdown.parse(candidate).resolve(start, 1).parent
      return (
        pair?.name === name && pair.from === start && pair.to === start + selected.length + 2 * len
      )
    }
    const alternate = '_'.repeat(len)
    if (!wraps(delim) && wraps(alternate)) return wrapRange(from, to, alternate)
  }
  return edit
}

function editRange(doc: Text, r: MarkSelectionRange, delim: string): RangeEdit | null {
  const len = delim.length
  const ch = delim[0]
  const { from, to } = r

  if (from === to) {
    return {
      changes: [{ from, to, insert: delim + delim }],
      start: { pos: from, assoc: 1, bias: -len },
      end: { pos: from, assoc: 1, bias: -len },
    }
  }

  if (ch === '*') {
    if (doc.lineAt(from).to < to) return null
    return emphasisEdit(doc, from, to, delim)
  }
  const text = doc.sliceString(from, to)
  // A run longer than `delim` belongs to another construct (`~~` next to `~`,
  // `===` next to `==`): never touch it, the command just does nothing.
  if (
    doc.sliceString(from - len, from) === delim &&
    doc.sliceString(to, to + len) === delim &&
    charAt(doc, from - len - 1) !== ch &&
    charAt(doc, to + len) !== ch
  ) {
    return {
      changes: [
        { from: from - len, to: from },
        { from: to, to: to + len },
      ],
      start: { pos: from, assoc: -1, bias: 0 },
      end: { pos: to, assoc: -1, bias: 0 },
    }
  }

  const inner = text.startsWith(delim) && text.endsWith(delim) ? text.slice(len, -len) : null
  if (inner !== null) {
    if (
      inner === '' ||
      inner.startsWith(ch) ||
      inner.endsWith(ch) ||
      charAt(doc, from - 1) === ch ||
      charAt(doc, to) === ch
    ) {
      return null
    }
    return {
      changes: [
        { from, to: from + len },
        { from: to - len, to },
      ],
      start: { pos: from + len, assoc: -1, bias: 0 },
      end: { pos: to - len, assoc: -1, bias: 0 },
    }
  }

  // Outer pair present but part of a longer run — leave the text alone.
  if (doc.sliceString(from - len, from) === delim && doc.sliceString(to, to + len) === delim) {
    return null
  }

  return wrapRange(from, to, delim)
}

function wrapRange(from: number, to: number, delim: string): RangeEdit {
  return {
    changes: [
      { from, to: from, insert: delim },
      { from: to, to, insert: delim },
    ],
    start: { pos: from, assoc: 1, bias: 0 },
    end: { pos: to, assoc: -1, bias: 0 },
  }
}

/**
 * Returns null when nothing can be toggled safely: a delimiter run that
 * belongs to another construct, or edits that would overlap.
 */
export function toggleInlineMark(
  doc: Text,
  ranges: readonly MarkSelectionRange[],
  delim: string,
): MarkToggle | null {
  const edits: RangeEdit[] = []
  for (const r of ranges) {
    const edit = editRange(doc, r, delim)
    if (!edit) return null
    edits.push(edit)
  }

  const changes = edits.flatMap((e) => e.changes).sort((a, b) => a.from - b.from || a.to - b.to)
  for (let i = 1; i < changes.length; i++) {
    if (changes[i].from < changes[i - 1].to) return null
  }

  const set = ChangeSet.of(changes, doc.length)
  const selection = EditorSelection.create(
    edits.map((e, i) => {
      const start = set.mapPos(e.start.pos, e.start.assoc) + e.start.bias
      const end = set.mapPos(e.end.pos, e.end.assoc) + e.end.bias
      return ranges[i].anchor > ranges[i].head
        ? EditorSelection.range(end, start)
        : EditorSelection.range(start, end)
    }),
  )
  return { changes: set, selection }
}
