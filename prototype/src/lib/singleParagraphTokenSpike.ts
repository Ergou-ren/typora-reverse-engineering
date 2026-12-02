import { Schema, type Node as ProseMirrorNode, type MarkType } from '@milkdown/kit/prose/model'
import { EditorState, Plugin, TextSelection } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, EditorView } from '@milkdown/kit/prose/view'
import { keymap } from '@milkdown/kit/prose/keymap'
import { baseKeymap } from '@milkdown/kit/prose/commands'
import { history, redo, undo } from '@milkdown/kit/prose/history'
import { InlineTokenModel } from './inlineTokenModel'

export const spikeSchema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: {
      content: 'inline*',
      group: 'block',
      toDOM: () => ['p', { class: 'token-spike-paragraph' }, 0],
    },
    text: { group: 'inline' },
    mdSyntax: {
      inline: true,
      group: 'inline',
      atom: true,
      selectable: false,
      attrs: {
        char: { default: '' },
        constructIds: { default: [] },
        roles: { default: [] },
      },
      toDOM: (node) => [
        'span',
        {
          class: 'md-syntax-node',
          'data-construct-ids': node.attrs.constructIds.join(' '),
          'data-roles': node.attrs.roles.join(' '),
        },
        node.attrs.char,
      ],
    },
  },
  marks: {
    strong: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['strong', 0],
    },
    emphasis: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['em', 0],
    },
    inlineCode: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['code', 0],
    },
    link: {
      attrs: { constructId: { default: null }, href: { default: '' } },
      toDOM: (mark) => ['a', { href: mark.attrs.href }, 0],
    },
  },
})

function constructTypeById(model: InlineTokenModel) {
  return new Map(model.constructs.map((construct) => [construct.id, construct.type]))
}

function marksForUnit(model: InlineTokenModel, unitConstructIds: string[]) {
  const types = constructTypeById(model)
  const marks = []
  for (const id of unitConstructIds) {
    const type = types.get(id)
    const markType: MarkType | undefined = type ? spikeSchema.marks[type] : undefined
    if (markType) marks.push(markType.create({ constructId: id }))
  }
  return marks
}

function inlineNodesFromMarkdown(markdown: string, idPrefix: string) {
  const model = new InlineTokenModel(markdown, idPrefix)
  const inlineNodes: ProseMirrorNode[] = []
  let pendingText = ''
  let pendingMarksKey = ''
  let pendingMarks: ReturnType<typeof marksForUnit> = []

  function flushText() {
    if (!pendingText) return
    inlineNodes.push(spikeSchema.text(pendingText, pendingMarks))
    pendingText = ''
    pendingMarksKey = ''
    pendingMarks = []
  }

  for (const unit of model.units) {
    if (unit.visibleWhenCollapsed) {
      const marks = marksForUnit(model, unit.constructIds)
      const key = marks.map((mark) => `${mark.type.name}:${mark.attrs.constructId}`).join('|')
      if (pendingText && key !== pendingMarksKey) flushText()
      pendingText += unit.char
      pendingMarksKey = key
      pendingMarks = marks
    } else {
      flushText()
      inlineNodes.push(spikeSchema.nodes.mdSyntax.create({
        char: unit.char,
        constructIds: unit.constructIds,
        roles: unit.roles,
      }))
    }
  }
  flushText()
  return inlineNodes
}

export function spikeDocumentFromMarkdown(markdown: string) {
  const paragraphs = markdown.split(/\n\s*\n/)
  return spikeSchema.nodes.doc.create(null, paragraphs.map((paragraph, index) =>
    spikeSchema.nodes.paragraph.create(null, inlineNodesFromMarkdown(paragraph, `p${index}-`)),
  ))
}

interface ConstructRange {
  start: number
  end: number
}

function collectConstructRanges(doc: ProseMirrorNode) {
  const ranges = new Map<string, ConstructRange>()

  function add(id: string, start: number, end: number) {
    const existing = ranges.get(id)
    if (existing) {
      existing.start = Math.min(existing.start, start)
      existing.end = Math.max(existing.end, end)
    } else {
      ranges.set(id, { start, end })
    }
  }

  doc.descendants((node, pos) => {
    if (node.type.name === 'mdSyntax') {
      for (const id of node.attrs.constructIds) add(id, pos, pos + node.nodeSize)
    }
    if (node.isText) {
      for (const mark of node.marks) {
        if (mark.attrs.constructId) add(mark.attrs.constructId, pos, pos + node.nodeSize)
      }
    }
    return true
  })

  return ranges
}

export function activeConstructIdsForSpike(state: EditorState) {
  const ranges = collectConstructRanges(state.doc)
  const pos = state.selection.from
  return [...ranges.entries()]
    .filter(([, range]) => pos >= range.start && pos <= range.end)
    .map(([id]) => id)
}


function collapseSignatures(signatures: string[]) {
  const collapsed: string[] = []
  for (const signature of signatures) {
    if (collapsed.at(-1) !== signature) collapsed.push(signature)
  }
  return collapsed.join('|')
}

function tokenizedStructureFingerprint(markdown: string) {
  const model = new InlineTokenModel(markdown)
  const types = constructTypeById(model)
  return collapseSignatures(model.units.map((unit) => {
    const constructTypes = unit.constructIds.map((id) => types.get(id) ?? id).sort().join('+')
    return unit.visibleWhenCollapsed
      ? `V:${constructTypes}`
      : `S:${constructTypes}:${unit.roles.join('+')}`
  }))
}

function documentStructureFingerprint(doc: ProseMirrorNode) {
  const constructTypes = new Map<string, string>()
  doc.descendants((node) => {
    if (!node.isText) return true
    for (const mark of node.marks) {
      if (mark.attrs.constructId) constructTypes.set(mark.attrs.constructId, mark.type.name)
    }
    return true
  })

  const signatures: string[] = []
  doc.descendants((node) => {
    if (node.type.name === 'mdSyntax') {
      const types = node.attrs.constructIds
        .map((id: string) => constructTypes.get(id) ?? id)
        .sort()
        .join('+')
      signatures.push(`S:${types}:${node.attrs.roles.join('+')}`)
    } else if (node.isText) {
      const types = node.marks.map((mark) => mark.type.name).sort().join('+')
      const text = node.text ?? ''
      for (let index = 0; index < text.length; index += 1) signatures.push(`V:${types}`)
    }
    return true
  })
  return collapseSignatures(signatures)
}

function sourceOffsetFromPosition(doc: ProseMirrorNode, position: number) {
  let sourceBase = 0
  let result: number | null = null

  doc.forEach((block, blockPos) => {
    if (result !== null) return
    const contentStart = blockPos + 1
    const contentEnd = blockPos + block.nodeSize - 1
    const blockLength = serializeSpikeBlock(block).length

    if (position >= contentStart && position <= contentEnd) {
      result = sourceBase + Math.max(0, position - contentStart)
      return
    }
    if (position > contentEnd) sourceBase += blockLength + 2
  })

  return result ?? Math.max(0, sourceBase)
}

function positionFromSourceOffset(doc: ProseMirrorNode, sourceOffset: number) {
  let remaining = Math.max(0, sourceOffset)
  let result: number | null = null

  doc.forEach((block, blockPos) => {
    if (result !== null) return
    const blockLength = serializeSpikeBlock(block).length
    if (remaining <= blockLength) {
      result = blockPos + 1 + remaining
      return
    }
    remaining -= blockLength + 2
  })

  return result ?? Math.max(1, doc.content.size - 1)
}

function createCanonicalTypingPlugin(getSource: () => string, setSource: (source: string) => void) {
  const replaceCanonicalRange = (view: EditorView, start: number, end: number, text: string) => {
    const source = getSource()
    const nextSource = `${source.slice(0, start)}${text}${source.slice(end)}`
    setSource(nextSource)

    const nextDoc = spikeDocumentFromMarkdown(nextSource)
    const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content)
    tr.setMeta('canonical-input', true)
    const caret = positionFromSourceOffset(tr.doc, start + text.length)
    tr.setSelection(TextSelection.create(tr.doc, Math.max(1, Math.min(caret, tr.doc.content.size - 1))))
    view.dispatch(tr)
  }

  return new Plugin({
    props: {
      handleTextInput(view, from, to, text) {
        const source = getSource()
        const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, from)))
        const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, to)))
        replaceCanonicalRange(view, start, end, text)
        return true
      },
      handleKeyDown(view, event) {
        if (event.metaKey || event.ctrlKey || event.altKey) return false
        if (event.key !== 'Backspace' && event.key !== 'Delete') return false

        const source = getSource()
        let start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
        let end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))

        if (start === end) {
          if (event.key === 'Backspace') {
            if (start === 0) return false
            start -= start >= 2 && source.slice(start - 2, start) === '\n\n' ? 2 : 1
          } else {
            if (end >= source.length) return false
            end += source.slice(end, end + 2) === '\n\n' ? 2 : 1
          }
        }

        replaceCanonicalRange(view, start, end, '')
        return true
      },
    },
  })
}

const retokenizeParagraphPlugin = new Plugin({
  appendTransaction(transactions, _oldState, newState) {
    if (!transactions.some((tr) => tr.docChanged)) return null
    if (transactions.some((tr) => tr.getMeta('retokenize-paragraph'))) return null

    const source = serializeSpikeDocument(newState.doc)
    const retokenized = spikeDocumentFromMarkdown(source)
    if (tokenizedStructureFingerprint(source) === documentStructureFingerprint(newState.doc)) return null

    const sourcePosition = Math.max(0, newState.selection.from - 1)
    const tr = newState.tr.replaceWith(0, newState.doc.content.size, retokenized.content)
    tr.setMeta('retokenize-paragraph', true)
    const maxCaret = Math.max(1, tr.doc.content.size - 1)
    const caret = Math.max(1, Math.min(sourcePosition + 1, maxCaret))
    tr.setSelection(TextSelection.create(tr.doc, caret))
    return tr
  },
})

const activeSyntaxPlugin = new Plugin({
  props: {
    decorations(state) {
      const active = new Set(activeConstructIdsForSpike(state))
      if (!active.size) return null
      const decorations: Decoration[] = []
      state.doc.descendants((node, pos) => {
        if (node.type.name === 'mdSyntax' && node.attrs.constructIds.some((id: string) => active.has(id))) {
          decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'md-syntax-active' }))
        }
        return true
      })
      return decorations.length ? DecorationSet.create(state.doc, decorations) : null
    },
  },
})

function serializeSpikeBlock(block: ProseMirrorNode) {
  let output = ''
  block.descendants((node) => {
    if (node.type.name === 'mdSyntax') output += node.attrs.char
    else if (node.isText) output += node.text
    return true
  })
  return output
}

export function serializeSpikeDocument(doc: ProseMirrorNode) {
  const parts: string[] = []
  doc.forEach((block) => {
    parts.push(serializeSpikeBlock(block))
  })
  return parts.join('\n\n')
}

export interface SpikeEditorSnapshot {
  position: number
  activeConstructIds: string[]
  serialized: string
}

export function createSpikeEditor(
  host: HTMLElement,
  markdown: string,
  onSnapshot: (snapshot: SpikeEditorSnapshot) => void,
) {
  let canonicalSource = markdown
  const state = EditorState.create({
    schema: spikeSchema,
    doc: spikeDocumentFromMarkdown(markdown),
    plugins: [
      history(),
      keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo }),
      keymap(baseKeymap),
      createCanonicalTypingPlugin(
        () => canonicalSource,
        (source) => { canonicalSource = source },
      ),
      retokenizeParagraphPlugin,
      activeSyntaxPlugin,
    ],
  })

  function snapshot(view: EditorView) {
    onSnapshot({
      position: view.state.selection.from,
      activeConstructIds: activeConstructIdsForSpike(view.state),
      serialized: serializeSpikeDocument(view.state.doc),
    })
  }

  const view = new EditorView(host, {
    state,
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr))
      if (tr.docChanged) canonicalSource = serializeSpikeDocument(view.state.doc)
      snapshot(view)
    },
  })
  snapshot(view)
  return view
}
