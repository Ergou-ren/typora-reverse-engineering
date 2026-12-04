import { Schema, type Node as ProseMirrorNode, type MarkType } from '@milkdown/kit/prose/model'
import { EditorState, Plugin, TextSelection } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, EditorView } from '@milkdown/kit/prose/view'
import { keymap } from '@milkdown/kit/prose/keymap'
import { baseKeymap } from '@milkdown/kit/prose/commands'
import { closeHistory, history, redo, undo } from '@milkdown/kit/prose/history'
import { InlineTokenModel, type InlineReferenceTarget, type InlineUnit } from './inlineTokenModel'

type ImageResolutionState = 'resolved' | 'missing' | 'unresolved' | 'external'

const emojiGlyphs: Record<string, string> = {
  smile: '😄',
  joy: '😂',
  wink: '😉',
  heart: '❤️',
  thumbsup: '👍',
  '+1': '👍',
  tada: '🎉',
  fire: '🔥',
  check: '✅',
  warning: '⚠️',
}

const imageResourceUrls = new Map<string, string>()
const imageResourceStates = new Map<string, ImageResolutionState>()
const imageResourceListeners = new Set<() => void>()

export interface ImageAssetPersister {
  saveImage: (file: File, path: string) => Promise<void>
}

let imageAssetPersister: ImageAssetPersister | null = null

export function setImageAssetPersister(persister: ImageAssetPersister | null) {
  imageAssetPersister = persister
}

function notifyImageResourceChange() {
  for (const listener of imageResourceListeners) listener()
}

export function subscribeImageResourceChanges(listener: () => void) {
  imageResourceListeners.add(listener)
  return () => imageResourceListeners.delete(listener)
}

export function registerImageResource(src: string, url: string) {
  imageResourceUrls.set(src, url)
  imageResourceStates.set(src, 'resolved')
  notifyImageResourceChange()
}

export function markImageResourceMissing(src: string) {
  imageResourceUrls.delete(src)
  imageResourceStates.set(src, 'missing')
  notifyImageResourceChange()
}

function imageResolutionState(src: string): ImageResolutionState {
  if (imageResourceUrls.has(src)) return 'resolved'
  if (imageResourceStates.get(src) === 'missing') return 'missing'
  if (/^(https?|data|blob):/i.test(src)) return 'external'
  return 'unresolved'
}

function resolveImageResource(src: string) {
  return imageResourceUrls.get(src) ?? src
}

function imageUrlStyle(src: string) {
  const state = imageResolutionState(src)
  if (state !== 'resolved' && state !== 'external') return ''
  return `--token-image-url: url("${resolveImageResource(src).replace(/["\\\r\n]/g, '')}")`
}

export function refreshImageResourceDom(root: ParentNode) {
  root.querySelectorAll<HTMLElement>('.token-spike-image[data-src]').forEach((element) => {
    const src = element.getAttribute('data-src') ?? ''
    const state = imageResolutionState(src)
    element.dataset.imageState = state
    element.classList.toggle('token-image-resolved', state === 'resolved')
    element.classList.toggle('token-image-external', state === 'external')
    element.classList.toggle('token-image-unresolved', state === 'unresolved')
    element.classList.toggle('token-image-missing', state === 'missing')
    const style = imageUrlStyle(src)
    if (style) element.setAttribute('style', style)
    else element.removeAttribute('style')
  })
}

function registerImageFile(file: File) {
  const originalName = file.name || 'image.png'
  const safeName = originalName.replace(/[\\/]/g, '-').replace(/\s+/g, '-')
  const extensionMatch = safeName.match(/\.[^.]+$/)
  const extension = extensionMatch?.[0] ?? '.png'
  const basename = safeName.slice(0, safeName.length - extension.length) || 'image'
  let src = `assets/${basename}${extension}`
  let suffix = 2
  while (imageResourceUrls.has(src)) {
    src = `assets/${basename}-${suffix}${extension}`
    suffix += 1
  }
  registerImageResource(src, URL.createObjectURL(file))
  void imageAssetPersister?.saveImage(file, src).catch(() => {})
  const alt = basename.replace(/[\[\]()*_`]/g, '') || 'image'
  return { src, alt }
}

export const spikeSchema = new Schema({
  nodes: {
    doc: { content: '(paragraph|list|codeBlock|mathBlock|yamlBlock|table)+' },
    list: {
      content: 'listItem+',
      group: 'block',
      toDOM: () => ['div', { class: 'token-spike-list' }, 0],
    },
    listItem: {
      content: 'paragraph (paragraph|list|codeBlock|mathBlock)*',
      group: 'block',
      toDOM: () => ['div', { class: 'token-spike-list-item-container' }, 0],
    },
    codeBlock: {
      content: 'paragraph+',
      group: 'block',
      toDOM: () => ['div', { class: 'token-spike-code-block' }, 0],
    },
    mathBlock: {
      content: 'paragraph+',
      group: 'block',
      toDOM: () => ['div', { class: 'token-spike-math-block' }, 0],
    },
    yamlBlock: {
      content: 'paragraph+',
      group: 'block',
      toDOM: () => ['div', { class: 'token-spike-yaml-block' }, 0],
    },
    table: {
      content: '(tableRow|paragraph)+',
      group: 'block',
      toDOM: () => ['div', { class: 'token-spike-table' }, 0],
    },
    tableRow: {
      content: 'tableCell+',
      group: 'block',
      attrs: { suffix: { default: '' } },
      toDOM: () => ['div', { class: 'token-spike-table-row' }, 0],
    },
    tableCell: {
      content: 'inline*',
      group: 'block',
      attrs: {
        prefix: { default: '' },
        trailing: { default: '' },
        suffix: { default: '' },
        cellIndex: { default: 0 },
        virtual: { default: false },
        overflow: { default: false },
      },
      toDOM: (node) => ['span', { class: `token-spike-table-cell${node.attrs.virtual ? ' token-spike-table-cell-virtual' : ''}${node.attrs.overflow ? ' token-spike-table-cell-overflow' : ''}`, 'data-cell-index': node.attrs.cellIndex }, 0],
    },
    paragraph: {
      content: 'inline*',
      group: 'block',
      attrs: {
        kind: { default: 'paragraph' },
        prefix: { default: '' },
        level: { default: 0 },
        suffix: { default: '' },
        marker: { default: '' },
        indent: { default: 0 },
        softBefore: { default: false },
        softAfter: { default: false },
      },
      toDOM: (node) => {
        if (node.attrs.kind === 'table-row') return ['div', { class: 'token-spike-table-row' }, 0]
        if (node.attrs.kind === 'table-separator') return ['div', { class: 'token-spike-table-separator' }, 0]
        if (node.attrs.kind === 'setext-underline') return ['div', { class: 'token-spike-setext-underline' }, 0]
        if (node.attrs.kind === 'code-fence') return ['div', { class: 'token-spike-code-fence', 'data-marker': node.attrs.marker }, 0]
        if (node.attrs.kind === 'code-line') return ['div', { class: 'token-spike-code-line' }, 0]
        if (node.attrs.kind === 'math-fence') return ['div', { class: 'token-spike-math-fence', 'data-marker': node.attrs.marker }, 0]
        if (node.attrs.kind === 'math-line') return ['div', { class: 'token-spike-math-line' }, 0]
        if (node.attrs.kind === 'yaml-fence') return ['div', { class: 'token-spike-yaml-fence', 'data-marker': node.attrs.marker }, 0]
        if (node.attrs.kind === 'yaml-line') return ['div', { class: 'token-spike-yaml-line' }, 0]
        if (node.attrs.kind === 'heading') {
          return [`h${Math.max(1, Math.min(6, node.attrs.level || 1))}`, { class: 'token-spike-heading' }, 0]
        }
        if (node.attrs.kind === 'quote') return ['blockquote', { class: 'token-spike-quote' }, 0]
        if (node.attrs.kind === 'link-definition') return ['div', { class: 'token-spike-link-definition' }, 0]
        if (node.attrs.kind === 'footnote-definition') return ['div', { class: 'token-spike-footnote-definition' }, 0]
        if (node.attrs.kind === 'list-item') return ['div', { class: 'token-spike-list-item' }, 0]
        if (node.attrs.kind === 'ordered-list-item') return ['div', { class: 'token-spike-ordered-list-item', 'data-marker': node.attrs.marker || '1.' }, 0]
        if (node.attrs.kind === 'task-list-item') {
          return ['div', { class: `token-spike-task-list-item ${node.attrs.prefix.match(/\[[xX]\]/) ? 'checked' : ''}` }, 0]
        }
        if (node.attrs.kind === 'thematic-break') return ['hr', { class: 'token-spike-thematic-break' }]
        return ['p', { class: `token-spike-paragraph${node.attrs.softBefore ? ' token-spike-soft-before' : ''}${node.attrs.softAfter ? ' token-spike-soft-after' : ''}` }, 0]
      },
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
        constructTypes: { default: [] },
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
    mathInline: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['span', { class: 'token-spike-math-inline' }, 0],
    },
    strikethrough: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['del', 0],
    },
    highlight: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['mark', 0],
    },
    underline: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['u', 0],
    },
    subscript: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['sub', 0],
    },
    superscript: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['sup', 0],
    },
    entity: {
      attrs: { constructId: { default: null }, entity: { default: '' } },
      toDOM: (mark) => ['span', { class: 'token-spike-entity', 'data-entity': mark.attrs.entity }, 0],
    },
    footnoteReference: {
      attrs: { constructId: { default: null } },
      toDOM: () => ['sup', { class: 'token-spike-footnote-reference' }, 0],
    },
    emoji: {
      attrs: { constructId: { default: null }, label: { default: '' }, emoji: { default: '' } },
      toDOM: (mark) => ['span', { class: 'token-spike-emoji', 'data-label': mark.attrs.label, 'data-emoji': mark.attrs.emoji }, 0],
    },
    tableCellSegment: {
      attrs: { cellIndex: { default: 0 } },
      toDOM: (mark) => ['span', { class: 'token-spike-table-cell-segment', 'data-cell-index': mark.attrs.cellIndex }, 0],
    },
    image: {
      attrs: { constructId: { default: null }, src: { default: '' }, title: { default: '' } },
      toDOM: (mark) => {
        const src = String(mark.attrs.src)
        const state = imageResolutionState(src)
        return ['span', { class: `token-spike-image token-image-${state}`, 'data-src': src, 'data-image-state': state, title: mark.attrs.title, style: imageUrlStyle(src) }, 0]
      },
    },
    link: {
      attrs: { constructId: { default: null }, href: { default: '' }, title: { default: '' } },
      toDOM: (mark) => ['a', { href: mark.attrs.href, title: mark.attrs.title }, 0],
    },
  },
})

function constructById(model: InlineTokenModel) {
  return new Map(model.constructs.map((construct) => [construct.id, construct]))
}

function marksForUnit(model: InlineTokenModel, unitConstructIds: string[]) {
  const constructs = constructById(model)
  const marks = []
  for (const id of unitConstructIds) {
    const construct = constructs.get(id)
    const markType: MarkType | undefined = construct ? spikeSchema.marks[construct.type] : undefined
    if (!markType) continue
    const attrs: Record<string, unknown> = { constructId: id }
    if (construct?.type === 'link') {
      attrs.href = construct.destination ?? ''
      attrs.title = construct.title ?? ''
    }
    if (construct?.type === 'image') {
      attrs.src = construct.destination ?? ''
      attrs.title = construct.title ?? ''
    }
    if (construct?.type === 'emoji') {
      attrs.label = construct.destination ?? ''
      attrs.emoji = emojiGlyphs[construct.destination ?? ''] ?? ''
    }
    if (construct?.type === 'entity') attrs.entity = construct.destination ?? ''
    marks.push(markType.create(attrs))
  }
  return marks
}

function inlineNodesFromModelUnits(model: InlineTokenModel, units: InlineUnit[]) {
  const constructs = constructById(model)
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

  for (const unit of units) {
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
        constructTypes: unit.constructIds.map((id) => constructs.get(id)?.type ?? id),
        roles: unit.roles,
      }))
    }
  }
  flushText()
  return inlineNodes
}

function inlineNodesFromMarkdown(markdown: string, idPrefix: string, referenceDestinations?: ReadonlyMap<string, InlineReferenceTarget>) {
  const model = new InlineTokenModel(markdown, idPrefix, referenceDestinations)
  return inlineNodesFromModelUnits(model, model.units)
}

export function inlineNodeGroupsFromSoftMarkdownLines(lines: string[], idPrefix: string, referenceDestinations?: ReadonlyMap<string, InlineReferenceTarget>) {
  const model = new InlineTokenModel(lines.join('\n'), idPrefix, referenceDestinations)
  const unitGroups: InlineUnit[][] = lines.map(() => [])
  let lineIndex = 0
  for (const unit of model.units) {
    if (unit.char === '\n' && lineIndex < unitGroups.length - 1) {
      lineIndex += 1
      continue
    }
    unitGroups[lineIndex]?.push(unit)
  }
  return unitGroups.map((units) => inlineNodesFromModelUnits(model, units))
}

function tableCellNodesFromRow(source: string, lineSuffix: string, idPrefix: string, referenceDestinations?: ReadonlyMap<string, InlineReferenceTarget>) {
  const pipeIndexes: number[] = []
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '|' && source[index - 1] !== '\\') pipeIndexes.push(index)
  }
  if (pipeIndexes.length < 2) {
    return [spikeSchema.nodes.tableCell.create(
      { prefix: '', trailing: '', suffix: lineSuffix, cellIndex: 0 },
      inlineNodesFromMarkdown(source, `${idPrefix}c0-`, referenceDestinations),
    )]
  }

  const firstPipe = pipeIndexes[0]
  const lastPipe = pipeIndexes[pipeIndexes.length - 1]
  const beforeFirstPipe = source.slice(0, firstPipe)
  const afterLastPipe = source.slice(lastPipe + 1)
  const cells: ProseMirrorNode[] = []

  for (let index = 0; index < pipeIndexes.length - 1; index += 1) {
    const raw = source.slice(pipeIndexes[index] + 1, pipeIndexes[index + 1])
    const whitespaceOnly = /^\s*$/.test(raw)
    const leading = whitespaceOnly ? raw.slice(0, 1) : raw.match(/^\s*/)?.[0] ?? ''
    const trailingWhitespace = whitespaceOnly ? raw.slice(1) : raw.match(/\s*$/)?.[0] ?? ''
    const content = raw.slice(leading.length, raw.length - trailingWhitespace.length)
    const isLast = index === pipeIndexes.length - 2
    cells.push(spikeSchema.nodes.tableCell.create(
      {
        prefix: `${index === 0 ? beforeFirstPipe : ''}|${leading}`,
        trailing: `${trailingWhitespace}${isLast ? `|${afterLastPipe}` : ''}`,
        suffix: isLast ? lineSuffix : '',
        cellIndex: index,
      },
      inlineNodesFromMarkdown(content, `${idPrefix}c${index}-`, referenceDestinations),
    ))
  }

  return cells
}

function tableRowNodeFromSource(source: string, lineSuffix: string, idPrefix: string, referenceDestinations?: ReadonlyMap<string, InlineReferenceTarget>) {
  return spikeSchema.nodes.tableRow.create({ suffix: lineSuffix }, tableCellNodesFromRow(source, lineSuffix, idPrefix, referenceDestinations))
}

function inlineNodesFromTableRow(source: string, idPrefix: string, referenceDestinations?: ReadonlyMap<string, InlineReferenceTarget>) {
  const nodes: ProseMirrorNode[] = []
  let segment = ''
  let cellIndex = 0
  let segmentIndex = 0

  function pipeNode(char: string) {
    return spikeSchema.nodes.mdSyntax.create({
      char,
      constructIds: [],
      roles: ['table-delimiter'],
    })
  }

  function flushSegment() {
    if (!segment) return
    const mark = spikeSchema.marks.tableCellSegment.create({ cellIndex })
    for (const node of inlineNodesFromMarkdown(segment, `${idPrefix}t${segmentIndex}-`, referenceDestinations)) {
      nodes.push(node.isText ? node.mark([...node.marks, mark]) : node)
    }
    cellIndex += 1
    segmentIndex += 1
    segment = ''
  }

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '|' && source[index - 1] !== '\\') {
      flushSegment()
      nodes.push(pipeNode(char))
    } else {
      segment += char
    }
  }
  flushSegment()
  return nodes
}

function parseSpikeBlockSource(source: string) {
  const heading = /^(#{1,6})[\t ]+([^\n]*)$/.exec(source)
  if (heading) {
    const prefix = source.slice(0, source.length - heading[2].length)
    return { kind: 'heading', prefix, level: heading[1].length, indent: 0, content: heading[2] }
  }

  const footnoteDefinition = /^( {0,3}\[\^[^\]]+\]:[\t ]*)(.*)$/.exec(source)
  if (footnoteDefinition) {
    return { kind: 'footnote-definition', prefix: footnoteDefinition[1], level: 0, indent: 0, content: footnoteDefinition[2] }
  }

  const linkDefinition = /^ {0,3}\[(?!\^)[^\]]+\]:[\t ]*\S/.exec(source)
  if (linkDefinition) {
    return { kind: 'link-definition', prefix: '', level: 0, indent: 0, content: source }
  }

  const quote = /^( *)((?:>[\t ]?)+)([^\n]*)$/.exec(source)
  if (quote) {
    const prefix = quote[1] + quote[2]
    return { kind: 'quote', prefix, level: 0, indent: quote[1].length, content: quote[3] }
  }

  if (/^\s*\|.*\|\s*$/.test(source)) {
    const body = source.trim()
    const isSeparator = body.split('|').slice(1, -1).every((cell) => /^\s*:?-+:?\s*$/.test(cell))
    return { kind: isSeparator ? 'table-separator' : 'table-row', prefix: '', level: 0, marker: '', indent: 0, content: source }
  }

  if (/^ {0,3}(?:(?:\*[\t ]*){3,}|(?:-[\t ]*){3,}|(?:_[\t ]*){3,})$/.test(source)) {
    return { kind: 'thematic-break', prefix: source, level: 0, marker: '', indent: 0, content: '' }
  }

  const taskItem = /^ {0,}[-+*][\t ]+\[[ xX]\][\t ]+([^\n]*)$/.exec(source)
  if (taskItem) {
    const prefix = source.slice(0, source.length - taskItem[1].length)
    return { kind: 'task-list-item', prefix, level: 0, marker: '', indent: prefix.match(/^ */)?.[0].length ?? 0, content: taskItem[1] }
  }

  const orderedItem = /^ {0,}\d{1,9}[.)][\t ]+([^\n]*)$/.exec(source)
  if (orderedItem) {
    const prefix = source.slice(0, source.length - orderedItem[1].length)
    return { kind: 'ordered-list-item', prefix, level: 0, marker: prefix.trim(), indent: prefix.match(/^ */)?.[0].length ?? 0, content: orderedItem[1] }
  }

  const listItem = /^ {0,}[-+*][\t ]+([^\n]*)$/.exec(source)
  if (listItem) {
    const prefix = source.slice(0, source.length - listItem[1].length)
    return { kind: 'list-item', prefix, level: 0, marker: '', indent: prefix.match(/^ */)?.[0].length ?? 0, content: listItem[1] }
  }

  return { kind: 'paragraph', prefix: '', level: 0, marker: '', indent: 0, content: source }
}

const transientStrikeTemplateOffsets: number[] = []

function registerTransientStrikeTemplate(_source: string, offset: number) {
  const existing = transientStrikeTemplateOffsets.indexOf(offset)
  if (existing >= 0) transientStrikeTemplateOffsets.splice(existing, 1)
  transientStrikeTemplateOffsets.unshift(offset)
  if (transientStrikeTemplateOffsets.length > 20) transientStrikeTemplateOffsets.length = 20
}

function clearTransientStrikeTemplates() {
  transientStrikeTemplateOffsets.length = 0
}

function pruneTransientStrikeTemplates(markdown: string) {
  const lines = canonicalLines(markdown)
  for (let index = transientStrikeTemplateOffsets.length - 1; index >= 0; index -= 1) {
    const line = lines.find((candidate) => candidate.start === transientStrikeTemplateOffsets[index])
    if (!line || !isTransientStrikeTemplateFence(line.text)) transientStrikeTemplateOffsets.splice(index, 1)
  }
}

function mapTransientStrikeTemplateOffsets(start: number, end: number, insertedLength: number) {
  const delta = insertedLength - (end - start)
  for (let index = transientStrikeTemplateOffsets.length - 1; index >= 0; index -= 1) {
    const offset = transientStrikeTemplateOffsets[index]
    if (end <= offset) transientStrikeTemplateOffsets[index] = offset + delta
    else if (start <= offset) transientStrikeTemplateOffsets.splice(index, 1)
  }
}

function isRegisteredTransientStrikeTemplateLine(line: string, lineStart: number) {
  return transientStrikeTemplateOffsets.includes(lineStart) && isTransientStrikeTemplateFence(line)
}

function isTransientStrikeTemplateFence(line: string) {
  return /^~{4}[\t ]*$/.test(line)
}

function listContinuationWhitespaceIndexes(blocks: Array<{ source: string; suffix: string; start: number }>) {
  const indexes = new Set<number>()
  let inListContext = false
  blocks.forEach((lineBlock, index) => {
    const whitespaceOnly = lineBlock.source.length > 0 && /^[ \t]+$/.test(lineBlock.source)
    const leadingSpaces = lineBlock.source.match(/^ */)?.[0].length ?? 0
    if (whitespaceOnly) {
      if (inListContext && leadingSpaces >= 2) indexes.add(index)
      return
    }
    if (!lineBlock.source.trim()) return
    if (isSpikeListKind(parseSpikeBlockSource(lineBlock.source).kind)) {
      inListContext = true
      return
    }
    if (inListContext && leadingSpaces >= 2) return
    inListContext = false
  })
  return indexes
}

function splitSpikeLineBlocks(markdown: string, transientTemplateLineStart = -1) {
  if (!markdown) return [{ source: '', suffix: '', start: 0 }]

  const blocks: Array<{ source: string; suffix: string; start: number }> = []
  const rawContainerLines: boolean[] = []
  let position = 0
  let lineIndex = 0
  let inFence: ReturnType<typeof fenceMarkerInfo> = null
  let inMath = false
  let inYaml = false

  while (position < markdown.length) {
    const lineEnd = markdown.indexOf('\n', position)
    const source = lineEnd === -1 ? markdown.slice(position) : markdown.slice(position, lineEnd)
    const newlineEnd = lineEnd === -1 ? markdown.length : lineEnd
    let suffixEnd = newlineEnd
    while (markdown[suffixEnd] === '\n') suffixEnd += 1
    const newlineCount = suffixEnd - newlineEnd

    let nextInFence: ReturnType<typeof fenceMarkerInfo> = inFence
    let nextInMath: boolean = inMath
    let nextInYaml: boolean = inYaml
    if (lineIndex === 0 && source === '---') {
      nextInYaml = true
    } else if (inYaml) {
      if (source === '---' || source === '...') nextInYaml = false
    } else if (!inFence && /^\s*\$\$\s*$/.test(source)) {
      nextInMath = !inMath
    } else if (!inMath) {
      const fence = position === transientTemplateLineStart && isTransientStrikeTemplateFence(source) ? null : containerFenceMarkerInfo(source)
      if (inFence && closesFenceMarker(fence, inFence)) nextInFence = null
      else if (!inFence && fence) nextInFence = fence
    }

    const rawContainerLine = Boolean(inFence || inMath || inYaml)
    const preserveBlankLines = (nextInFence || nextInMath || nextInYaml) && lineEnd !== -1 && suffixEnd < markdown.length
    if (preserveBlankLines) {
      blocks.push({ source, suffix: newlineCount ? '\n' : '', start: position })
      rawContainerLines.push(rawContainerLine)
      for (let index = 1; index < newlineCount; index += 1) {
        blocks.push({ source: '', suffix: '\n', start: newlineEnd + index })
        rawContainerLines.push(true)
      }
    } else {
      blocks.push({
        source,
        suffix: lineEnd === -1 ? '' : markdown.slice(lineEnd, suffixEnd),
        start: position,
      })
      rawContainerLines.push(rawContainerLine)
    }

    position = suffixEnd
    inFence = nextInFence
    inMath = nextInMath
    inYaml = nextInYaml
    lineIndex += 1
  }

  if (markdown.endsWith('\n')) {
    blocks.push({ source: '', suffix: '', start: markdown.length })
    rawContainerLines.push(false)
  }

  const htmlLines = htmlBlockLineIndexesFromSources(blocks.map((lineBlock) => lineBlock.source))
  const listContinuationWhitespace = listContinuationWhitespaceIndexes(blocks)
  const foldedBlocks: Array<{ source: string; suffix: string; start: number }> = []
  blocks.forEach((lineBlock, index) => {
    const whitespaceOnlyBlank = lineBlock.source.length > 0 && /^[ \t]+$/.test(lineBlock.source)
    if (whitespaceOnlyBlank && foldedBlocks.length && !rawContainerLines[index] && !htmlLines.has(index) && !listContinuationWhitespace.has(index)) {
      foldedBlocks[foldedBlocks.length - 1].suffix += lineBlock.source + lineBlock.suffix
      return
    }
    foldedBlocks.push({ ...lineBlock })
  })
  return foldedBlocks.length ? foldedBlocks : [{ source: '', suffix: '', start: 0 }]
}

function suffixContainsBlankLine(suffix: string) {
  return /\n[ \t]*\n/.test(suffix)
}

function continuationIndent(node: ProseMirrorNode) {
  if (node.attrs.kind === 'quote') return node.attrs.indent ?? 0
  if (node.attrs.kind === 'code-fence') return node.attrs.prefix.match(/^ +/)?.[0].length ?? 0
  if (node.attrs.kind !== 'paragraph' && node.attrs.kind !== 'code-line') return 0
  return (node.attrs.indent ?? 0) || node.textContent.match(/^ +/)?.[0].length || 0
}

function isIndentedCodeLeaf(node: ProseMirrorNode) {
  return node.attrs.kind === 'code-line' && (node.attrs.prefix === '    ' || node.attrs.prefix === '\t')
}

function hasUnclosedCodeFence(nodes: ProseMirrorNode[]) {
  let open = false
  for (const node of nodes) {
    if (node.attrs.kind === 'code-fence') open = !open
  }
  return open
}

function hasUnclosedMathFence(nodes: ProseMirrorNode[]) {
  let open = false
  for (const node of nodes) {
    if (node.attrs.kind === 'math-fence') open = !open
  }
  return open
}

function hasUnclosedYamlFence(nodes: ProseMirrorNode[]) {
  let open = false
  for (const node of nodes) {
    if (node.attrs.kind === 'yaml-fence') open = !open
  }
  return open
}

function listContinuationNode(node: ProseMirrorNode, index: number, referenceDestinations?: ReadonlyMap<string, InlineReferenceTarget>) {
  if (node.attrs.kind !== 'paragraph') return node
  return continuationNodeFromParagraph(node, index, referenceDestinations)
}

function continuationNodeFromParagraph(node: ProseMirrorNode, index: number, referenceDestinations?: ReadonlyMap<string, InlineReferenceTarget>) {
  const raw = serializeSpikeBlock(node)
  const spaces = raw.match(/^ +/)?.[0] ?? ''
  if ((node.attrs.indent ?? 0) > 0) {
    return spikeSchema.nodes.paragraph.create(
      { ...node.attrs, prefix: ' '.repeat(node.attrs.indent) },
      node.content,
    )
  }
  return spikeSchema.nodes.paragraph.create(
    { ...node.attrs, prefix: spaces },
    inlineNodesFromMarkdown(raw.slice(spaces.length), `continuation-${index}-`, referenceDestinations),
  )
}

interface ListStructureEntry {
  node: ProseMirrorNode
  marker: boolean
  indent: number
}

function buildListItemsAtLevel(entries: ListStructureEntry[], start: number, indent: number, referenceDestinations?: ReadonlyMap<string, InlineReferenceTarget>): [ProseMirrorNode[], number] {
  const itemNodes: ProseMirrorNode[] = []
  let index = start

  while (index < entries.length) {
    const entry = entries[index]
    if (!entry.marker || entry.indent !== indent) break
    const children: ProseMirrorNode[] = [entry.node]
    const parentIndent = entry.indent
    index += 1

    while (index < entries.length) {
      const child = entries[index]
      if (!child.marker && child.indent > parentIndent) {
        if (child.node.attrs.kind === 'code-fence') {
          const codeNodes: ProseMirrorNode[] = []
          while (index < entries.length) {
            const codeEntry = entries[index]
            const codeKind = codeEntry.node.attrs.kind
            if (codeEntry.marker || (codeKind !== 'code-fence' && codeKind !== 'code-line') || codeEntry.indent <= parentIndent) break
            codeNodes.push(codeEntry.node)
            index += 1
          }
          if (codeNodes.length) {
            children.push(spikeSchema.nodes.codeBlock.create(null, codeNodes))
            continue
          }
        }
        children.push(listContinuationNode(child.node, index, referenceDestinations))
        index += 1
        continue
      }
      if (child.marker && child.indent > parentIndent) {
        const [nestedItems, nextIndex] = buildListItemsAtLevel(entries, index, child.indent, referenceDestinations)
        if (!nestedItems.length) break
        children.push(spikeSchema.nodes.list.create(null, nestedItems))
        index = nextIndex
        continue
      }
      break
    }

    itemNodes.push(spikeSchema.nodes.listItem.create(null, children))
  }

  return [itemNodes, index]
}

function buildListForest(nodes: ProseMirrorNode[], referenceDestinations?: ReadonlyMap<string, InlineReferenceTarget>) {
  let openFenceIndent: number | null = null
  const entries = nodes.map((node) => {
    let indent = continuationIndent(node)
    if (isSpikeListKind(node.attrs.kind)) {
      indent = node.attrs.indent ?? 0
    } else if (node.attrs.kind === 'code-fence') {
      if (openFenceIndent === null) {
        openFenceIndent = indent
      } else {
        indent = openFenceIndent
        openFenceIndent = null
      }
    } else if (node.attrs.kind === 'code-line' && openFenceIndent !== null) {
      indent = openFenceIndent
    }
    return {
      node,
      marker: isSpikeListKind(node.attrs.kind),
      indent,
    }
  }) as ListStructureEntry[]
  const itemNodes: ProseMirrorNode[] = []
  let index = 0
  while (index < entries.length) {
    const [nodesAtLevel, nextIndex] = buildListItemsAtLevel(entries, index, entries[index].indent, referenceDestinations)
    if (!nodesAtLevel.length || nextIndex === index) {
      itemNodes.push(spikeSchema.nodes.listItem.create(null, [entries[index].node]))
      index += 1
    } else {
      itemNodes.push(...nodesAtLevel)
      index = nextIndex
    }
  }
  return itemNodes
}

function parseReferenceDefinitionTarget(source: string) {
  let rest = source.trim()
  if (!rest) return null
  let destination = ''
  if (rest.startsWith('<')) {
    const close = rest.indexOf('>')
    if (close <= 1) return null
    destination = rest.slice(1, close)
    if (/\s/.test(destination) || /[\n<>]/.test(destination)) return null
    rest = rest.slice(close + 1).trim()
  } else {
    const match = /^\S+/.exec(rest)
    if (!match) return null
    destination = match[0]
    rest = rest.slice(destination.length).trim()
  }
  if (!rest) return { destination, title: undefined as string | undefined }
  const opener = rest[0]
  let closer = ''
  if (opener === '"' || opener === "'") closer = opener
  else if (opener === '(') closer = ')'
  else return null
  let end = -1
  for (let index = 1; index < rest.length; index += 1) {
    if (rest[index] === '\\') {
      index += 1
      continue
    }
    if (rest[index] === closer) {
      end = index
      break
    }
  }
  if (end < 0 || rest.slice(end + 1).trim()) return null
  const title = rest.slice(1, end).replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1')
  return { destination, title }
}

function referenceDestinationsFromMarkdown(markdown: string) {
  const destinations = new Map<string, { destination: string, title?: string }>()
  let openFence: ReturnType<typeof fenceMarkerInfo> = null
  let inYaml = false
  let inMath = false
  const sourceLines = markdown.split('\n')
  const htmlLines = htmlBlockLineIndexesFromSources(sourceLines)
  for (const [lineIndex, line] of sourceLines.entries()) {
    if (htmlLines.has(lineIndex)) continue
    if (inYaml) {
      if (lineIndex > 0 && (line === '---' || line === '...')) inYaml = false
      continue
    }
    if (inMath) {
      if (/^\s*\$\$\s*$/.test(line)) inMath = false
      continue
    }
    const fence = fenceMarkerInfo(line)
    if (openFence) {
      if (closesFenceMarker(fence, openFence)) openFence = null
      continue
    }
    if (lineIndex === 0 && line === '---') {
      inYaml = true
      continue
    }
    if (fence) {
      openFence = fence
      continue
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      inMath = true
      continue
    }
    const match = /^ {0,3}\[(?!\^)([^\]]+)\]:[\t ]*(\S.*)$/.exec(line)
    if (!match) continue
    const target = parseReferenceDefinitionTarget(match[2])
    if (!target) continue
    const label = match[1].trim().replace(/\s+/g, ' ').toLowerCase()
    if (!destinations.has(label)) destinations.set(label, target)
  }
  return destinations
}

function isPipeTableLineSource(source: string) {
  return /^\s*\|.*\|\s*$/.test(source)
}

function isTableSeparatorLineSource(source: string) {
  if (!isPipeTableLineSource(source)) return false
  const body = source.trim()
  return body.split('|').slice(1, -1).every((cell) => /^\s*:?-+:?\s*$/.test(cell))
}

function tableLineIndexesFromSources(sources: string[]) {
  const tableLines = new Set<number>()
  for (let index = 0; index + 1 < sources.length; index += 1) {
    if (!isPipeTableLineSource(sources[index]) || isTableSeparatorLineSource(sources[index]) || !isTableSeparatorLineSource(sources[index + 1])) continue
    tableLines.add(index)
    tableLines.add(index + 1)
    let bodyIndex = index + 2
    while (bodyIndex < sources.length && isPipeTableLineSource(sources[bodyIndex]) && !isTableSeparatorLineSource(sources[bodyIndex])) {
      tableLines.add(bodyIndex)
      bodyIndex += 1
    }
  }
  return tableLines
}

function rectangularizedTableRow(row: ProseMirrorNode, columnCount: number) {
  if (row.type.name !== 'tableRow' || !columnCount) return row
  const children: ProseMirrorNode[] = []
  row.forEach((cell) => children.push(cell))
  const nextChildren = children.slice(0, columnCount).map((cell) => cell)
  for (let index = 0; index < children.length; index += 1) {
    const cell = children[index]
    if (index < columnCount) {
      nextChildren[index] = cell.attrs.overflow
        ? spikeSchema.nodes.tableCell.create({ ...cell.attrs, overflow: false }, cell.content)
        : cell
    } else if (!cell.attrs.overflow) {
      nextChildren.push(spikeSchema.nodes.tableCell.create({ ...cell.attrs, overflow: true }, cell.content))
    } else {
      nextChildren.push(cell)
    }
  }
  for (let index = children.length; index < columnCount; index += 1) {
    nextChildren.push(spikeSchema.nodes.tableCell.create({ prefix: '', trailing: '', suffix: '', cellIndex: index, virtual: true }, []))
  }
  return spikeSchema.nodes.tableRow.create(row.attrs, nextChildren)
}

function htmlBlockContent(line: string) {
  const quote = /^ *((?:>[\t ]?)+)(.*)$/.exec(line)
  return quote ? quote[2] : line
}

function htmlBlockLineIndexesFromSources(sources: string[]) {
  const indexes = new Set<number>()
  let openFence: ReturnType<typeof containerFenceMarkerInfo> = null
  let inYaml = false
  let inMath = false
  let closingTag: string | null = null
  let closingTagQuoteDepth = 0
  sources.forEach((line, lineIndex) => {
    if (openFence?.quoteDepth && quoteDepthOfLine(line) < openFence.quoteDepth) openFence = null
    const fence = containerFenceMarkerInfo(line)
    const content = htmlBlockContent(line)
    if (closingTag) {
      if (quoteDepthOfLine(line) < closingTagQuoteDepth) {
        closingTag = null
      } else {
        indexes.add(lineIndex)
        if (new RegExp(`</${closingTag}\\s*>`, 'i').test(content)) {
          closingTag = null
          closingTagQuoteDepth = 0
        }
        return
      }
    }
    if (inYaml) {
      if (lineIndex > 0 && (line === '---' || line === '...')) inYaml = false
      return
    }
    if (inMath) {
      if (/^\s*\$\$\s*$/.test(line)) inMath = false
      return
    }
    if (openFence) {
      if (closesFenceMarker(fence, openFence)) openFence = null
      return
    }
    if (lineIndex === 0 && line === '---') {
      inYaml = true
      return
    }
    if (fence) {
      openFence = fence
      return
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      inMath = true
      return
    }

    const start = /^ {0,3}<(pre|script|style|textarea)(?:\s|>|$)/i.exec(content)
    if (!start) return
    indexes.add(lineIndex)
    const tag = start[1].toLowerCase()
    if (!new RegExp(`</${tag}\\s*>`, 'i').test(content)) {
      closingTag = tag
      closingTagQuoteDepth = quoteDepthOfLine(line)
    }
  })
  return indexes
}

function isSoftParagraphLine(lineBlock: { source: string } | null) {
  if (!lineBlock || !lineBlock.source.trim()) return false
  return parseSpikeBlockSource(lineBlock.source).kind === 'paragraph'
}

export function spikeDocumentFromMarkdown(markdown: string, options: { transientStrikeTemplateLineIndex?: number } = {}) {
  const referenceDestinations = referenceDestinationsFromMarkdown(markdown)
  pruneTransientStrikeTemplates(markdown)
  const sourceLines = canonicalLines(markdown)
  const registeredTemplateLineIndex = sourceLines.findIndex((line) => isRegisteredTransientStrikeTemplateLine(line.text, line.start))
  const transientTemplateLineIndex = options.transientStrikeTemplateLineIndex ?? registeredTemplateLineIndex
  const transientTemplateLineStart = transientTemplateLineIndex >= 0 ? sourceLines[transientTemplateLineIndex]?.start ?? -1 : -1
  const blocks = splitSpikeLineBlocks(markdown, transientTemplateLineStart)
  const tableLineIndexes = tableLineIndexesFromSources(blocks.map((lineBlock) => lineBlock.source))
  const htmlBlockLines = htmlBlockLineIndexesFromSources(blocks.map((lineBlock) => lineBlock.source))
  const indentedCodeIndexes = new Set<number>()
  blocks.forEach((lineBlock, index) => {
    if (!/^(?: {4}|\t)/.test(lineBlock.source) || !lineBlock.source.trim()) return
    const previous = index > 0 ? blocks[index - 1] : null
    const startsCodeBlock = index === 0 || (previous ? suffixContainsBlankLine(previous.suffix) : false) || indentedCodeIndexes.has(index - 1)
    if (startsCodeBlock) indentedCodeIndexes.add(index)
  })
  const rawContainerLines = new Set<number>()
  let scanFence: ReturnType<typeof fenceMarkerInfo> = null
  let scanMath = false
  let scanYaml = false
  blocks.forEach((lineBlock, lineIndex) => {
    if (htmlBlockLines.has(lineIndex)) return
    if (scanFence?.quoteDepth && quoteDepthOfLine(lineBlock.source) < scanFence.quoteDepth) scanFence = null
    const fence = lineBlock.start === transientTemplateLineStart && isTransientStrikeTemplateFence(lineBlock.source) ? null : containerFenceMarkerInfo(lineBlock.source)
    if (scanFence) {
      rawContainerLines.add(lineIndex)
      if (closesFenceMarker(fence, scanFence)) scanFence = null
      return
    }
    if (scanMath) {
      rawContainerLines.add(lineIndex)
      if (/^\s*\$\$\s*$/.test(lineBlock.source)) scanMath = false
      return
    }
    if (scanYaml) {
      rawContainerLines.add(lineIndex)
      if (lineIndex > 0 && (lineBlock.source === '---' || lineBlock.source === '...')) scanYaml = false
      return
    }
    if (lineIndex === 0 && lineBlock.source === '---') {
      scanYaml = true
      rawContainerLines.add(lineIndex)
      return
    }
    if (indentedCodeIndexes.has(lineIndex)) {
      rawContainerLines.add(lineIndex)
      return
    }
    if (fence) {
      scanFence = fence
      rawContainerLines.add(lineIndex)
      return
    }
    if (/^\s*\$\$\s*$/.test(lineBlock.source)) {
      scanMath = true
      rawContainerLines.add(lineIndex)
    }
  })
  const softInlineNodes = new Map<number, ProseMirrorNode[]>()
  const softLineIndents = new Map<number, number>()
  const eligibleSoftLine = (index: number) => {
    const lineBlock = blocks[index]
    if (!lineBlock || !lineBlock.source.trim() || /^(?: {4}|\t)/.test(lineBlock.source)) return false
    if (rawContainerLines.has(index) || htmlBlockLines.has(index)) return false
    if (parseSpikeBlockSource(lineBlock.source).kind !== 'paragraph') return false
    const nextLine = blocks[index + 1]
    if (nextLine && lineBlock.suffix === '\n' && activeSetextUnderlineAt(blocks, index + 1)) return false
    return true
  }
  for (let index = 0; index < blocks.length; index += 1) {
    if (!eligibleSoftLine(index)) continue
    let end = index
    while (blocks[end].suffix === '\n' && eligibleSoftLine(end + 1)) end += 1
    if (end === index) continue
    const groups = inlineNodeGroupsFromSoftMarkdownLines(
      blocks.slice(index, end + 1).map((lineBlock) => lineBlock.source),
      `p${index}-`,
      referenceDestinations,
    )
    groups.forEach((nodes, groupIndex) => softInlineNodes.set(index + groupIndex, nodes))
    index = end
  }

  for (let index = 0; index < blocks.length; index += 1) {
    if (softInlineNodes.has(index)) continue
    if (rawContainerLines.has(index)) continue
    const firstBlock = parseSpikeBlockSource(blocks[index].source)
    const contents: string[] = []
    const indents: number[] = []
    if (firstBlock.kind === 'quote' && firstBlock.content.trim()) {
      contents.push(firstBlock.content)
      indents.push(0)
      let end = index
      while (blocks[end].suffix === '\n') {
        const next = blocks[end + 1]
        if (!next || rawContainerLines.has(end + 1)) break
        const nextBlock = parseSpikeBlockSource(next.source)
        if (nextBlock.kind !== 'quote' || nextBlock.prefix !== firstBlock.prefix || !nextBlock.content.trim()) break
        end += 1
        contents.push(nextBlock.content)
        indents.push(0)
      }
      if (end === index) continue
      const groups = inlineNodeGroupsFromSoftMarkdownLines(contents, `p${index}-`, referenceDestinations)
      groups.forEach((nodes, groupIndex) => softInlineNodes.set(index + groupIndex, nodes))
      index = end
      continue
    }

    if (isSpikeListKind(firstBlock.kind) && firstBlock.content.trim() && blocks[index].suffix === '\n') {
      const continuationIndentWidth = firstBlock.indent + 2
      const next = blocks[index + 1]
      if (!next || parseSpikeBlockSource(next.source).kind !== 'paragraph') continue
      const nextSpaces = next.source.match(/^ */)?.[0].length ?? 0
      if (nextSpaces < continuationIndentWidth || !next.source.trim()) continue
      contents.push(firstBlock.content)
      indents.push(0)
      let end = index
      while (blocks[end].suffix === '\n') {
        const continuation = blocks[end + 1]
        if (!continuation || rawContainerLines.has(end + 1) || parseSpikeBlockSource(continuation.source).kind !== 'paragraph') break
        const spaces = continuation.source.match(/^ */)?.[0].length ?? 0
        if (spaces < continuationIndentWidth || !continuation.source.trim()) break
        end += 1
        contents.push(continuation.source.slice(spaces))
        indents.push(spaces)
      }
      if (end === index) continue
      const groups = inlineNodeGroupsFromSoftMarkdownLines(contents, `p${index}-`, referenceDestinations)
      groups.forEach((nodes, groupIndex) => {
        softInlineNodes.set(index + groupIndex, nodes)
        softLineIndents.set(index + groupIndex, indents[groupIndex])
      })
      index = end
    }
  }
  let inFence: ReturnType<typeof fenceMarkerInfo> = null
  let inMath = false
  let inYaml = false
  const leafNodes = blocks.map((lineBlock, index) => {
    if (htmlBlockLines.has(index)) {
      const quotedHtml = parseSpikeBlockSource(lineBlock.source)
      const quoted = quotedHtml.kind === 'quote'
      return spikeSchema.nodes.paragraph.create(
        { kind: 'html-line', prefix: quoted ? quotedHtml.prefix : '', level: 0, suffix: lineBlock.suffix, marker: '', indent: 0 },
        (quoted ? quotedHtml.content : lineBlock.source) ? [spikeSchema.text(quoted ? quotedHtml.content : lineBlock.source)] : [],
      )
    }

    if (index === 0 && lineBlock.source === '---') {
      inYaml = true
      return spikeSchema.nodes.paragraph.create(
        { kind: 'yaml-fence', prefix: lineBlock.source, level: 0, suffix: lineBlock.suffix, marker: '---' },
        [],
      )
    }

    if (inYaml) {
      const closing = lineBlock.source === '---' || lineBlock.source === '...'
      if (closing) inYaml = false
      return spikeSchema.nodes.paragraph.create(
        { kind: closing ? 'yaml-fence' : 'yaml-line', prefix: closing ? lineBlock.source : '', level: 0, suffix: lineBlock.suffix, marker: closing ? lineBlock.source : '' },
        !closing && lineBlock.source ? [spikeSchema.text(lineBlock.source)] : [],
      )
    }

    if (indentedCodeIndexes.has(index) && !inFence && !inMath) {
      const structuralPrefix = lineBlock.source.startsWith('\t') ? '\t' : '    '
      return spikeSchema.nodes.paragraph.create(
        { kind: 'code-line', prefix: structuralPrefix, level: 0, suffix: lineBlock.suffix, marker: '', indent: structuralPrefix.length },
        lineBlock.source.slice(structuralPrefix.length) ? [spikeSchema.text(lineBlock.source.slice(structuralPrefix.length))] : [],
      )
    }

    if (!inFence && /^\s*\$\$\s*$/.test(lineBlock.source)) {
      inMath = !inMath
      return spikeSchema.nodes.paragraph.create(
        { kind: 'math-fence', prefix: lineBlock.source, level: 0, suffix: lineBlock.suffix, marker: '$$' },
        [],
      )
    }

    if (inMath) {
      return spikeSchema.nodes.paragraph.create(
        { kind: 'math-line', prefix: '', level: 0, suffix: lineBlock.suffix, marker: '' },
        lineBlock.source ? [spikeSchema.text(lineBlock.source)] : [],
      )
    }

    if (lineBlock.start === transientTemplateLineStart && isTransientStrikeTemplateFence(lineBlock.source)) {
      return spikeSchema.nodes.paragraph.create(
        { kind: 'paragraph', prefix: '', level: 0, suffix: lineBlock.suffix, marker: '', indent: 0 },
        inlineNodesFromMarkdown(lineBlock.source, `p${index}-`, referenceDestinations),
      )
    }

    const fence = fenceMarkerInfo(lineBlock.source)
    if (inFence) {
      if (closesFenceMarker(fence, inFence)) {
        inFence = null
        return spikeSchema.nodes.paragraph.create(
          { kind: 'code-fence', prefix: lineBlock.source, level: 0, suffix: lineBlock.suffix, marker: fence?.rawMarker ?? '' },
          [],
        )
      }
      return spikeSchema.nodes.paragraph.create(
        { kind: 'code-line', prefix: '', level: 0, suffix: lineBlock.suffix, marker: '' },
        lineBlock.source ? [spikeSchema.text(lineBlock.source)] : [],
      )
    }
    if (fence) {
      inFence = fence
      return spikeSchema.nodes.paragraph.create(
        { kind: 'code-fence', prefix: lineBlock.source, level: 0, suffix: lineBlock.suffix, marker: fence.rawMarker },
        [],
      )
    }

    const block = parseSpikeBlockSource(lineBlock.source)
    if (/^ {0,3}\*{4}[\t ]*$/.test(lineBlock.source)) {
      return spikeSchema.nodes.paragraph.create(
        { kind: 'paragraph', prefix: '', level: 0, suffix: lineBlock.suffix, marker: '', indent: 0 },
        inlineNodesFromMarkdown(lineBlock.source, `p${index}-`, referenceDestinations),
      )
    }
    if (rawContainerLines.has(index) && block.kind === 'quote') {
      return spikeSchema.nodes.paragraph.create(
        { kind: 'quote', prefix: block.prefix, level: block.level, suffix: lineBlock.suffix, marker: block.marker, indent: block.indent },
        block.content ? [spikeSchema.text(block.content)] : [],
      )
    }
    const previousLine = index > 0 ? blocks[index - 1] : null
    const nextLine = index + 1 < blocks.length ? blocks[index + 1] : null
    const isUnderline = activeSetextUnderlineAt(blocks, index)
    const previousIsPlain = previousLine
      && previousLine.suffix === '\n'
      && parseSpikeBlockSource(previousLine.source).kind === 'paragraph'
      && previousLine.source.trim().length > 0
    if (isUnderline && previousIsPlain) {
      return spikeSchema.nodes.paragraph.create(
        { kind: 'setext-underline', prefix: lineBlock.source, level: lineBlock.source.trimStart().startsWith('=') ? 1 : 2, suffix: lineBlock.suffix, marker: '', indent: 0 },
        [],
      )
    }

    const nextIsUnderline = nextLine
      && lineBlock.suffix === '\n'
      && activeSetextUnderlineAt(blocks, index + 1)
    if (block.kind === 'paragraph' && lineBlock.source.trim().length > 0 && nextIsUnderline) {
      return spikeSchema.nodes.paragraph.create(
        { kind: 'heading', prefix: '', level: nextLine.source.trimStart().startsWith('=') ? 1 : 2, suffix: lineBlock.suffix, marker: '', indent: 0 },
        inlineNodesFromMarkdown(lineBlock.source, `p${index}-`, referenceDestinations),
      )
    }

    if (block.kind === 'table-row' && tableLineIndexes.has(index)) {
      return tableRowNodeFromSource(block.content, lineBlock.suffix, `p${index}-`, referenceDestinations)
    }

    return spikeSchema.nodes.paragraph.create(
      {
        kind: (block.kind === 'table-row' || block.kind === 'table-separator') && !tableLineIndexes.has(index) ? 'paragraph' : block.kind,
        prefix: block.prefix,
        level: block.level,
        suffix: lineBlock.suffix,
        marker: block.marker,
        indent: softLineIndents.get(index) ?? block.indent,
        softBefore: block.kind === 'paragraph' && isSoftParagraphLine(previousLine) && previousLine?.suffix === '\n',
        softAfter: block.kind === 'paragraph' && lineBlock.suffix === '\n' && isSoftParagraphLine(nextLine),
      },
      block.kind === 'table-separator'
        ? inlineNodesFromTableRow(block.content, `p${index}-`, referenceDestinations)
        : block.kind === 'link-definition'
          ? block.content ? [spikeSchema.text(block.content)] : []
          : softInlineNodes.has(index)
          ? softInlineNodes.get(index)
          : inlineNodesFromMarkdown(block.content, `p${index}-`, referenceDestinations),
    )
  })

  const topLevelNodes: ProseMirrorNode[] = []
  let pendingListItems: ProseMirrorNode[] = []
  let pendingCodeLines: ProseMirrorNode[] = []
  let pendingMathLines: ProseMirrorNode[] = []
  let pendingYamlLines: ProseMirrorNode[] = []
  let pendingTableRows: ProseMirrorNode[] = []

  function flushList() {
    if (!pendingListItems.length) return
    topLevelNodes.push(spikeSchema.nodes.list.create(null, buildListForest(pendingListItems, referenceDestinations)))
    pendingListItems = []
  }

  function flushCode() {
    if (!pendingCodeLines.length) return
    topLevelNodes.push(spikeSchema.nodes.codeBlock.create(null, pendingCodeLines))
    pendingCodeLines = []
  }

  function flushMath() {
    if (!pendingMathLines.length) return
    topLevelNodes.push(spikeSchema.nodes.mathBlock.create(null, pendingMathLines))
    pendingMathLines = []
  }

  function flushYaml() {
    if (!pendingYamlLines.length) return
    topLevelNodes.push(spikeSchema.nodes.yamlBlock.create(null, pendingYamlLines))
    pendingYamlLines = []
  }

  function flushTable() {
    if (!pendingTableRows.length) return
    const firstRow = pendingTableRows.find((node) => node.type.name === 'tableRow')
    const columnCount = firstRow?.childCount ?? 0
    const rectangularRows = pendingTableRows.map((node) => rectangularizedTableRow(node, columnCount))
    topLevelNodes.push(spikeSchema.nodes.table.create(null, rectangularRows))
    pendingTableRows = []
  }

  for (const node of leafNodes) {
    const kind = node.attrs.kind
    const isListItem = kind === 'list-item' || kind === 'ordered-list-item' || kind === 'task-list-item'
    const isCodeLine = kind === 'code-fence' || kind === 'code-line'
    const isMathLine = kind === 'math-fence' || kind === 'math-line'
    const isYamlLine = kind === 'yaml-fence' || kind === 'yaml-line'
    const isTableRow = node.type.name === 'tableRow' || kind === 'table-separator'

    if (isListItem) {
      flushCode()
      flushMath()
      flushYaml()
      flushTable()
      pendingListItems.push(node)
    } else if ((kind === 'paragraph' || kind === 'quote') && pendingListItems.length && pendingListItems.at(-1)?.attrs.suffix && continuationIndent(node) >= 2) {
      flushCode()
      flushMath()
      flushYaml()
      flushTable()
      pendingListItems.push(node)
    } else if (isCodeLine && pendingListItems.length && pendingListItems.at(-1)?.attrs.suffix && (hasUnclosedCodeFence(pendingListItems) || continuationIndent(node) >= 2)) {
      flushCode()
      flushMath()
      flushYaml()
      flushTable()
      pendingListItems.push(node)
    } else if (isCodeLine) {
      flushList()
      flushMath()
      flushYaml()
      flushTable()
      const previousCodeLine = pendingCodeLines.at(-1)
      const continuesIndentedCode = Boolean(previousCodeLine && isIndentedCodeLeaf(node) && isIndentedCodeLeaf(previousCodeLine))
      if (pendingCodeLines.length && previousCodeLine?.attrs.suffix !== '\n' && !hasUnclosedCodeFence(pendingCodeLines) && !continuesIndentedCode) flushCode()
      pendingCodeLines.push(node)
    } else if (isMathLine) {
      flushList()
      flushCode()
      flushYaml()
      flushTable()
      if (pendingMathLines.length && pendingMathLines.at(-1)?.attrs.suffix !== '\n' && !hasUnclosedMathFence(pendingMathLines)) flushMath()
      pendingMathLines.push(node)
    } else if (isYamlLine) {
      flushList()
      flushCode()
      flushMath()
      flushTable()
      if (pendingYamlLines.length && pendingYamlLines.at(-1)?.attrs.suffix !== '\n' && !hasUnclosedYamlFence(pendingYamlLines)) flushYaml()
      pendingYamlLines.push(node)
    } else if (isTableRow) {
      flushList()
      flushCode()
      flushMath()
      flushYaml()
      if (pendingTableRows.length && pendingTableRows.at(-1)?.attrs.suffix !== '\n') flushTable()
      pendingTableRows.push(node)
    } else {
      flushList()
      flushCode()
      flushMath()
      flushYaml()
      flushTable()
      topLevelNodes.push(node)
    }
  }
  flushList()
  flushCode()
  flushMath()
  flushYaml()
  flushTable()

  return spikeSchema.nodes.doc.create(null, topLevelNodes)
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

function maskIndentedCodeForInlineFingerprint(markdown: string) {
  const lines = markdown.split('\n')
  const masked = [...lines]
  let inIndentedCode = false
  lines.forEach((line, index) => {
    const startsCode = /^(?: {4}|\t)/.test(line) && Boolean(line.trim()) && (index === 0 || isMarkdownBlankLineText(lines[index - 1]) || inIndentedCode)
    inIndentedCode = startsCode
    if (startsCode) masked[index] = ' '.repeat(line.length)
  })
  return masked.join('\n')
}

export function tokenizedStructureFingerprint(markdown: string) {
  const model = new InlineTokenModel(maskIndentedCodeForInlineFingerprint(markdown))
  const constructs = constructById(model)
  return collapseSignatures(model.units.map((unit) => {
    const constructTypes = unit.constructIds.map((id) => constructs.get(id)?.type ?? id).sort().join('+')
    return unit.visibleWhenCollapsed
      ? `V:${constructTypes}`
      : `S:${constructTypes}:${unit.roles.join('+')}`
  }))
}

export function documentIndentedCodeFingerprint(doc: ProseMirrorNode) {
  const signatures: string[] = []
  doc.descendants((node) => {
    if (node.type.name === 'paragraph' && node.attrs.kind === 'code-line' && (node.attrs.prefix === '    ' || node.attrs.prefix === '\t')) {
      signatures.push(`${node.attrs.prefix}:${node.attrs.suffix ?? ''}`)
    }
    return true
  })
  return signatures.join('|')
}

function documentBlockShapeFingerprint(doc: ProseMirrorNode) {
  const signatures: string[] = []
  doc.descendants((node) => {
    if (!node.isText && node.type.name !== 'mdSyntax') {
      signatures.push([
        node.type.name,
        node.attrs.kind ?? '',
        node.attrs.prefix ?? '',
        node.attrs.level ?? '',
        node.attrs.marker ?? '',
        node.attrs.indent ?? '',
        node.attrs.suffix ?? '',
        node.childCount,
      ].join(':'))
    }
    return true
  })
  return signatures.join('|')
}

export function documentStructureFingerprint(doc: ProseMirrorNode) {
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
      const types = (node.attrs.constructTypes.length
        ? node.attrs.constructTypes
        : node.attrs.constructIds.map((id: string) => constructTypes.get(id) ?? id))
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

function forEachSpikeLeaf(doc: ProseMirrorNode, callback: (block: ProseMirrorNode, position: number) => void) {
  doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph' && node.type.name !== 'tableCell') return true
    callback(node, pos)
    return false
  })
}

function sourceOffsetFromPosition(doc: ProseMirrorNode, position: number) {
  let sourceBase = 0
  let result: number | null = null

  forEachSpikeLeaf(doc, (block, blockPos) => {
    if (result !== null) return
    const contentStart = blockPos + 1
    const contentEnd = blockPos + block.nodeSize - 1
    const blockLength = serializeSpikeBlock(block).length

    if (position >= contentStart && position <= contentEnd) {
      result = sourceBase + block.attrs.prefix.length + Math.max(0, position - contentStart)
      return
    }
    if (position > contentEnd) sourceBase += blockLength + (block.attrs.suffix?.length ?? 0)
  })

  return result ?? Math.max(0, sourceBase)
}

function positionFromSourceOffset(doc: ProseMirrorNode, sourceOffset: number) {
  let remaining = Math.max(0, sourceOffset)
  let result: number | null = null

  forEachSpikeLeaf(doc, (block, blockPos) => {
    if (result !== null) return
    const blockLength = serializeSpikeBlock(block).length
    if (remaining <= blockLength) {
      const contentOffset = Math.max(0, remaining - block.attrs.prefix.length)
      result = blockPos + 1 + contentOffset
      return
    }
    remaining -= blockLength + (block.attrs.suffix?.length ?? 0)
  })

  if (result !== null) return result
  let lastInlineEnd = 1
  forEachSpikeLeaf(doc, (block, blockPos) => {
    lastInlineEnd = blockPos + block.nodeSize - 1
  })
  return Math.max(1, lastInlineEnd)
}

interface CanonicalLine {
  text: string
  start: number
  end: number
}

function canonicalLines(source: string): CanonicalLine[] {
  const lines: CanonicalLine[] = []
  let start = 0
  while (start <= source.length) {
    const end = source.indexOf('\n', start)
    if (end === -1) {
      lines.push({ text: source.slice(start), start, end: source.length })
      break
    }
    lines.push({ text: source.slice(start, end), start, end })
    start = end + 1
    if (start === source.length) break
  }
  return lines.length ? lines : [{ text: '', start: 0, end: 0 }]
}


function canonicalLineIndexAt(lines: CanonicalLine[], sourceOffset: number) {
  const index = lines.findIndex((line) => sourceOffset <= line.end)
  return index === -1 ? lines.length - 1 : index
}

function formattingSelectionCrossesBlocks(doc: ProseMirrorNode, source: string, from: number, to: number, start: number, end: number) {
  const $from = doc.resolve(Math.min(from, doc.content.size))
  const $to = doc.resolve(Math.min(to, doc.content.size))
  if ($from.parent === $to.parent) return false
  const selected = source.slice(start, end)
  if (!selected.includes('\n')) return true
  if (/\n\s*\n/.test(selected)) return true
  const lines = canonicalLines(source)
  const startLineIndex = canonicalLineIndexAt(lines, start)
  const endLineIndex = canonicalLineIndexAt(lines, end)
  if (startLineIndex === endLineIndex) return true
  for (let index = startLineIndex; index <= endLineIndex; index += 1) {
    const line = lines[index]
    if (!line?.text.trim() || /^(?: {4}|\t)/.test(line.text) || parseSpikeBlockSource(line.text).kind !== 'paragraph') return true
    if (isOffsetInsideRawTextBlock(source, Math.min(line.end, line.start + 1))) return true
  }
  return false
}

function selectionRangeHasMark(doc: ProseMirrorNode, from: number, to: number, markType: string) {
  if (from === to) return doc.resolve(Math.min(from, doc.content.size)).marks().some((mark) => mark.type.name === markType)
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (node.isText && node.marks.some((mark) => mark.type.name === markType)) found = true
    return !found
  })
  return found
}

function clearableInlineFormattingRange(source: string, start: number, end: number) {
  const chunkInfo = inlineTokenChunkAt(source, start)
  if (!chunkInfo || end > chunkInfo.start + chunkInfo.text.length) return null
  const model = new InlineTokenModel(chunkInfo.text)
  const constructTypes = new Map(model.constructs.map((construct) => [construct.id, construct.type]))
  const clearableTypes = new Set(['strong', 'emphasis', 'strikethrough', 'underline', 'inlineCode', 'link'])
  const constructIds = new Set<string>()
  for (let position = start; position < end; position += 1) {
    const unit = model.units[position - chunkInfo.start]
    if (!unit || !unit.roles.includes('content')) continue
    for (const id of unit.constructIds) {
      if (clearableTypes.has(constructTypes.get(id) ?? '')) constructIds.add(id)
    }
  }
  if (!constructIds.size) return null

  const syntaxPositions = new Set<number>()
  for (const id of constructIds) {
    const contentPositions: number[] = []
    model.units.forEach((unit, index) => {
      if (unit.constructIds.includes(id) && unit.roles.includes('content')) contentPositions.push(index)
    })
    if (!contentPositions.length) return null
    const contentStart = chunkInfo.start + Math.min(...contentPositions)
    const contentEnd = chunkInfo.start + Math.max(...contentPositions) + 1
    if (contentStart < start || contentEnd > end) return null
    model.units.forEach((unit, index) => {
      if (unit.ownerConstructId === id && !unit.roles.includes('content')) syntaxPositions.add(chunkInfo.start + index)
    })
  }
  if (!syntaxPositions.size) return null

  const replaceStart = Math.min(start, ...syntaxPositions)
  const replaceEnd = Math.max(end, ...[...syntaxPositions].map((position) => position + 1))
  let stripped = ''
  for (let position = replaceStart; position < replaceEnd; position += 1) {
    if (!syntaxPositions.has(position)) stripped += source[position]
  }
  if (!stripped) return null
  return {
    start: replaceStart,
    end: replaceEnd,
    text: stripped,
    contentStart: replaceStart,
    contentEnd: replaceStart + stripped.length,
  }
}

function selectionRangeFullyHasMark(doc: ProseMirrorNode, from: number, to: number, markType: string) {
  if (from === to) return doc.resolve(Math.min(from, doc.content.size)).marks().some((mark) => mark.type.name === markType)
  let sawText = false
  let fullyMarked = true
  doc.nodesBetween(from, to, (node) => {
    if (node.isText && node.text?.length) {
      sawText = true
      if (!node.marks.some((mark) => mark.type.name === markType)) fullyMarked = false
    }
    return fullyMarked
  })
  return sawText && fullyMarked
}

function emptyFormattingWouldCreateThematicBreak(source: string, sourceOffset: number, insertion: string, allowFourStarTemplate = false) {
  const lineStart = source.lastIndexOf('\n', Math.max(0, sourceOffset - 1)) + 1
  const nextNewline = source.indexOf('\n', sourceOffset)
  const lineEnd = nextNewline === -1 ? source.length : nextNewline
  const nextLine = `${source.slice(lineStart, sourceOffset)}${insertion}${source.slice(sourceOffset, lineEnd)}`
  if (allowFourStarTemplate && /^ {0,3}\*{4}[\t ]*$/.test(nextLine)) return false
  return parseSpikeBlockSource(nextLine).kind === 'thematic-break'
}

function replacementWouldCreateFence(source: string, start: number, end: number, text: string) {
  const lineStart = source.lastIndexOf('\n', Math.max(0, start - 1)) + 1
  const nextNewline = source.indexOf('\n', start)
  const lineEnd = nextNewline === -1 ? source.length : nextNewline
  const suffix = end <= lineEnd ? source.slice(end, lineEnd) : ''
  const nextLine = `${source.slice(lineStart, start)}${text.split('\n')[0]}${suffix}`
  return Boolean(containerFenceMarkerInfo(nextLine))
}

function isPlainSoftParagraphLineText(text: string) {
  if (!text.trim() || /^(?: {4}|\t)/.test(text)) return false
  if (parseSpikeBlockSource(text).kind !== 'paragraph') return false
  if (fenceMarkerInfo(text) || /^\s*\$\$\s*$/.test(text) || text === '---') return false
  return true
}

function singleLineInlineChunkAt(source: string, sourceOffset: number) {
  const lines = canonicalLines(source)
  const line = lines[canonicalLineIndexAt(lines, sourceOffset)]
  if (!line || sourceOffset < line.start || sourceOffset > line.end) return null
  return { start: line.start, end: line.end, text: line.text }
}

function softParagraphChunkAt(source: string, sourceOffset: number) {
  const lines = canonicalLines(source)
  const targetLineIndex = canonicalLineIndexAt(lines, sourceOffset)
  const targetLine = lines[targetLineIndex]
  if (!targetLine || sourceOffset < targetLine.start || sourceOffset > targetLine.end) return null
  if (!isPlainSoftParagraphLineText(targetLine.text)) return null

  let firstLineIndex = targetLineIndex
  let lastLineIndex = targetLineIndex
  while (firstLineIndex > 0 && isPlainSoftParagraphLineText(lines[firstLineIndex - 1].text)) firstLineIndex -= 1
  while (lastLineIndex + 1 < lines.length && isPlainSoftParagraphLineText(lines[lastLineIndex + 1].text)) lastLineIndex += 1

  return {
    start: lines[firstLineIndex].start,
    text: lines.slice(firstLineIndex, lastLineIndex + 1).map((line) => line.text).join('\n'),
  }
}

function inlineTokenChunkAt(source: string, sourceOffset: number) {
  const softChunk = softParagraphChunkAt(source, sourceOffset)
  if (softChunk) return softChunk
  const lineChunk = singleLineInlineChunkAt(source, sourceOffset)
  if (!lineChunk || !isCanonicalTableLine(lineChunk.text) || !tableContextAt(source, sourceOffset)) return lineChunk
  const localOffset = sourceOffset - lineChunk.start
  const cell = tableCellRanges(lineChunk.text).find((candidate) => localOffset >= candidate.start && localOffset <= candidate.end)
  if (!cell || cell.end <= cell.start) return null
  return {
    start: lineChunk.start + cell.start,
    end: lineChunk.start + cell.end,
    text: lineChunk.text.slice(cell.start, cell.end),
  }
}

function inlineOpaqueTypeAt(source: string, sourceOffset: number) {
  const chunkInfo = inlineTokenChunkAt(source, sourceOffset)
  if (!chunkInfo) return null
  const localOffset = sourceOffset - chunkInfo.start
  if (localOffset <= 0 || localOffset >= chunkInfo.text.length) return null
  const model = new InlineTokenModel(chunkInfo.text)
  const unit = model.units[localOffset]
  if (!unit || unit.roles.includes('open')) return null
  const constructTypes = new Map(model.constructs.map((construct) => [construct.id, construct.type]))
  for (const id of unit.constructIds) {
    const type = constructTypes.get(id)
    if (type === 'inlineCode' || type === 'mathInline') return type
  }
  return null
}

function inlineOpaqueContentTypeAt(source: string, sourceOffset: number) {
  const chunkInfo = inlineTokenChunkAt(source, sourceOffset)
  if (!chunkInfo) return null
  const localOffset = sourceOffset - chunkInfo.start
  if (localOffset <= 0 || localOffset >= chunkInfo.text.length) return null
  const model = new InlineTokenModel(chunkInfo.text)
  const unit = model.units[localOffset]
  if (!unit || unit.roles.includes('open') || unit.roles.includes('close')) return null
  const constructTypes = new Map(model.constructs.map((construct) => [construct.id, construct.type]))
  for (const id of unit.constructIds) {
    const type = constructTypes.get(id)
    if (type === 'inlineCode' || type === 'mathInline') return type
  }
  return null
}

function isInlineOpaqueClosingAt(source: string, sourceOffset: number) {
  const chunkInfo = inlineTokenChunkAt(source, sourceOffset)
  if (!chunkInfo) return false
  const localOffset = sourceOffset - chunkInfo.start
  const model = new InlineTokenModel(chunkInfo.text)
  const unit = model.units[localOffset]
  if (!unit?.roles.includes('close')) return false
  const constructTypes = new Map(model.constructs.map((construct) => [construct.id, construct.type]))
  return unit.constructIds.some((id) => constructTypes.get(id) === 'inlineCode' || constructTypes.get(id) === 'mathInline')
}

function directDelimiterConstructTypeAt(source: string, start: number, end: number, openChar: string, closeChar: string) {
  if (start <= 0 || end >= source.length || source[start - 1] !== openChar || source[end] !== closeChar) return null
  const chunkInfo = inlineTokenChunkAt(source, start - 1)
  if (!chunkInfo || end < chunkInfo.start || end > chunkInfo.start + chunkInfo.text.length) return null
  const model = new InlineTokenModel(chunkInfo.text)
  const openUnit = model.units[start - 1 - chunkInfo.start]
  const closeUnit = model.units[end - chunkInfo.start]
  if (!openUnit?.roles.includes('open') || !closeUnit?.roles.includes('close')) return null
  const openId = openUnit.constructIds[openUnit.constructIds.length - 1]
  const closeId = closeUnit.constructIds[closeUnit.constructIds.length - 1]
  if (!openId || openId !== closeId) return null
  return model.constructs.find((construct) => construct.id === openId)?.type ?? null
}

function isNestedStrongEmphasisBoundaryPair(source: string, start: number, end: number) {
  const chunkInfo = inlineTokenChunkAt(source, start - 1)
  if (!chunkInfo || end + 2 > chunkInfo.start + chunkInfo.text.length) return false
  const model = new InlineTokenModel(chunkInfo.text)
  const types = new Map(model.constructs.map((construct) => [construct.id, construct.type]))
  const unitAt = (sourceOffset: number) => model.units[sourceOffset - chunkInfo.start]
  const idsOfType = (sourceOffset: number, type: string) => new Set((unitAt(sourceOffset)?.constructIds ?? []).filter((id) => types.get(id) === type))
  const intersection = (left: Set<string>, right: Set<string>) => new Set([...left].filter((id) => right.has(id)))
  const openStrong = intersection(idsOfType(start - 2, 'strong'), idsOfType(start - 1, 'strong'))
  const closeStrong = intersection(idsOfType(end, 'strong'), idsOfType(end + 1, 'strong'))
  const openEmphasis = idsOfType(start - 3, 'emphasis')
  const closeEmphasis = idsOfType(end + 2, 'emphasis')
  return intersection(openStrong, closeStrong).size > 0 && intersection(openEmphasis, closeEmphasis).size > 0
}

function isStrongDelimiterPair(source: string, start: number, end: number, delimiter: '**' | '__') {
  if (start < 2 || end + 1 >= source.length) return false
  if (source.slice(start - 2, start) !== delimiter || source.slice(end, end + 2) !== delimiter) return false
  const chunkInfo = inlineTokenChunkAt(source, start - 1)
  if (!chunkInfo || end + 1 > chunkInfo.start + chunkInfo.text.length) return false
  const model = new InlineTokenModel(chunkInfo.text)
  const types = new Map(model.constructs.map((construct) => [construct.id, construct.type]))
  const openUnits = [model.units[start - 2 - chunkInfo.start], model.units[start - 1 - chunkInfo.start]]
  const closeUnits = [model.units[end - chunkInfo.start], model.units[end + 1 - chunkInfo.start]]
  if (!openUnits.every((unit) => unit?.roles.includes('open')) || !closeUnits.every((unit) => unit?.roles.includes('close'))) return false
  const openIds = openUnits[0]!.constructIds.filter((id) => types.get(id) === 'strong' && openUnits[1]!.constructIds.includes(id))
  return openIds.some((id) => closeUnits.every((unit) => unit?.constructIds.includes(id)))
}

function emphasisDelimiterPairInfo(source: string, start: number, end: number, delimiter: '*' | '_') {
  const chunkInfo = inlineTokenChunkAt(source, start)
  if (!chunkInfo || end > chunkInfo.start + chunkInfo.text.length) return null
  const model = new InlineTokenModel(chunkInfo.text)
  const types = new Map(model.constructs.map((construct) => [construct.id, construct.type]))
  const validate = (open: number, close: number) => {
    if (open < 0 || close >= source.length || source[open] !== delimiter || source[close] !== delimiter) return false
    const openUnit = model.units[open - chunkInfo.start]
    const closeUnit = model.units[close - chunkInfo.start]
    if (!openUnit?.roles.includes('open') || !closeUnit?.roles.includes('close')) return false
    const owner = openUnit.ownerConstructId
    return Boolean(owner && owner === closeUnit.ownerConstructId && types.get(owner) === 'emphasis')
  }
  if (validate(start - 1, end)) return { open: start - 1, close: end }
  if (validate(start, end - 1)) return { open: start, close: end - 1 }
  return null
}

function isStrikethroughDelimiterPair(source: string, start: number, end: number) {
  if (start < 2 || end + 1 >= source.length) return false
  return directDelimiterConstructTypeAt(source, start - 1, end + 1, '~', '~') === 'strikethrough'
}

function mergeableStrikethroughRange(source: string, start: number, end: number) {
  const chunkInfo = softParagraphChunkAt(source, start)
  if (!chunkInfo || end > chunkInfo.start + chunkInfo.text.length) return null
  const model = new InlineTokenModel(chunkInfo.text)
  const constructTypes = new Map(model.constructs.map((construct) => [construct.id, construct.type]))
  const strikeIds = new Set<string>()
  for (let position = start; position < end; position += 1) {
    const unit = model.units[position - chunkInfo.start]
    if (!unit) continue
    for (const id of unit.constructIds) {
      if (constructTypes.get(id) === 'strikethrough') strikeIds.add(id)
    }
  }
  if (!strikeIds.size) return null

  const syntaxPositions = new Set<number>()
  for (const id of strikeIds) {
    const openPositions: number[] = []
    const closePositions: number[] = []
    model.units.forEach((unit, index) => {
      const directId = unit.constructIds[unit.constructIds.length - 1]
      if (directId !== id) return
      if (unit.roles.includes('open')) openPositions.push(index)
      if (unit.roles.includes('close')) closePositions.push(index)
    })
    if (!openPositions.length || !closePositions.length) return null
    const contentStart = chunkInfo.start + Math.max(...openPositions) + 1
    const contentEnd = chunkInfo.start + Math.min(...closePositions)
    if (contentStart < start || contentEnd > end) return null
    for (const position of [...openPositions, ...closePositions]) syntaxPositions.add(chunkInfo.start + position)
  }

  const replaceStart = Math.min(start, ...syntaxPositions)
  const replaceEnd = Math.max(end, ...[...syntaxPositions].map((position) => position + 1))
  let stripped = ''
  for (let position = replaceStart; position < replaceEnd; position += 1) {
    if (!syntaxPositions.has(position)) stripped += source[position]
  }
  if (!stripped) return null
  let content = stripped
  const leadingTildes = stripped.match(/^~+/)?.[0].length ?? 0
  const trailingTildes = stripped.match(/~+$/)?.[0].length ?? 0
  if (leadingTildes && leadingTildes === stripped.length) {
    content = '\\~'.repeat(leadingTildes)
  } else {
    const head = leadingTildes ? '\\~'.repeat(leadingTildes) : ''
    const body = stripped.slice(leadingTildes)
    let escapedBody = ''
    for (let position = body.length - 1; position >= 0; position -= 1) {
      let backslashes = 0
      for (let index = position - 1; index >= 0 && body[index] === '\\'; index -= 1) backslashes += 1
      const escapeTilde = position >= body.length - trailingTildes && body[position] === '~' && backslashes % 2 === 0
      escapedBody = `${escapeTilde ? '\\~' : body[position]}${escapedBody}`
    }
    content = `${head}${escapedBody}`
  }
  return {
    start: replaceStart,
    end: replaceEnd,
    text: `~~${content}~~`,
    contentStart: replaceStart + 2,
    contentEnd: replaceStart + 2 + content.length,
  }
}


function lineLeadingIndent(text: string) {
  return text.match(/^ */)?.[0].length ?? 0
}

function isIndentedListContinuationAt(lines: Array<{ text?: string, source?: string }>, lineIndex: number) {
  const current = lines[lineIndex]
  const text = current?.text ?? current?.source ?? ''
  const indent = lineLeadingIndent(text)
  if (!indent) return false
  for (let index = lineIndex - 1; index >= 0; index -= 1) {
    const previous = lines[index]
    const previousText = previous?.text ?? previous?.source ?? ''
    if (!previousText.trim()) return false
    const block = parseSpikeBlockSource(previousText)
    if (isSpikeListKind(block.kind)) return indent >= block.indent + 2
    if (lineLeadingIndent(previousText) === 0) return false
  }
  return false
}

function activeSetextUnderlineAt(lines: Array<{ text?: string, source?: string }>, lineIndex: number) {
  const line = lines[lineIndex]
  const text = line?.text ?? line?.source ?? ''
  return /^ {0,3}(={2,}|-{2,})[\t ]*$/.test(text) && !isIndentedListContinuationAt(lines, lineIndex)
}

function setextUnderlineInfo(text: string) {
  const match = /^( {0,3})(={2,}|-{2,})([\t ]*)$/.exec(text)
  if (!match) return null
  return { indent: match[1], marker: match[2], trailing: match[3], level: match[2].startsWith('=') ? 1 : 2 }
}

function setextHeadingPairAt(lines: CanonicalLine[], lineIndex: number) {
  const line = lines[lineIndex]
  if (!line) return null
  const asContent = lineIndex + 1 < lines.length && activeSetextUnderlineAt(lines, lineIndex + 1) ? setextUnderlineInfo(lines[lineIndex + 1].text) : null
  if (asContent && line.end + 1 === lines[lineIndex + 1].start && parseSpikeBlockSource(line.text).kind === 'paragraph' && line.text.trim()) {
    return { contentIndex: lineIndex, underlineIndex: lineIndex + 1, level: asContent.level }
  }
  const asUnderline = activeSetextUnderlineAt(lines, lineIndex) ? setextUnderlineInfo(line.text) : null
  if (asUnderline && lineIndex > 0) {
    const contentLine = lines[lineIndex - 1]
    if (contentLine.end + 1 === line.start && parseSpikeBlockSource(contentLine.text).kind === 'paragraph' && contentLine.text.trim()) {
      return { contentIndex: lineIndex - 1, underlineIndex: lineIndex, level: asUnderline.level }
    }
  }
  return null
}

function headingShortcutReplacement(source: string, start: number, end: number, level: number) {
  if (start !== end) return null
  const lines = canonicalLines(source)
  const lineIndex = canonicalLineIndexAt(lines, start)
  const line = lines[lineIndex]
  if (!line || start < line.start || start > line.end || isIndentedListContinuationAt(lines, lineIndex) || isOffsetInsideRawTextBlock(source, Math.min(line.end, line.start + 1))) return null

  const setextPair = setextHeadingPairAt(lines, lineIndex)
  if (setextPair) {
    const contentLine = lines[setextPair.contentIndex]
    const underlineLine = lines[setextPair.underlineIndex]
    if (level <= 2) {
      if (setextPair.level === level) return null
      const underline = setextUnderlineInfo(underlineLine.text)
      if (!underline) return null
      const marker = (level === 1 ? '=' : '-').repeat(underline.marker.length)
      return {
        start: underlineLine.start,
        end: underlineLine.end,
        text: `${underline.indent}${marker}${underline.trailing}`,
        caret: start,
      }
    }
    const prefix = `${'#'.repeat(level)} `
    const content = contentLine.text
    const nextText = `${prefix}${content}`
    const delta = nextText.length - contentLine.text.length
    return {
      start: contentLine.start,
      end: underlineLine.end,
      text: nextText,
      caret: start <= contentLine.end
        ? Math.max(contentLine.start + prefix.length, Math.min(contentLine.end + delta, start + delta))
        : contentLine.start + nextText.length,
    }
  }

  const block = parseSpikeBlockSource(line.text)
  if (block.kind !== 'paragraph' && block.kind !== 'heading') return null
  const content = block.kind === 'heading' ? block.content : line.text
  if (!content.trim()) return null
  const prefix = `${'#'.repeat(level)} `
  const nextText = `${prefix}${content}`
  const delta = nextText.length - line.text.length
  return {
    start: line.start,
    end: line.end,
    text: nextText,
    caret: Math.max(line.start + prefix.length, Math.min(line.end + delta, start + delta)),
  }
}

function mergeableEmphasisRange(source: string, start: number, end: number) {
  const chunkInfo = inlineTokenChunkAt(source, start)
  if (!chunkInfo || end > chunkInfo.start + chunkInfo.text.length) return null
  const model = new InlineTokenModel(chunkInfo.text)
  const constructTypes = new Map(model.constructs.map((construct) => [construct.id, construct.type]))
  const emphasisIds = new Set<string>()
  for (let position = start; position < end; position += 1) {
    const unit = model.units[position - chunkInfo.start]
    if (!unit) continue
    for (const id of unit.constructIds) {
      if (constructTypes.get(id) === 'emphasis') emphasisIds.add(id)
    }
  }
  if (!emphasisIds.size) return null

  const syntaxPositions = new Set<number>()
  for (const id of emphasisIds) {
    const openPositions: number[] = []
    const closePositions: number[] = []
    model.units.forEach((unit, index) => {
      const directId = unit.constructIds[unit.constructIds.length - 1]
      if (directId !== id) return
      if (unit.roles.includes('open')) openPositions.push(index)
      if (unit.roles.includes('close')) closePositions.push(index)
    })
    if (!openPositions.length || !closePositions.length) return null
    const contentPositions: number[] = []
    model.units.forEach((unit, index) => {
      if (unit.constructIds.includes(id) && unit.roles.includes('content')) contentPositions.push(index)
    })
    if (!contentPositions.length) return null
    const contentStart = chunkInfo.start + Math.min(...contentPositions)
    const contentEnd = chunkInfo.start + Math.max(...contentPositions) + 1
    if (contentStart < start || contentEnd > end) return null
    if (contentStart !== start && contentEnd !== end) continue
    for (const position of [...openPositions, ...closePositions]) syntaxPositions.add(chunkInfo.start + position)
  }

  if (!syntaxPositions.size) return null
  const replaceStart = Math.min(start, ...syntaxPositions)
  const replaceEnd = Math.max(end, ...[...syntaxPositions].map((position) => position + 1))
  let stripped = ''
  for (let position = replaceStart; position < replaceEnd; position += 1) {
    if (!syntaxPositions.has(position)) stripped += source[position]
  }
  if (!stripped) return null
  const leading = stripped.match(/^\s*/)?.[0] ?? ''
  const trailing = stripped.match(/\s*$/)?.[0] ?? ''
  const core = stripped.slice(leading.length, stripped.length - trailing.length)
  if (!core) return null
  return {
    start: replaceStart,
    end: replaceEnd,
    text: `${leading}*${core}*${trailing}`,
    contentStart: replaceStart + leading.length + 1,
    contentEnd: replaceStart + leading.length + 1 + core.length,
  }
}

function isOffsetInsideInlineOpaque(source: string, sourceOffset: number) {
  return inlineOpaqueTypeAt(source, sourceOffset) !== null
}

function isSpikeListKind(kind: string) {
  return kind === 'list-item' || kind === 'ordered-list-item' || kind === 'task-list-item'
}

function fenceMarkerInfo(line: string) {
  const match = /^( *)(`{3,}|~{3,})([^\n]*)$/.exec(line)
  if (!match) return null
  return {
    char: match[2][0],
    length: match[2].length,
    indent: match[1].length,
    rawMarker: match[2],
    closing: match[3].trim() === '',
    quoteDepth: 0,
  }
}

function containerFenceMarkerInfo(line: string) {
  const direct = fenceMarkerInfo(line)
  if (direct) return direct
  const quote = /^( *)((?:>[\t ]?)+)(.*)$/.exec(line)
  const inner = quote ? fenceMarkerInfo(quote[3]) : null
  return inner ? { ...inner, quoteDepth: (quote?.[2].match(/>/g) ?? []).length } : null
}

function quoteDepthOfLine(line: string) {
  const match = /^ *((?:>[\t ]?)+)/.exec(line)
  return (match?.[1].match(/>/g) ?? []).length
}

function closesFenceMarker(fence: ReturnType<typeof containerFenceMarkerInfo>, openFence: NonNullable<ReturnType<typeof containerFenceMarkerInfo>>) {
  return Boolean(
    fence
    && fence.closing
    && fence.char === openFence.char
    && fence.length >= openFence.length
    && (fence.quoteDepth ?? 0) === (openFence.quoteDepth ?? 0)
    && fence.indent <= openFence.indent + 3,
  )
}

function renumberOrderedRest(rest: string, indent: number, startingNumber: number) {
  const lines = canonicalLines(rest)
  let expected = startingNumber
  let transformedRest = ''
  let cursor = 0
  let openFence: ReturnType<typeof fenceMarkerInfo> = null

  for (const line of lines) {
    const lineIndent = line.text.match(/^ */)?.[0].length ?? 0
    const fence = fenceMarkerInfo(line.text)
    if (openFence) {
      if (closesFenceMarker(fence, openFence)) openFence = null
      continue
    }
    if (fence) {
      if (lineIndent >= Math.max(2, indent)) {
        openFence = fence
        continue
      }
      break
    }

    const match = /^( *)(\d{1,9})([.)][\t ]+)(.*)$/.exec(line.text)
    if (match && match[1].length === indent) {
      transformedRest += rest.slice(cursor, line.start)
      transformedRest += `${match[1]}${expected}${match[3]}${match[4]}`
      cursor = line.end
      expected += 1
      continue
    }

    if (!line.text.trim()) continue
    if (lineIndent > indent) continue
    break
  }

  transformedRest += rest.slice(cursor)
  return transformedRest
}

function transformListIndentAt(source: string, sourceOffset: number, direction: 'indent' | 'outdent') {
  const lines = canonicalLines(source)
  const lineIndex = canonicalLineIndexAt(lines, sourceOffset)
  const line = lines[lineIndex]
  const block = parseSpikeBlockSource(line.text)
  if (!isSpikeListKind(block.kind)) return null

  if (direction === 'indent') {
    return { start: line.start, end: line.start, text: '  ', caret: sourceOffset + 2 }
  }

  const width = Math.min(2, block.indent)
  if (!width) return null
  return { start: line.start, end: line.start + width, text: '', caret: Math.max(line.start, sourceOffset - width) }
}


function orderedListEnterReplacement(source: string, start: number, end: number, insertion: string, continuationPrefix: string) {
  const insertedNumber = Number(/\d+/.exec(continuationPrefix)?.[0])
  const indent = continuationPrefix.match(/^ */)?.[0].length ?? 0
  if (!Number.isInteger(insertedNumber)) return null

  const tail = source.slice(end)
  const firstNewline = tail.indexOf('\n')
  if (firstNewline === -1) return null
  const head = tail.slice(0, firstNewline + 1)
  const rest = tail.slice(firstNewline + 1)
  const transformedRest = renumberOrderedRest(rest, indent, insertedNumber + 1)

  return {
    start,
    end: source.length,
    text: `${insertion}${head}${transformedRest}`,
    caret: start + insertion.length,
  }
}


function orderedListPrefixRemovalReplacement(source: string, prefixStart: number, contentStart: number, prefix: string) {
  const removedNumber = Number(/\d+/.exec(prefix)?.[0])
  const indent = prefix.match(/^ */)?.[0].length ?? 0
  if (!Number.isInteger(removedNumber)) return null
  const tail = source.slice(contentStart)
  const firstNewline = tail.indexOf('\n')
  if (firstNewline === -1) return null
  const head = tail.slice(0, firstNewline + 1)
  const rest = tail.slice(firstNewline + 1)
  const transformedRest = renumberOrderedRest(rest, indent, removedNumber)
  return { start: prefixStart, end: source.length, text: `${head}${transformedRest}`, caret: prefixStart }
}

function nearestListPrefixBefore(source: string, lineStart: number) {
  const before = source.slice(0, lineStart).split('\n')
  let openFence: ReturnType<typeof fenceMarkerInfo> = null
  const hasYamlFrontMatter = before[0] === '---' && before.slice(1).some((line) => line === '---' || line === '...')
  let inYaml = false
  let isFirstLine = true
  const listBlocks: Array<ReturnType<typeof parseSpikeBlockSource>> = []
  for (const line of before) {
    if (hasYamlFrontMatter && isFirstLine && line === '---') {
      inYaml = true
      isFirstLine = false
      continue
    }
    isFirstLine = false
    if (inYaml) {
      if (line === '---' || line === '...') inYaml = false
      continue
    }
    const fence = fenceMarkerInfo(line)
    if (openFence) {
      if (closesFenceMarker(fence, openFence)) openFence = null
      continue
    }
    if (fence) {
      openFence = fence
      continue
    }
    const block = parseSpikeBlockSource(line)
    if (isSpikeListKind(block.kind)) listBlocks.push(block)
  }
  const block = listBlocks.at(-1)
  if (!block) return '- '
  let prefix = block.prefix
  if (block.kind === 'ordered-list-item') prefix = prefix.replace(/\d+/, (number) => String(Number(number) + 1))
  if (block.kind === 'task-list-item') prefix = prefix.replace(/\[[xX]\]/, '[ ]')
  return prefix
}

function transformEmptyListContinuationEnter(source: string, sourceOffset: number) {
  const lineStart = source.lastIndexOf('\n', Math.max(0, sourceOffset - 1)) + 1
  const nextNewline = source.indexOf('\n', sourceOffset)
  const lineEnd = nextNewline === -1 ? source.length : nextNewline
  const line = source.slice(lineStart, lineEnd)
  if (!/^ +$/.test(line)) return null
  const prefix = nearestListPrefixBefore(source, lineStart)
  if (/^\s*\d/.test(prefix)) {
    const orderedTransform = orderedListEnterReplacement(source, lineStart, lineEnd, prefix, prefix)
    if (orderedTransform) return orderedTransform
  }
  return { start: lineStart, end: lineEnd, text: prefix, caret: lineStart + prefix.length }
}

function transformEmptyListContinuationBackspace(source: string, sourceOffset: number) {
  const lineStart = source.lastIndexOf('\n', Math.max(0, sourceOffset - 1)) + 1
  const nextNewline = source.indexOf('\n', sourceOffset)
  const lineEnd = nextNewline === -1 ? source.length : nextNewline
  if (!/^ +$/.test(source.slice(lineStart, lineEnd))) return null
  return { start: lineStart - 1, end: lineEnd, text: '', caret: lineStart - 1 }
}

function transformEmptyListItemExit(source: string, sourceOffset: number) {
  const lines = canonicalLines(source)
  const lineIndex = canonicalLineIndexAt(lines, sourceOffset)
  const line = lines[lineIndex]
  const block = parseSpikeBlockSource(line.text)
  if (!isSpikeListKind(block.kind) || block.content.trim()) return null

  if (block.indent > 0) {
    const width = Math.min(2, block.indent)
    return {
      start: line.start,
      end: line.start + width,
      text: '',
      caret: line.start + block.prefix.length - width,
    }
  }

  return { start: line.start, end: line.end, text: '', caret: line.start }
}

function isCanonicalTableLine(line: string) {
  return /^\s*\|.*\|\s*$/.test(line)
}

function isCanonicalTableSeparator(line: string) {
  if (!isCanonicalTableLine(line)) return false
  const body = line.trim()
  return body.split('|').slice(1, -1).every((cell) => /^\s*:?-+:?\s*$/.test(cell))
}

interface TableCellRange {
  start: number
  end: number
}

function isOddBackslashEscaped(text: string, index: number) {
  let backslashes = 0
  let scan = index - 1
  while (scan >= 0 && text[scan] === '\\') {
    backslashes += 1
    scan -= 1
  }
  return backslashes % 2 === 1
}

function tableCellRanges(line: string): TableCellRange[] {
  const pipes: number[] = []
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === '|' && !isOddBackslashEscaped(line, index)) pipes.push(index)
  }
  const ranges: TableCellRange[] = []
  for (let index = 0; index < pipes.length - 1; index += 1) {
    let start = pipes[index] + 1
    let end = pipes[index + 1]
    while (line[start] === ' ') start += 1
    while (end > start && line[end - 1] === ' ') end -= 1
    ranges.push({ start, end })
  }
  return ranges
}

function isMarkdownBlankLineText(text: string) {
  return /^[ \t]*$/.test(text)
}

function tableContextAt(source: string, sourceOffset: number) {
  const lines = canonicalLines(source)
  const lineIndex = lines.findIndex((line) => sourceOffset >= line.start && sourceOffset <= line.end)
  if (lineIndex < 0 || !isCanonicalTableLine(lines[lineIndex].text)) return null

  let groupStart = lineIndex
  while (groupStart > 0 && isCanonicalTableLine(lines[groupStart - 1].text)) groupStart -= 1
  let groupEnd = lineIndex
  while (groupEnd + 1 < lines.length && isCanonicalTableLine(lines[groupEnd + 1].text)) groupEnd += 1

  const validTableLines = tableLineIndexesFromSources(lines.map((line) => line.text))
  if (!validTableLines.has(lineIndex)) return null

  const rowIndexes: number[] = []
  for (let index = groupStart; index <= groupEnd; index += 1) {
    if (validTableLines.has(index) && !isCanonicalTableSeparator(lines[index].text)) rowIndexes.push(index)
  }
  if (!rowIndexes.includes(lineIndex)) return null

  const cells = tableCellRanges(lines[lineIndex].text)
  const localOffset = Math.max(0, sourceOffset - lines[lineIndex].start)
  let cellIndex = cells.findIndex((cell) => localOffset >= Math.max(0, cell.start - 1) && localOffset <= cell.end + 1)
  if (cellIndex < 0) cellIndex = Math.max(0, Math.min(cells.length - 1, cells.findIndex((cell) => localOffset < cell.start)))
  const headerLineIndex = rowIndexes[0]
  const columnCount = tableCellRanges(lines[headerLineIndex].text).length
  return { lines, lineIndex, rowIndexes, cells, cellIndex, columnCount }
}

function isOffsetInsideCodeFence(source: string, sourceOffset: number) {
  pruneTransientStrikeTemplates(source)
  let openFence: ReturnType<typeof containerFenceMarkerInfo> = null
  let inYaml = false
  let inMath = false
  let inIndentedCode = false
  const lines = canonicalLines(source)
  for (const [lineIndex, line] of lines.entries()) {
    if (openFence?.quoteDepth && quoteDepthOfLine(line.text) < openFence.quoteDepth) openFence = null
    const startsIndentedCode: boolean = /^(?: {4}|\t)/.test(line.text)
      && Boolean(line.text.trim())
      && !openFence
      && !inYaml
      && !inMath
      && (lineIndex === 0 || isMarkdownBlankLineText(lines[lineIndex - 1].text) || inIndentedCode)
    const lineFence = isRegisteredTransientStrikeTemplateLine(line.text, line.start) ? null : containerFenceMarkerInfo(line.text)
    if (sourceOffset >= line.start && sourceOffset <= line.end) {
      const mathFenceLine = /^\s*\$\$\s*$/.test(line.text)
      const yamlOpeningLine = lineIndex === 0 && line.text === '---'
      return openFence !== null || startsIndentedCode || Boolean(lineFence) || inYaml || inMath || mathFenceLine || yamlOpeningLine
    }
    inIndentedCode = startsIndentedCode
    if (inYaml) {
      if (lineIndex > 0 && (line.text === '---' || line.text === '...')) inYaml = false
      continue
    }
    if (inMath) {
      if (/^\s*\$\$\s*$/.test(line.text)) inMath = false
      continue
    }
    if (openFence) {
      const fence = containerFenceMarkerInfo(line.text)
      if (closesFenceMarker(fence, openFence)) openFence = null
      continue
    }
    if (lineIndex === 0 && line.text === '---') {
      inYaml = true
      continue
    }
    const fence = lineFence
    if (fence) {
      openFence = fence
      continue
    }
    if (/^\s*\$\$\s*$/.test(line.text)) inMath = true
  }
  return false
}

function isOffsetInsideHtmlBlock(source: string, sourceOffset: number) {
  const lines = canonicalLines(source)
  const htmlLines = htmlBlockLineIndexesFromSources(lines.map((line) => line.text))
  const lineIndex = canonicalLineIndexAt(lines, sourceOffset)
  return htmlLines.has(lineIndex)
}

function isOffsetInsideRawTextBlock(source: string, sourceOffset: number) {
  return isOffsetInsideCodeFence(source, sourceOffset) || isOffsetInsideHtmlBlock(source, sourceOffset)
}

function editableTableContextAt(source: string, sourceOffset: number) {
  if (isOffsetInsideCodeFence(source, sourceOffset)) return null
  return tableContextAt(source, sourceOffset)
}

function missingTableCellInsertion(line: CanonicalLine, targetCellIndex: number) {
  const actualCellCount = tableCellRanges(line.text).length
  if (targetCellIndex < actualCellCount) return null
  const missingBefore = targetCellIndex - actualCellCount
  const inserted = '  |'.repeat(missingBefore + 1)
  return {
    start: line.end,
    text: inserted,
    caret: line.end + missingBefore * 3 + 1,
  }
}

function escapeUnescapedPipes(text: string) {
  let output = ''
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '|') {
      output += text[index]
      continue
    }
    let backslashes = 0
    let scan = index - 1
    while (scan >= 0 && text[scan] === '\\') {
      backslashes += 1
      scan -= 1
    }
    output += backslashes % 2 === 0 ? '\\|' : '|'
  }
  return output
}

function normalizePastedPlainText(text: string, stripTrailingNewlines = true) {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  return stripTrailingNewlines ? normalized.replace(/\n+$/, '') : normalized
}

function tableCellPasteText(text: string) {
  if (!text) return text
  return escapeUnescapedPipes(text.replace(/\n/g, '<br/>'))
}

function quotePasteText(source: string, sourceOffset: number, text: string) {
  if (!text.includes('\n')) return text
  const lines = canonicalLines(source)
  const lineIndex = canonicalLineIndexAt(lines, sourceOffset)
  const line = lines[lineIndex]
  if (!line) return text
  const block = parseSpikeBlockSource(line.text)
  if (block.kind !== 'quote') return text
  const pasteLines = text.split('\n')
  const blankPrefix = block.prefix.replace(/[\t ]+$/, '')
  return pasteLines[0] + pasteLines.slice(1).map((pasteLine) => `\n${pasteLine ? block.prefix + pasteLine : blankPrefix}`).join('')
}

function listPasteText(source: string, sourceOffset: number, text: string) {
  if (!text.includes('\n')) return text
  const lines = canonicalLines(source)
  const lineIndex = canonicalLineIndexAt(lines, sourceOffset)
  const line = lines[lineIndex]
  if (!line) return text
  const block = parseSpikeBlockSource(line.text)
  if (!isSpikeListKind(block.kind)) return text
  const markerMatch = /^( *)([-+*]|(\d{1,9})([.)]))([\t ]+)/.exec(line.text)
  if (!markerMatch) return text
  const pasteLines = text.split('\n')
  if (!pasteLines[0]) return pasteLines.slice(1).join('\n')
  if (/^ *(?:[-+*]|\d{1,9}[.)])[\t ]/.test(pasteLines[0])) return `\n${text}`
  const marker = markerMatch[3]
    ? `${Number(markerMatch[3]) + 1}${markerMatch[4]}`
    : markerMatch[2]
  const markerPrefix = `${markerMatch[1]}${marker}${markerMatch[5]}`
  const continuationIndent = ' '.repeat(markerPrefix.length)
  const hasPastedListLine = pasteLines.some((pasteLine) => /^ *(?:[-+*]|\d{1,9}[.)])[\t ]/.test(pasteLine))
  const needsBlankBeforeItem = /^#{1,6}[\t ]/.test(pasteLines[0]) || !hasPastedListLine
  const continuation = pasteLines.slice(1).map((pasteLine) => pasteLine ? continuationIndent + pasteLine : '')
  return `\n${needsBlankBeforeItem ? '\n' : ''}${markerPrefix}${pasteLines[0]}${continuation.length ? `\n${continuation.join('\n')}` : ''}`
}

function indentedFencePasteText(source: string, sourceOffset: number, text: string) {
  if (!text.includes('\n')) return text
  const lines = canonicalLines(source)
  const lineIndex = canonicalLineIndexAt(lines, sourceOffset)
  const line = lines[lineIndex]
  if (!line) return text
  const indent = line.text.match(/^[\t ]+/)?.[0] ?? ''
  if (!indent || !isOffsetInsideCodeFence(source, sourceOffset)) return text
  const pasteLines = text.split('\n')
  return pasteLines[0] + pasteLines.slice(1).map((pasteLine) => `\n${pasteLine ? indent + pasteLine : ''}`).join('')
}

function rawContainerPasteKindAt(source: string, sourceOffset: number) {
  const lines = canonicalLines(source)
  const htmlLines = htmlBlockLineIndexesFromSources(lines.map((line) => line.text))
  let inYaml = false
  let inMath = false
  let openFence: ReturnType<typeof containerFenceMarkerInfo> = null
  let inIndentedCode = false
  for (const [lineIndex, line] of lines.entries()) {
    const inHtml = htmlLines.has(lineIndex)
    const startsIndentedCode: boolean = /^(?: {4}|\t)/.test(line.text)
      && Boolean(line.text.trim())
      && !openFence
      && !inYaml
      && !inMath
      && (lineIndex === 0 || isMarkdownBlankLineText(lines[lineIndex - 1].text) || inIndentedCode)
    if (sourceOffset >= line.start && sourceOffset <= line.end) {
      if (inHtml || openFence || startsIndentedCode || inIndentedCode) return null
      if (inYaml) return 'yaml'
      if (inMath) return 'math'
      return null
    }
    if (inYaml) {
      if (lineIndex > 0 && (line.text === '---' || line.text === '...')) inYaml = false
      continue
    }
    if (inMath) {
      if (/^\s*\$\$\s*$/.test(line.text)) inMath = false
      continue
    }
    if (openFence) {
      const fence = containerFenceMarkerInfo(line.text)
      if (closesFenceMarker(fence, openFence)) openFence = null
      continue
    }
    inIndentedCode = startsIndentedCode
    if (inHtml || startsIndentedCode) continue
    if (lineIndex === 0 && line.text === '---') {
      inYaml = true
      continue
    }
    const fence = containerFenceMarkerInfo(line.text)
    if (fence) {
      openFence = fence
      continue
    }
    if (/^\s*\$\$\s*$/.test(line.text)) inMath = true
  }
  return null
}

function yamlClosingDelimiterInSelection(source: string, start: number, end: number) {
  if (start === end || rawContainerPasteKindAt(source, start) !== 'yaml') return null
  const lines = canonicalLines(source)
  const startLineIndex = canonicalLineIndexAt(lines, start)
  for (let index = startLineIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.text === '---' || line.text === '...') return end >= line.start ? line.text : null
  }
  return null
}

function protectRawContainerPasteText(kind: string | null, text: string) {
  if (!kind) return text
  return text.split('\n').map((line) => {
    if (kind === 'math') {
      const mathFence = /^(\s*)\$\$(\s*)$/.exec(line)
      if (mathFence) return `${mathFence[1]}\\$$${mathFence[2]}`
    }
    if (kind === 'yaml' && (line === '---' || line === '...')) return `\u200b${line}`
    return line
  }).join('\n')
}

function enclosingContainerFenceAt(source: string, sourceOffset: number) {
  const lines = canonicalLines(source)
  let openFence: ReturnType<typeof containerFenceMarkerInfo> = null
  let openIndex = -1
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]
    const fence = containerFenceMarkerInfo(line.text)
    if (openFence) {
      if (sourceOffset >= line.start && sourceOffset <= line.end) {
        let closeIndex = -1
        for (let scan = lineIndex; scan < lines.length; scan += 1) {
          if (closesFenceMarker(containerFenceMarkerInfo(lines[scan].text), openFence)) {
            closeIndex = scan
            break
          }
        }
        if (closeIndex >= 0) return { openFence, openIndex, closeIndex, lines }
        return null
      }
      if (closesFenceMarker(fence, openFence)) openFence = null
      continue
    }
    if (fence) {
      if (sourceOffset >= line.start && sourceOffset <= line.end) return null
      openFence = fence
      openIndex = lineIndex
    }
  }
  return null
}

function markdownPasteCaretOffset(text: string) {
  const pasteLines = text.split('\n')
  const finalFence = containerFenceMarkerInfo(pasteLines[pasteLines.length - 1] ?? '')
  if (!finalFence?.closing) return text.length
  const hasOpeningFence = pasteLines.slice(0, -1).some((line) => {
    const fence = containerFenceMarkerInfo(line)
    return Boolean(fence && fence.char === finalFence.char && !fence.closing)
  })
  if (!hasOpeningFence) return text.length
  return Math.max(0, text.length - (pasteLines[pasteLines.length - 1]?.length ?? 0) - 1)
}

function prepareFencePaste(source: string, start: number, end: number, text: string) {
  const enclosing = enclosingContainerFenceAt(source, start)
  if (!enclosing) return null
  const pasteLines = text.split('\n')
  let requiredLength = enclosing.openFence.length
  for (const line of pasteLines) {
    const fence = containerFenceMarkerInfo(line)
    if (fence?.closing && fence.char === enclosing.openFence.char && (fence.quoteDepth ?? 0) === (enclosing.openFence.quoteDepth ?? 0)) {
      requiredLength = Math.max(requiredLength, fence.length + 1)
    }
  }
  if (requiredLength === enclosing.openFence.length) return null
  const { lines, openIndex, closeIndex } = enclosing
  const openLine = lines[openIndex]
  const closeLine = lines[closeIndex]
  const closeFence = containerFenceMarkerInfo(closeLine.text)
  const openMarkerText = enclosing.openFence.rawMarker ?? enclosing.openFence.char.repeat(enclosing.openFence.length)
  const openMarkerIndex = openLine.text.indexOf(openMarkerText)
  const closeMarkerText = closeFence?.rawMarker ?? closeFence?.char.repeat(closeFence?.length ?? enclosing.openFence.length) ?? enclosing.openFence.char.repeat(enclosing.openFence.length)
  const closeMarkerIndex = closeLine.text.indexOf(closeMarkerText)
  const openMarkerStart = openLine.start + (openMarkerIndex >= 0 ? openMarkerIndex : enclosing.openFence.indent)
  const closeMarkerStart = closeLine.start + (closeMarkerIndex >= 0 ? closeMarkerIndex : (closeFence?.indent ?? enclosing.openFence.indent))
  const marker = enclosing.openFence.char.repeat(requiredLength)
  let adjusted = `${source.slice(0, closeMarkerStart)}${marker}${source.slice(closeMarkerStart + (closeFence?.length ?? enclosing.openFence.length))}`
  adjusted = `${adjusted.slice(0, openMarkerStart)}${marker}${adjusted.slice(openMarkerStart + enclosing.openFence.length)}`
  const delta = requiredLength - enclosing.openFence.length
  const insertionStart = start + delta
  const insertionEnd = end + delta
  const nextSource = `${adjusted.slice(0, insertionStart)}${text}${adjusted.slice(insertionEnd)}`
  return { source: nextSource, caret: insertionStart + text.length }
}

function splitPipeRowCells(line: string) {
  const pipes: number[] = []
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === '|' && !isOddBackslashEscaped(line, index)) pipes.push(index)
  }
  if (pipes.length < 2) return [line.trim()]
  const cells: string[] = []
  for (let index = 0; index < pipes.length - 1; index += 1) {
    cells.push(line.slice(pipes[index] + 1, pipes[index + 1]).trim())
  }
  return cells
}

function formatPipeRow(cells: string[]) {
  return `| ${cells.join(' | ')} |`
}

function tableGroupBounds(lines: CanonicalLine[], lineIndex: number) {
  let groupStart = lineIndex
  while (groupStart > 0 && isCanonicalTableLine(lines[groupStart - 1].text)) groupStart -= 1
  let groupEnd = lineIndex
  while (groupEnd + 1 < lines.length && isCanonicalTableLine(lines[groupEnd + 1].text)) groupEnd += 1
  return { groupStart, groupEnd }
}

function tableCellOffsetInValue(lines: CanonicalLine[], lineIndex: number, cellIndex: number, sourceOffset: number, value: string) {
  const ranges = tableCellRanges(lines[lineIndex].text)
  const range = ranges[Math.min(cellIndex, ranges.length - 1)]
  if (!range) return value.length
  return Math.max(0, Math.min(value.length, sourceOffset - (lines[lineIndex].start + range.start)))
}

function tableRowData(tableLines: string[], minimumColumnCount = 1) {
  const separatorIndex = tableLines.findIndex((line) => isCanonicalTableSeparator(line))
  if (separatorIndex < 0) return null
  const dataRowIndexes = tableLines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => !isCanonicalTableSeparator(line))
    .map(({ index }) => index)
  const rows = tableLines.map((line) => splitPipeRowCells(line))
  const columnCount = Math.max(minimumColumnCount, ...rows.map((cells) => cells.length))
  rows.forEach((cells) => {
    while (cells.length < columnCount) cells.push('')
  })
  return { separatorIndex, dataRowIndexes, rows, columnCount }
}

function rewriteAffectedTableRows(tableLines: string[], rows: string[][], dataRowIndexes: number[], affectedRows: Set<number>) {
  const nextLines = [...tableLines]
  for (const index of dataRowIndexes) {
    if (affectedRows.has(index)) nextLines[index] = formatPipeRow(rows[index])
  }
  return nextLines
}

function reconstructTableSelectionEnd(lines: CanonicalLine[], groupStart: number, groupEnd: number, endLineIndex: number, endColumn: number, endOffsetInCell: number) {
  const tableLines = lines.slice(groupStart, groupEnd + 1).map((line) => line.text)
  const data = tableRowData(tableLines)
  if (!data) return null
  const { dataRowIndexes, rows, columnCount } = data
  const endRowOrder = dataRowIndexes.indexOf(endLineIndex - groupStart)
  if (endRowOrder < 0) return null
  const affectedRows = new Set<number>()

  rows.forEach((cells, tableIndex) => {
    const rowOrder = dataRowIndexes.indexOf(tableIndex)
    if (rowOrder < 0 || rowOrder > endRowOrder) return
    affectedRows.add(tableIndex)
    for (let column = 0; column < columnCount; column += 1) {
      const value = cells[column] ?? ''
      if (rowOrder < endRowOrder || column < endColumn) cells[column] = ''
      else if (rowOrder === endRowOrder && column === endColumn) cells[column] = value.slice(endOffsetInCell)
    }
  })

  return rewriteAffectedTableRows(tableLines, rows, dataRowIndexes, affectedRows).join('\n')
}

function tableBoundaryAfter(text: string) {
  if (!text) return ''
  if (text.endsWith('\n\n')) return ''
  if (text.endsWith('\n')) return '\n'
  return '\n\n'
}

function separatorMarkerWithWidth(cell: string, width: number) {
  const trimmed = cell.trim()
  const left = trimmed.startsWith(':')
  const right = trimmed.endsWith(':')
  if (left && right) return `:${'-'.repeat(Math.max(1, width - 2))}:`
  if (left) return `:${'-'.repeat(Math.max(1, width - 1))}`
  if (right) return `${'-'.repeat(Math.max(1, width - 1))}:`
  return '-'.repeat(width)
}

function prettifyPipeTableLines(tableLines: string[]) {
  const rows = tableLines.map((line) => splitPipeRowCells(line))
  const columnCount = Math.max(...rows.map((cells) => cells.length))
  const widths = Array.from({ length: columnCount }, () => 4)
  rows.forEach((cells, rowIndex) => {
    if (isCanonicalTableSeparator(tableLines[rowIndex])) return
    for (let column = 0; column < columnCount; column += 1) {
      widths[column] = Math.max(widths[column], cells[column]?.length ?? 0)
    }
  })

  return tableLines.map((line, rowIndex) => {
    const cells = Array.from({ length: columnCount }, (_, column) => rows[rowIndex][column] ?? '')
    if (isCanonicalTableSeparator(line)) {
      return `| ${cells.map((cell, column) => separatorMarkerWithWidth(cell, widths[column])).join(' | ')} |`
    }
    return `| ${cells.map((cell, column) => cell.padEnd(widths[column], ' ')).join(' | ')} |`
  })
}

function tableMarkdownAt(source: string, sourceOffset: number, prettify = false) {
  const context = editableTableContextAt(source, sourceOffset)
  if (!context) return null
  const { lines } = context
  let groupStart = context.lineIndex
  while (groupStart > 0 && isCanonicalTableLine(lines[groupStart - 1].text)) groupStart -= 1
  let groupEnd = context.lineIndex
  while (groupEnd + 1 < lines.length && isCanonicalTableLine(lines[groupEnd + 1].text)) groupEnd += 1
  const tableLines = lines.slice(groupStart, groupEnd + 1).map((line) => line.text)
  return (prettify ? prettifyPipeTableLines(tableLines) : tableLines).join('\n')
}

function splitTableLikeClipboardRowCells(line: string) {
  let body = line.trim()
  if (body.startsWith('|')) body = body.slice(1)
  if (body.endsWith('|') && !isOddBackslashEscaped(body, body.length - 1)) body = body.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] === '|' && !isOddBackslashEscaped(body, index)) {
      cells.push(current.trim())
      current = ''
    } else {
      current += body[index]
    }
  }
  cells.push(current.trim())
  return cells
}

function tableLikeClipboardSeparatorCells(line: string) {
  const cells = splitTableLikeClipboardRowCells(line)
  return cells.length > 0 && cells.every((cell) => /^:?[=-]+:?$/.test(cell.replace(/\s+/g, ''))) ? cells : null
}

function markdownTableFirstRowCells(text: string) {
  const lines = text.split('\n')
  if (lines.length < 2) return null
  if (!lines.every((line) => line.trim().startsWith('|') && line.trim().endsWith('|'))) return null
  const cells = splitTableLikeClipboardRowCells(lines[0])
  if (cells.length <= 1 || !tableLikeClipboardSeparatorCells(lines[1])) return null
  return cells
}

function enclosingMathBlockAt(source: string, sourceOffset: number) {
  const lines = canonicalLines(source)
  const htmlLines = htmlBlockLineIndexesFromSources(lines.map((line) => line.text))
  let openFence: ReturnType<typeof containerFenceMarkerInfo> = null
  let inYaml = false
  let inMath = false
  let mathOpeningIndex = -1
  let inIndentedCode = false
  for (const [lineIndex, line] of lines.entries()) {
    const inHtml = htmlLines.has(lineIndex)
    const startsIndentedCode: boolean = /^(?: {4}|\t)/.test(line.text)
      && Boolean(line.text.trim())
      && !openFence
      && !inYaml
      && !inMath
      && (lineIndex === 0 || isMarkdownBlankLineText(lines[lineIndex - 1].text) || inIndentedCode)
    if (inMath) {
      if (/^\s*\$\$\s*$/.test(line.text)) {
        if (sourceOffset > lines[mathOpeningIndex].end && sourceOffset < line.start) {
          return { lines, openingIndex: mathOpeningIndex, closeIndex: lineIndex }
        }
        inMath = false
        mathOpeningIndex = -1
      }
      continue
    }
    if (inYaml) {
      if (lineIndex > 0 && (line.text === '---' || line.text === '...')) inYaml = false
      continue
    }
    if (openFence) {
      const fence = containerFenceMarkerInfo(line.text)
      if (closesFenceMarker(fence, openFence)) openFence = null
      continue
    }
    inIndentedCode = startsIndentedCode
    if (inHtml || startsIndentedCode) continue
    if (lineIndex === 0 && line.text === '---') {
      inYaml = true
      continue
    }
    const fence = containerFenceMarkerInfo(line.text)
    if (fence) {
      openFence = fence
      continue
    }
    if (/^\s*\$\$\s*$/.test(line.text)) {
      inMath = true
      mathOpeningIndex = lineIndex
    }
  }
  return null
}

function transformTableSelectionPasteAt(source: string, start: number, end: number, pasteText: string) {
  if (start === end || pasteText.includes('\n')) return null
  const context = editableTableContextAt(source, start)
  if (!context) return null
  const endContext = editableTableContextAt(source, end)
  if (endContext && endContext.lineIndex === context.lineIndex && endContext.cellIndex === context.cellIndex) return null

  const { lines } = context
  const { groupStart, groupEnd } = tableGroupBounds(lines, context.lineIndex)
  const endInsideTable = Boolean(endContext && endContext.lineIndex >= groupStart && endContext.lineIndex <= groupEnd)
  const endInDifferentTable = Boolean(endContext && !endInsideTable)

  const tableLines = lines.slice(groupStart, groupEnd + 1).map((line) => line.text)
  const data = tableRowData(tableLines, context.columnCount)
  if (!data) return null
  const { dataRowIndexes, rows, columnCount } = data
  const startRowOrder = dataRowIndexes.indexOf(context.lineIndex - groupStart)
  if (startRowOrder < 0) return null
  const endRowOrder = endInsideTable ? dataRowIndexes.indexOf((endContext?.lineIndex ?? 0) - groupStart) : Number.POSITIVE_INFINITY

  const startLineIndex = context.lineIndex
  const startColumn = context.cellIndex
  const endLineIndex = endContext?.lineIndex ?? -1
  const endColumn = endContext?.cellIndex ?? Number.POSITIVE_INFINITY
  const startOffsetInCell = tableCellOffsetInValue(lines, startLineIndex, startColumn, start, rows[startLineIndex - groupStart][startColumn] ?? '')
  const endOffsetInCell = endInsideTable && endContext
    ? tableCellOffsetInValue(lines, endLineIndex, endColumn, end, rows[endLineIndex - groupStart][endColumn] ?? '')
    : 0

  const affectedRows = new Set<number>()
  rows.forEach((cells, tableIndex) => {
    const rowOrder = dataRowIndexes.indexOf(tableIndex)
    if (rowOrder < 0) return
    const rowBeforeStart = rowOrder < startRowOrder
    const rowAfterEnd = endInsideTable && rowOrder > endRowOrder
    if (rowBeforeStart || rowAfterEnd) return
    affectedRows.add(tableIndex)
    for (let column = 0; column < columnCount; column += 1) {
      const beforeStart = rowOrder < startRowOrder || (rowOrder === startRowOrder && column < startColumn)
      const afterEnd = endInsideTable && (rowOrder > endRowOrder || (rowOrder === endRowOrder && column > endColumn))
      if (beforeStart || afterEnd) continue
      const value = cells[column] ?? ''
      if (rowOrder === startRowOrder && column === startColumn) {
        const sameCell = endInsideTable && endRowOrder === startRowOrder && endColumn === startColumn
        const suffix = sameCell ? value.slice(endOffsetInCell) : ''
        cells[column] = `${value.slice(0, startOffsetInCell)}${pasteText}${suffix}`
      } else if (endInsideTable && rowOrder === endRowOrder && column === endColumn) {
        cells[column] = value.slice(endOffsetInCell)
      } else {
        cells[column] = ''
      }
    }
  })

  const rewrittenTableLines = rewriteAffectedTableRows(tableLines, rows, dataRowIndexes, affectedRows)
  const targetLineIndex = dataRowIndexes[startRowOrder]
  let caretLineOffset = 0
  for (let index = 0; index < targetLineIndex; index += 1) caretLineOffset += rewrittenTableLines[index].length + 1
  const caretRanges = tableCellRanges(rewrittenTableLines[targetLineIndex])
  const caretCell = caretRanges[Math.min(startColumn, caretRanges.length - 1)]
  const tableStart = lines[groupStart].start
  const tableEnd = lines[groupEnd].end
  const replacement = rewrittenTableLines.join('\n')
  const caret = tableStart + caretLineOffset + (caretCell?.start ?? 0) + startOffsetInCell + pasteText.length

  if (endInDifferentTable && endContext) {
    const endBounds = tableGroupBounds(lines, endContext.lineIndex)
    const endCells = splitPipeRowCells(lines[endContext.lineIndex].text)
    const differentTableEndOffset = tableCellOffsetInValue(lines, endContext.lineIndex, endContext.cellIndex, end, endCells[endContext.cellIndex] ?? '')
    const secondReplacement = reconstructTableSelectionEnd(lines, endBounds.groupStart, endBounds.groupEnd, endContext.lineIndex, endContext.cellIndex, differentTableEndOffset)
    if (secondReplacement !== null) {
      const secondTableEnd = lines[endBounds.groupEnd].end
      return {
        source: `${source.slice(0, tableStart)}${replacement}\n\n${secondReplacement}${source.slice(secondTableEnd)}`,
        caret,
      }
    }
  }

  const suffixStart = endInsideTable ? tableEnd : Math.max(end, tableEnd)
  const suffix = source.slice(suffixStart)
  const suffixBoundary = !endInsideTable && suffix
    ? suffix.startsWith('\n\n') ? '' : suffix.startsWith('\n') ? '\n' : '\n\n'
    : ''
  const consumedFinalNewline = start !== end && end === source.length && source.endsWith('\n') && suffixStart >= source.length
  return {
    source: `${source.slice(0, tableStart)}${replacement}${consumedFinalNewline ? '\n' : ''}${suffixBoundary}${suffix}`,
    caret,
  }
}

function transformOutsideTableSelectionPasteAt(source: string, start: number, end: number, pasteText: string) {
  if (start === end || editableTableContextAt(source, start)) return null
  const endContext = editableTableContextAt(source, end)
  if (!endContext) return null
  const { lines } = endContext
  const { groupStart, groupEnd } = tableGroupBounds(lines, endContext.lineIndex)
  const endCells = splitPipeRowCells(lines[endContext.lineIndex].text)
  const endOffsetInCell = tableCellOffsetInValue(lines, endContext.lineIndex, endContext.cellIndex, end, endCells[endContext.cellIndex] ?? '')
  const tableReplacement = reconstructTableSelectionEnd(lines, groupStart, groupEnd, endContext.lineIndex, endContext.cellIndex, endOffsetInCell)
  if (tableReplacement === null) return null

  const beforeInsertion = `${source.slice(0, start)}${pasteText}`
  const boundary = tableBoundaryAfter(beforeInsertion)
  const tableEnd = lines[groupEnd].end
  return {
    source: `${beforeInsertion}${boundary}${tableReplacement}${source.slice(tableEnd)}`,
    caret: start + markdownPasteCaretOffset(pasteText),
  }
}

function distributeTablePasteAt(source: string, start: number, end: number, text: string) {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '')
  const markdownFirstRow = markdownTableFirstRowCells(normalized)
  const pasteRows = markdownFirstRow ? [markdownFirstRow] : normalized.split('\n').map((row) => row.split('\t'))
  if (!pasteRows.length || !pasteRows.some((row) => row.length > 1)) return null
  const isMarkdownTablePaste = Boolean(markdownFirstRow)

  const baseSource = `${source.slice(0, start)}${source.slice(end)}`
  const context = editableTableContextAt(baseSource, start)
  if (!context) return null
  const { lines } = context
  let groupStart = context.lineIndex
  while (groupStart > 0 && isCanonicalTableLine(lines[groupStart - 1].text)) groupStart -= 1
  let groupEnd = context.lineIndex
  while (groupEnd + 1 < lines.length && isCanonicalTableLine(lines[groupEnd + 1].text)) groupEnd += 1

  const tableLines = lines.slice(groupStart, groupEnd + 1).map((line) => line.text)
  const separatorIndex = tableLines.findIndex((line) => isCanonicalTableSeparator(line))
  if (separatorIndex < 0) return null
  const dataRowIndexes = tableLines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => !isCanonicalTableSeparator(line))
    .map(({ index }) => index)
  const startTableIndex = context.lineIndex - groupStart
  const startRowOrder = dataRowIndexes.indexOf(startTableIndex)
  if (startRowOrder < 0) return null

  const rows = tableLines.map((line) => splitPipeRowCells(line))
  let columnCount = Math.max(...rows.map((cells) => cells.length), context.cells.length)
  for (const cells of rows) {
    while (cells.length < columnCount) cells.push('')
  }

  const pasteWidth = Math.max(...pasteRows.map((row) => row.length))
  const requiredColumns = context.cellIndex + pasteWidth
  while (!isMarkdownTablePaste && columnCount < requiredColumns) {
    for (let index = 0; index < rows.length; index += 1) {
      rows[index].push(index === separatorIndex ? '---' : '')
    }
    columnCount += 1
  }

  const requiredRows = startRowOrder + pasteRows.length
  while (!isMarkdownTablePaste && dataRowIndexes.length < requiredRows) {
    const insertionIndex = dataRowIndexes[dataRowIndexes.length - 1] + 1
    const blankRow = formatPipeRow(Array.from({ length: columnCount }, () => ''))
    tableLines.splice(insertionIndex, 0, blankRow)
    rows.splice(insertionIndex, 0, Array.from({ length: columnCount }, () => ''))
    dataRowIndexes.push(insertionIndex)
  }

  const affectedLineIndexes = new Set<number>()
  pasteRows.forEach((pasteRow, rowOffset) => {
    const targetRowOrder = startRowOrder + rowOffset
    const targetLineIndex = dataRowIndexes[targetRowOrder]
    if (targetLineIndex === undefined) return
    affectedLineIndexes.add(targetLineIndex)
    if (isMarkdownTablePaste && rowOffset === 0) {
      for (let column = context.cellIndex + pasteRow.length; column < columnCount; column += 1) rows[targetLineIndex][column] = ''
    }
    pasteRow.forEach((cell, columnOffset) => {
      const targetColumn = context.cellIndex + columnOffset
      if (targetColumn >= columnCount) return
      if (isMarkdownTablePaste && rowOffset === 0 && columnOffset === 0) {
        const lineIndex = dataRowIndexes[targetRowOrder]
        const canonicalLine = lines[groupStart + lineIndex]
        const ranges = tableCellRanges(tableLines[lineIndex])
        const range = ranges[Math.min(targetColumn, ranges.length - 1)]
        const existing = rows[targetLineIndex][targetColumn] ?? ''
        const relativeCaret = range
          ? Math.max(0, Math.min(existing.length, start - (canonicalLine.start + range.start)))
          : existing.length
        let insertion = cell
        if (relativeCaret > 0 && existing[relativeCaret - 1] && !/\s/.test(existing[relativeCaret - 1])) insertion = ` ${insertion}`
        if (relativeCaret < existing.length && existing[relativeCaret] && !/\s/.test(existing[relativeCaret])) insertion = `${insertion} `
        rows[targetLineIndex][targetColumn] = `${existing.slice(0, relativeCaret)}${insertion}${existing.slice(relativeCaret)}`
        return
      }
      rows[targetLineIndex][targetColumn] = cell
    })
  })

  for (let index = 0; index < tableLines.length; index += 1) {
    if (isMarkdownTablePaste && !affectedLineIndexes.has(index)) continue
    tableLines[index] = formatPipeRow(rows[index])
  }

  const targetRowOrder = Math.min(startRowOrder + pasteRows.length - 1, dataRowIndexes.length - 1)
  const targetColumn = Math.min(context.cellIndex + pasteRows[pasteRows.length - 1].length - 1, columnCount - 1)
  const targetLineIndex = dataRowIndexes[targetRowOrder]
  let caretLineOffset = 0
  for (let index = 0; index < targetLineIndex; index += 1) caretLineOffset += tableLines[index].length + 1
  const caretRanges = tableCellRanges(tableLines[targetLineIndex])
  const caretCell = caretRanges[Math.min(targetColumn, caretRanges.length - 1)]
  const tableStart = lines[groupStart].start
  const tableEnd = lines[groupEnd].end
  const replacement = tableLines.join('\n')
  return {
    source: `${baseSource.slice(0, tableStart)}${replacement}${baseSource.slice(tableEnd)}`,
    caret: tableStart + caretLineOffset + (caretCell?.end ?? 0),
  }
}

type TableCommand = 'row-up' | 'row-down' | 'column-left' | 'column-right' | 'row-insert' | 'row-delete' | 'column-insert' | 'column-delete' | 'align-left' | 'align-center' | 'align-right' | 'prettify' | 'table-delete'

function transformTableAt(source: string, sourceOffset: number, command: TableCommand) {
  const context = editableTableContextAt(source, sourceOffset)
  if (!context) return null
  const { lines } = context
  const rowOrder = context.rowIndexes.indexOf(context.lineIndex)
  const targetColumn = command === 'column-left' ? context.cellIndex - 1 : command === 'column-right' ? context.cellIndex + 1 : context.cellIndex
  if ((command === 'column-left' || command === 'column-right') && (targetColumn < 0 || targetColumn >= context.cells.length)) return null
  if ((command === 'row-up' || command === 'row-down') && rowOrder <= 0) return null
  if (command === 'row-down' && rowOrder >= context.rowIndexes.length - 1) return null

  const groupStart = context.rowIndexes[0] === undefined ? context.lineIndex : (() => {
    let index = context.lineIndex
    while (index > 0 && isCanonicalTableLine(lines[index - 1].text)) index -= 1
    return index
  })()
  let groupEnd = context.lineIndex
  while (groupEnd + 1 < lines.length && isCanonicalTableLine(lines[groupEnd + 1].text)) groupEnd += 1

  const tableLines = lines.slice(groupStart, groupEnd + 1).map((line) => line.text)
  const separatorIndex = tableLines.findIndex((line) => isCanonicalTableSeparator(line))
  if (command === 'table-delete') {
    const start = lines[groupStart].start
    const end = lines[groupEnd].end
    let deleteEnd = end
    while (deleteEnd < source.length && source[deleteEnd] === '\n' && deleteEnd - end < 2) deleteEnd += 1
    return { start, end: deleteEnd, text: '', caret: start }
  }

  if (command === 'prettify') {
    const prettified = prettifyPipeTableLines(tableLines)
    tableLines.splice(0, tableLines.length, ...prettified)
  } else if (command === 'row-up' || command === 'row-down') {
    const targetOrder = rowOrder + (command === 'row-up' ? -1 : 1)
    const currentTableIndex = context.lineIndex - groupStart
    const targetTableIndex = context.rowIndexes[targetOrder] - groupStart
    ;[tableLines[currentTableIndex], tableLines[targetTableIndex]] = [tableLines[targetTableIndex], tableLines[currentTableIndex]]
  } else if (command === 'row-insert') {
    if (rowOrder <= 0) return null
    const blank = formatPipeRow(Array.from({ length: context.cells.length }, () => ''))
    tableLines.splice(context.lineIndex - groupStart + 1, 0, blank)
  } else if (command === 'row-delete') {
    if (rowOrder <= 0 || context.rowIndexes.length <= 2) return null
    tableLines.splice(context.lineIndex - groupStart, 1)
  } else if (command === 'column-insert' || command === 'column-delete') {
    if (command === 'column-delete' && context.cells.length <= 1) return null
    for (let index = 0; index < tableLines.length; index += 1) {
      const cells = splitPipeRowCells(tableLines[index])
      while (cells.length < context.cells.length) cells.push('')
      if (command === 'column-insert') cells.splice(context.cellIndex + 1, 0, index === separatorIndex ? '---' : '')
      else cells.splice(context.cellIndex, 1)
      tableLines[index] = formatPipeRow(cells)
    }
  } else if (command.startsWith('align-')) {
    if (separatorIndex < 0) return null
    const cells = splitPipeRowCells(tableLines[separatorIndex])
    while (cells.length < context.cells.length) cells.push('---')
    cells[context.cellIndex] = command === 'align-left' ? ':---' : command === 'align-center' ? ':---:' : '---:'
    tableLines[separatorIndex] = formatPipeRow(cells)
  } else {
    for (let index = 0; index < tableLines.length; index += 1) {
      const cells = splitPipeRowCells(tableLines[index])
      while (cells.length < context.cells.length) cells.push('')
      ;[cells[context.cellIndex], cells[targetColumn]] = [cells[targetColumn], cells[context.cellIndex]]
      tableLines[index] = formatPipeRow(cells)
    }
  }

  const replacement = tableLines.join('\n')
  const start = lines[groupStart].start
  const end = lines[groupEnd].end
  const caretRowLineIndex = command === 'row-up'
    ? context.rowIndexes[rowOrder - 1] - groupStart
    : command === 'row-down'
      ? context.rowIndexes[rowOrder + 1] - groupStart
      : context.lineIndex - groupStart
  let caretLineOffset = 0
  for (let index = 0; index < caretRowLineIndex; index += 1) caretLineOffset += tableLines[index].length + 1
  const caretRanges = tableCellRanges(tableLines[caretRowLineIndex])
  const caretCell = caretRanges[Math.min(targetColumn, caretRanges.length - 1)]
  return { start, end, text: replacement, caret: start + caretLineOffset + caretCell.start }
}

function createCanonicalTypingPlugin(
  getSource: () => string,
  setSource: (source: string) => void,
  parseDocument: (source: string) => ProseMirrorNode = spikeDocumentFromMarkdown,
  markTransientStrikeTemplate: (source: string, offset: number) => void = () => {},
  setCompositionActive: (active: boolean) => void = () => {},
) {
  let lastCanonicalReplaceBeforeSource = ''
  let preserveTransientTemplateForNextEdit = false
  const registerTransientTemplateEdit = (source: string, offset: number) => {
    preserveTransientTemplateForNextEdit = true
    markTransientStrikeTemplate(source, offset)
  }
  const replaceCanonicalRange = (view: EditorView, start: number, end: number, text: string, caretOverride?: number, closeHistoryBefore = false) => {
    const source = getSource()
    lastCanonicalReplaceBeforeSource = source
    const preserveTransientTemplate = preserveTransientTemplateForNextEdit
    preserveTransientTemplateForNextEdit = false
    if (!preserveTransientTemplate) mapTransientStrikeTemplateOffsets(start, end, text.length)
    const nextSource = `${source.slice(0, start)}${text}${source.slice(end)}`
    setSource(nextSource)

    const nextDoc = parseDocument(nextSource)
    const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content)
    tr.setMeta('canonical-input', true)
    if (preserveTransientTemplate) tr.setMeta('transient-strike-template', true)
    if (closeHistoryBefore) closeHistory(tr)
    const caret = positionFromSourceOffset(tr.doc, caretOverride ?? start + text.length)
    tr.setSelection(TextSelection.create(tr.doc, Math.max(1, Math.min(caret, tr.doc.content.size - 1))))
    view.dispatch(tr)
  }

  const selectCanonicalRange = (view: EditorView, start: number, end: number) => {
    const from = positionFromSourceOffset(view.state.doc, start)
    const to = positionFromSourceOffset(view.state.doc, end)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)).scrollIntoView())
  }

  const formattingHistoryEvents: Array<{ beforeSource: string, afterSource: string, from: number, to: number }> = []
  let formattingHistoryCursor = 0
  const rememberFormattingRedo = (_view: EditorView, from: number, to: number) => {
    formattingHistoryEvents.length = formattingHistoryCursor
    formattingHistoryEvents.push({ beforeSource: lastCanonicalReplaceBeforeSource, afterSource: getSource(), from, to })
    formattingHistoryCursor = formattingHistoryEvents.length
    if (formattingHistoryEvents.length > 100) {
      formattingHistoryEvents.shift()
      formattingHistoryCursor = Math.max(0, formattingHistoryCursor - 1)
    }
  }
  const closeFormattingHistory = (view: EditorView) => {
    view.dispatch(closeHistory(view.state.tr))
  }

  const undoTrackingFormattingHistory = (view: EditorView) => {
    const beforeSource = getSource()
    return undo(view.state, (tr) => {
      clearTransientStrikeTemplates()
      const serialized = serializeSpikeDocument(tr.doc)
      const index = formattingHistoryCursor - 1
      const record = formattingHistoryEvents[index]
      if (record?.afterSource === beforeSource && record.beforeSource === serialized) {
        formattingHistoryCursor = index
      }
      view.dispatch(tr)
    })
  }

  const redoPreservingFormattingSelection = (view: EditorView) => {
    const beforeSource = getSource()
    return redo(view.state, (tr) => {
      clearTransientStrikeTemplates()
      const serialized = serializeSpikeDocument(tr.doc)
      const record = formattingHistoryEvents[formattingHistoryCursor]
      if (record?.beforeSource === beforeSource && record.afterSource === serialized) {
        const from = positionFromSourceOffset(tr.doc, record.from)
        const to = positionFromSourceOffset(tr.doc, record.to)
        const maxPosition = Math.max(1, tr.doc.content.size - 1)
        tr.setSelection(TextSelection.create(
          tr.doc,
          Math.max(1, Math.min(from, maxPosition)),
          Math.max(1, Math.min(to, maxPosition)),
        ))
        formattingHistoryCursor += 1
      }
      view.dispatch(tr)
    })
  }

  // Tokenized DOM updates can make Chrome drop the browser-side composition before commit.
  let compositionSnapshot: { source: string, from: number, to: number, text: string } | null = null

  const refreshAfterComposition = (view: EditorView, expectedCompositionSource?: string, expectedCaret?: number) => {
    window.setTimeout(() => {
      if (view.isDestroyed || view.composing) return
      const source = getSource()
      const targetSource = expectedCompositionSource ?? source
      const reparsed = parseDocument(targetSource)
      if (source === targetSource
        && tokenizedStructureFingerprint(targetSource) === documentStructureFingerprint(view.state.doc)
        && documentIndentedCodeFingerprint(reparsed) === documentIndentedCodeFingerprint(view.state.doc)
        && documentBlockShapeFingerprint(reparsed) === documentBlockShapeFingerprint(view.state.doc)) return
      if (source !== targetSource) setSource(targetSource)
      const caret = expectedCaret ?? sourceOffsetFromPosition(view.state.doc, view.state.selection.from)
      const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, reparsed.content)
      tr.setMeta('canonical-input', true)
      tr.setMeta('ime-composition-refresh', true)
      const position = positionFromSourceOffset(tr.doc, caret)
      tr.setSelection(TextSelection.create(tr.doc, Math.max(1, Math.min(position, tr.doc.content.size - 1))))
      view.dispatch(tr)
    }, 0)
  }

  return new Plugin({
    props: {
      handleDOMEvents: {
        compositionstart(view) {
          setCompositionActive(true)
          const source = getSource()
          compositionSnapshot = {
            source,
            from: Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from))),
            to: Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to))),
            text: '',
          }
          return false
        },
        compositionupdate(_view, event) {
          if (compositionSnapshot) compositionSnapshot.text = event.data ?? compositionSnapshot.text
          return false
        },
        compositionend(view, event) {
          setCompositionActive(false)
          const snapshot = compositionSnapshot
          compositionSnapshot = null
          if (!snapshot) {
            refreshAfterComposition(view)
            return false
          }
          const committed = event.data ?? snapshot.text
          const expectedSource = `${snapshot.source.slice(0, snapshot.from)}${committed}${snapshot.source.slice(snapshot.to)}`
          refreshAfterComposition(view, expectedSource, snapshot.from + committed.length)
          return false
        },
      },
      handleTextInput(view, from, to, text) {
        if (view.composing) return false
        const source = getSource()
        if (compositionSnapshot) {
          const snapshot = compositionSnapshot
          compositionSnapshot = null
          const preeditEnd = snapshot.from + snapshot.text.length
          const end = source.slice(snapshot.from, preeditEnd) === snapshot.text ? preeditEnd : snapshot.from
          replaceCanonicalRange(view, snapshot.from, end, text)
          return true
        }
        const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, from)))
        const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, to)))
        const parentBlock = view.state.selection.$from.parent
        const inRawTextBlock = parentBlock.attrs.kind === 'code-line' || parentBlock.attrs.kind === 'math-line' || parentBlock.attrs.kind === 'yaml-line'
        const inInlineOpaqueContent = inlineOpaqueContentTypeAt(source, start) !== null
        if (!inRawTextBlock && !inInlineOpaqueContent && (text === '[' || text === '(')) {
          const closer = text === '[' ? ']' : ')'
          if (start !== end) {
            const selected = source.slice(start, end)
            replaceCanonicalRange(view, start, end, `${text}${selected}${closer}`)
            selectCanonicalRange(view, start + 1, start + 1 + selected.length)
            return true
          }
          const next = source[start] ?? ''
          if (!next || /[\s)\]]/.test(next) || isInlineOpaqueClosingAt(source, start)) {
            replaceCanonicalRange(view, start, end, `${text}${closer}`, start + 1)
            return true
          }
        }
        if (!inRawTextBlock && !inInlineOpaqueContent && start === end && (text === ']' || text === ')') && source[start] === text) {
          replaceCanonicalRange(view, start, start + 1, text, start + 1)
          return true
        }
        const tableContext = editableTableContextAt(source, start)
        const inputText = tableContext && !text.includes('\n') && text.includes('|')
          ? escapeUnescapedPipes(text)
          : text

        if (start === end && view.state.selection.$from.parent.type.name === 'tableCell' && view.state.selection.$from.parent.attrs.virtual) {
          const targetCellIndex = view.state.selection.$from.parent.attrs.cellIndex
          const lines = canonicalLines(source)
          const lineIndex = canonicalLineIndexAt(lines, start)
          const line = lines[lineIndex]
          if (line && isCanonicalTableLine(line.text)) {
            const actualCellCount = tableCellRanges(line.text).length
            if (targetCellIndex >= actualCellCount) {
              const missingBefore = targetCellIndex - actualCellCount
              const prefixCells = '  |'.repeat(missingBefore)
              const inserted = `${prefixCells} ${inputText} |`
              const caret = line.end + prefixCells.length + 1 + inputText.length
              replaceCanonicalRange(view, line.end, line.end, inserted, caret, true)
              return true
            }
          }
        }

        const nextSource = `${source.slice(0, start)}${inputText}${source.slice(end)}`

        let hasInlineStructure = false
        const parent = view.state.selection.$from.parent
        parent.forEach((node) => {
          if (node.type.name === 'mdSyntax' || node.marks.length) hasInlineStructure = true
        })
        const lineStart = nextSource.lastIndexOf('\n', Math.max(0, start + text.length - 1)) + 1
        const lineEnd = nextSource.indexOf('\n', lineStart)
        const editedLine = nextSource.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
        const createsImmediateBlock = /^ {0,}(?:[-+*]|\d{1,9}[.)]|>)[\t ]/.test(editedLine)
          || /^ {0,}[-+*][\t ]+\[[ xX]\][\t ]/.test(editedLine)
        const startsLineAfterNewline = start > 0 && source[start - 1] === '\n'
        const referenceDefinitionEdited = /^ {0,3}\[(?!\^)[^\]]+\]:/.test(editedLine)
        const autolinkEdited = /(?:https?:\/\/|www\.|\S+@\S+\.\S{2,})/i.test(editedLine)
        const needsTokenRebuild = /[`*_[\]()~]/.test(inputText) || inputText.includes('\n') || inputText.includes('|') || inputText.includes('\\') || createsImmediateBlock || startsLineAfterNewline || referenceDefinitionEdited || autolinkEdited

        if (!hasInlineStructure && !needsTokenRebuild) {
          mapTransientStrikeTemplateOffsets(start, end, inputText.length)
          setSource(nextSource)
          const tr = view.state.tr.insertText(inputText, from, to)
          tr.setMeta('canonical-input', true)
          if (start > 0 && source[start - 1] === '\n') closeHistory(tr)
          view.dispatch(tr)
          return true
        }

        replaceCanonicalRange(view, start, end, inputText, undefined, start > 0 && source[start - 1] === '\n')
        return true
      },
      handlePaste(view, event) {
        const imageFile = Array.from(event.clipboardData?.files ?? []).find((file) => file.type.startsWith('image/'))
        if (imageFile) {
          const { src, alt } = registerImageFile(imageFile)
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          replaceCanonicalRange(view, start, end, `![${alt}](${src})`)
          return true
        }
        const text = event.clipboardData?.getData('text/plain')
        if (!text) return false
        const source = getSource()
        const selectionFrom = view.state.selection.from
        const selectionTo = view.state.selection.to
        const selectsEntireDocument = selectionFrom !== selectionTo
          && selectionFrom <= 1
          && selectionTo >= view.state.doc.content.size - 1
        let start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, selectionFrom)))
        let end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, selectionTo)))
        if (selectsEntireDocument) {
          start = 0
          end = source.length
        }
        const enclosingFence = start !== end ? enclosingContainerFenceAt(source, start) : null
        if (enclosingFence && end > enclosingFence.lines[enclosingFence.closeIndex].start) end = enclosingFence.lines[enclosingFence.closeIndex].start - 1
        const enclosingMath = start !== end ? enclosingMathBlockAt(source, start) : null
        if (enclosingMath && end > enclosingMath.lines[enclosingMath.closeIndex].start) end = enclosingMath.lines[enclosingMath.closeIndex].start - 1
        const pastePreservesTrailingNewlines = isOffsetInsideRawTextBlock(source, start)
        const normalizedText = normalizePastedPlainText(text, !pastePreservesTrailingNewlines)
        const tableContext = selectsEntireDocument ? null : editableTableContextAt(source, start)
        let pasteText = normalizedText
        if (tableContext) pasteText = tableCellPasteText(normalizedText)
        else {
          pasteText = quotePasteText(source, start, pasteText)
          pasteText = listPasteText(source, start, pasteText)
          pasteText = indentedFencePasteText(source, start, pasteText)
          pasteText = protectRawContainerPasteText(rawContainerPasteKindAt(source, start), pasteText)
        }
        const fencePaste = tableContext ? null : prepareFencePaste(source, start, end, pasteText)
        if (fencePaste) {
          replaceCanonicalRange(view, 0, source.length, fencePaste.source, fencePaste.caret)
          return true
        }
        const tableSelectionPaste = tableContext && !markdownTableFirstRowCells(normalizedText)
          ? transformTableSelectionPasteAt(source, start, end, pasteText)
          : null
        if (tableSelectionPaste) {
          replaceCanonicalRange(view, 0, source.length, tableSelectionPaste.source, tableSelectionPaste.caret)
          return true
        }
        const outsideTableSelectionPaste = tableContext ? null : transformOutsideTableSelectionPasteAt(source, start, end, pasteText)
        if (outsideTableSelectionPaste) {
          replaceCanonicalRange(view, 0, source.length, outsideTableSelectionPaste.source, outsideTableSelectionPaste.caret)
          return true
        }
        const tablePaste = tableContext ? distributeTablePasteAt(source, start, end, normalizedText) : null
        if (tablePaste) {
          replaceCanonicalRange(view, 0, source.length, tablePaste.source, tablePaste.caret)
          return true
        }
        const yamlClosing = yamlClosingDelimiterInSelection(source, start, end)
        const structuralSuffix = `${yamlClosing ? `\n${yamlClosing}` : ''}${start !== end && end === source.length && source.endsWith('\n') ? '\n' : ''}`
        replaceCanonicalRange(view, start, end, `${pasteText}${structuralSuffix}`, start + markdownPasteCaretOffset(pasteText))
        return true
      },
      handleDrop(view, event) {
        const imageFile = Array.from(event.dataTransfer?.files ?? []).find((file) => file.type.startsWith('image/'))
        if (!imageFile) return false
        event.preventDefault()
        const { src, alt } = registerImageFile(imageFile)
        const source = getSource()
        const coordinates = view.posAtCoords({ left: event.clientX, top: event.clientY })
        const start = coordinates
          ? Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, coordinates.pos)))
          : source.length
        replaceCanonicalRange(view, start, start, `![${alt}](${src})`)
        return true
      },
      handleKeyDown(view, event) {
        if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z') {
          return redoPreservingFormattingSelection(view)
        }
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z') {
          return undoTrackingFormattingHistory(view)
        }
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'y') {
          return redoPreservingFormattingSelection(view)
        }
        const inlineCodeShortcut = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key === '`'
        const strikeShortcut = event.ctrlKey && !event.metaKey && !event.altKey && event.shiftKey && (event.key === '`' || event.key === '~')
        const underlineShortcut = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'u'
        const clearFormattingShortcut = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === '\\'
        const formattingKey = ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && ['b', 'i', 'k', 'u', '`'].includes(event.key.toLowerCase())) || strikeShortcut || clearFormattingShortcut
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
          event.preventDefault()
          event.stopPropagation()
        }
        if (formattingKey) {
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          const rawKinds = new Set(['code-line', 'math-line', 'yaml-line'])
          const crossesBlocks = !view.state.selection.empty
            && formattingSelectionCrossesBlocks(view.state.doc, source, view.state.selection.from, view.state.selection.to, start, end)
          const inlineOpaque = (marks: readonly unknown[]) => marks.some((mark) => {
            const type = (mark as { type?: { name?: string } }).type?.name
            return type === 'inlineCode' || type === 'mathInline'
          })
          if (rawKinds.has(view.state.selection.$from.parent.attrs.kind)
            || rawKinds.has(view.state.selection.$to.parent.attrs.kind)
            || isOffsetInsideRawTextBlock(source, start)
            || isOffsetInsideRawTextBlock(source, end)
            || (!inlineCodeShortcut && !clearFormattingShortcut && inlineOpaque(view.state.selection.$from.marks()))
            || (!inlineCodeShortcut && !clearFormattingShortcut && inlineOpaque(view.state.selection.$to.marks()))
            || (!inlineCodeShortcut && !clearFormattingShortcut && isOffsetInsideInlineOpaque(source, start))
            || (!inlineCodeShortcut && !clearFormattingShortcut && isOffsetInsideInlineOpaque(source, end))
            || crossesBlocks) return true
        }
        if (clearFormattingShortcut) {
          event.preventDefault()
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          if (start === end) return true
          const cleared = clearableInlineFormattingRange(source, start, end)
          if (!cleared) return true
          replaceCanonicalRange(view, cleared.start, cleared.end, cleared.text, cleared.contentStart, true)
          selectCanonicalRange(view, cleared.contentStart, cleared.contentEnd)
          rememberFormattingRedo(view, cleared.contentStart, cleared.contentEnd)
          closeFormattingHistory(view)
          return true
        }
        if (underlineShortcut) {
          event.preventDefault()
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          const selected = source.slice(start, end)
          if (!selected) {
            replaceCanonicalRange(view, start, end, '<u></u>', start + 3, true)
            selectCanonicalRange(view, start + 3, start + 3)
            rememberFormattingRedo(view, start + 3, start + 3)
            closeFormattingHistory(view)
            return true
          }
          const hasUnderlineMark = selectionRangeHasMark(view.state.doc, view.state.selection.from, view.state.selection.to, 'underline')
          if (hasUnderlineMark && source.slice(Math.max(0, start - 3), start) === '<u>' && source.slice(end, end + 4) === '</u>') {
            const contentStart = start - 3
            replaceCanonicalRange(view, start - 3, end + 4, selected, contentStart, true)
            selectCanonicalRange(view, contentStart, contentStart + selected.length)
            rememberFormattingRedo(view, contentStart, contentStart + selected.length)
          } else {
            replaceCanonicalRange(view, start, end, `<u>${selected}</u>`, start + 3, true)
            selectCanonicalRange(view, start + 3, start + 3 + selected.length)
            rememberFormattingRedo(view, start + 3, start + 3 + selected.length)
          }
          closeFormattingHistory(view)
          return true
        }
        if (inlineCodeShortcut) {
          event.preventDefault()
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          const selected = source.slice(start, end)
          if (!selected) {
            if (replacementWouldCreateFence(source, start, end, '``')) return true
            replaceCanonicalRange(view, start, end, '``', start + 1, true)
            selectCanonicalRange(view, start + 1, start + 1)
            rememberFormattingRedo(view, start + 1, start + 1)
            closeFormattingHistory(view)
            return true
          }
          const hasMathInline = (marks: readonly unknown[]) => marks.some((mark) => (mark as { type?: { name?: string } }).type?.name === 'mathInline')
          if (hasMathInline(view.state.selection.$from.marks())
            || hasMathInline(view.state.selection.$to.marks())
            || inlineOpaqueTypeAt(source, start) === 'mathInline'
            || inlineOpaqueTypeAt(source, end) === 'mathInline') return true
          const hasInlineCodeMark = selectionRangeHasMark(view.state.doc, view.state.selection.from, view.state.selection.to, 'inlineCode')
          const beforeBoundary = /(`+)( ?)$/.exec(source.slice(0, start))
          const afterBoundary = /^( ?)(`+)/.exec(source.slice(end))
          const beforeTicks = beforeBoundary?.[1].length ?? 0
          const afterTicks = afterBoundary?.[2].length ?? 0
          const beforeSpace = beforeBoundary?.[2] ? 1 : 0
          const afterSpace = afterBoundary?.[1] ? 1 : 0
          if (hasInlineCodeMark && beforeTicks > 0 && beforeTicks === afterTicks && beforeSpace === afterSpace) {
            const unwrappedStart = start - beforeTicks - beforeSpace
            replaceCanonicalRange(view, unwrappedStart, end + afterTicks + afterSpace, selected, unwrappedStart, true)
            selectCanonicalRange(view, unwrappedStart, unwrappedStart + selected.length)
            rememberFormattingRedo(view, unwrappedStart, unwrappedStart + selected.length)
          } else {
            const longestTickRun = selected.match(/`+/g)?.reduce((longest, run) => Math.max(longest, run.length), 0) ?? 0
            const delimiter = '`'.repeat(longestTickRun + 1)
            const needsBoundarySpaces = selected.startsWith('`') || selected.endsWith('`')
            const wrapped = needsBoundarySpaces ? `${delimiter} ${selected} ${delimiter}` : `${delimiter}${selected}${delimiter}`
            const contentStart = start + delimiter.length + (needsBoundarySpaces ? 1 : 0)
            replaceCanonicalRange(view, start, end, wrapped, contentStart, true)
            selectCanonicalRange(view, contentStart, contentStart + selected.length)
            rememberFormattingRedo(view, contentStart, contentStart + selected.length)
          }
          closeFormattingHistory(view)
          return true
        }
        if (strikeShortcut) {
          event.preventDefault()
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          const selected = source.slice(start, end)
          if (!selected) {
            registerTransientTemplateEdit(`${source.slice(0, start)}~~~~${source.slice(end)}`, start)
            replaceCanonicalRange(view, start, end, '~~~~', start + 2, true)
            selectCanonicalRange(view, start + 2, start + 2)
            rememberFormattingRedo(view, start + 2, start + 2)
            closeFormattingHistory(view)
            return true
          }
          const hasStrikethroughMark = selectionRangeHasMark(view.state.doc, view.state.selection.from, view.state.selection.to, 'strikethrough')
          if (hasStrikethroughMark && isStrikethroughDelimiterPair(source, start, end)) {
            const contentStart = start - 2
            replaceCanonicalRange(view, start - 2, end + 2, selected, contentStart, true)
            selectCanonicalRange(view, contentStart, contentStart + selected.length)
            rememberFormattingRedo(view, contentStart, contentStart + selected.length)
          } else if (hasStrikethroughMark) {
            const merged = mergeableStrikethroughRange(source, start, end)
            if (!merged) return true
            replaceCanonicalRange(view, merged.start, merged.end, merged.text, merged.contentStart, true)
            selectCanonicalRange(view, merged.contentStart, merged.contentEnd)
            rememberFormattingRedo(view, merged.contentStart, merged.contentEnd)
          } else {
            replaceCanonicalRange(view, start, end, `~~${selected}~~`, start + 2, true)
            selectCanonicalRange(view, start + 2, start + 2 + selected.length)
            rememberFormattingRedo(view, start + 2, start + 2 + selected.length)
          }
          closeFormattingHistory(view)
          return true
        }
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && /^[1-6]$/.test(event.key)) {
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          const replacement = headingShortcutReplacement(source, start, end, Number(event.key))
          if (!replacement) return true
          replaceCanonicalRange(view, replacement.start, replacement.end, replacement.text, replacement.caret, true)
          closeFormattingHistory(view)
          return true
        }
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
          event.preventDefault()
          event.stopPropagation()
          const sourceAtInvoke = getSource()
          const startAtInvoke = Math.max(0, Math.min(sourceAtInvoke.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const endAtInvoke = Math.max(startAtInvoke, Math.min(sourceAtInvoke.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          const selectedAtInvoke = sourceAtInvoke.slice(startAtInvoke, endAtInvoke)
          void navigator.clipboard.readText().catch(() => '').then((clipboardText) => {
            const currentSource = getSource()
            if (currentSource !== sourceAtInvoke || view.dom.closest('.projection.hidden')) return
            const start = startAtInvoke
            const end = endAtInvoke
            const selected = selectedAtInvoke
            const clipboard = clipboardText.trim()
            const destination = /^[a-z][a-z0-9+.-]*:\S+$/i.test(clipboard) ? clipboard : ''
            replaceCanonicalRange(view, start, end, `[${selected}](${destination})`, start + 1, true)
            selectCanonicalRange(view, start + 1, start + 1 + selected.length)
            rememberFormattingRedo(view, start + 1, start + 1 + selected.length)
            closeFormattingHistory(view)
            view.focus()
          })
          return true
        }
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b') {
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          if (view.state.selection.empty) {
            if (emptyFormattingWouldCreateThematicBreak(source, start, '****', true)) return true
            replaceCanonicalRange(view, start, end, '****', start + 2, true)
            selectCanonicalRange(view, start + 2, start + 2)
            rememberFormattingRedo(view, start + 2, start + 2)
            closeFormattingHistory(view)
            return true
          }
          {
            const selected = source.slice(start, end)
            if (!selected) return false
            const starStrongWrapped = isStrongDelimiterPair(source, start, end, '**')
            const underscoreStrongWrapped = isStrongDelimiterPair(source, start, end, '__')
            if (starStrongWrapped || underscoreStrongWrapped) {
              const contentStart = start - 2
              replaceCanonicalRange(view, start - 2, end + 2, selected, contentStart, true)
              selectCanonicalRange(view, contentStart, contentStart + selected.length)
              rememberFormattingRedo(view, contentStart, contentStart + selected.length)
            } else {
              const leading = selected.match(/^\s*/)?.[0] ?? ''
              const trailing = selected.match(/\s*$/)?.[0] ?? ''
              const coreEnd = Math.max(leading.length, selected.length - trailing.length)
              const core = selected.slice(leading.length, coreEnd)
              if (!core) return true
              const replacement = `${leading}**${core}**${trailing}`
              replaceCanonicalRange(view, start, end, replacement, start + leading.length + 2, true)
              selectCanonicalRange(view, start + leading.length + 2, start + leading.length + 2 + core.length)
              rememberFormattingRedo(view, start + leading.length + 2, start + leading.length + 2 + core.length)
            }
            closeFormattingHistory(view)
            return true
          }
        }
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'i') {
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          if (view.state.selection.empty) {
            if (emptyFormattingWouldCreateThematicBreak(source, start, '**')) return true
            replaceCanonicalRange(view, start, end, '**', start + 1, true)
            selectCanonicalRange(view, start + 1, start + 1)
            rememberFormattingRedo(view, start + 1, start + 1)
            closeFormattingHistory(view)
            return true
          }
          const selected = source.slice(start, end)
          if (!selected) return false
          const selectionLeading = selected.match(/^\s*/)?.[0] ?? ''
          const selectionTrailing = selected.match(/\s*$/)?.[0] ?? ''
          const formattingStart = Math.min(end, start + selectionLeading.length)
          const formattingEnd = Math.max(formattingStart, end - selectionTrailing.length)
          const hasEmphasisMark = selectionRangeHasMark(view.state.doc, view.state.selection.from, view.state.selection.to, 'emphasis')
          const nestedStrongEmphasisCore = hasEmphasisMark
            && selectionRangeHasMark(view.state.doc, view.state.selection.from, view.state.selection.to, 'strong')
            && source.slice(Math.max(0, start - 3), start) === '***'
            && source.slice(end, end + 3) === '***'
            && isNestedStrongEmphasisBoundaryPair(source, start, end)
          if (nestedStrongEmphasisCore) {
            const contentStart = start - 1
            replaceCanonicalRange(view, start - 3, end + 3, `**${selected}**`, contentStart, true)
            selectCanonicalRange(view, contentStart, contentStart + selected.length)
            rememberFormattingRedo(view, contentStart, contentStart + selected.length)
            closeFormattingHistory(view)
            return true
          }
          const emphasisWrapped = hasEmphasisMark
            ? emphasisDelimiterPairInfo(source, formattingStart, formattingEnd, '*') ?? emphasisDelimiterPairInfo(source, formattingStart, formattingEnd, '_')
            : null
          if (emphasisWrapped) {
            const content = source.slice(emphasisWrapped.open + 1, emphasisWrapped.close)
            replaceCanonicalRange(view, emphasisWrapped.open, emphasisWrapped.close + 1, content, emphasisWrapped.open, true)
            selectCanonicalRange(view, emphasisWrapped.open, emphasisWrapped.open + content.length)
            rememberFormattingRedo(view, emphasisWrapped.open, emphasisWrapped.open + content.length)
          } else {
            const merged = hasEmphasisMark ? mergeableEmphasisRange(source, formattingStart, formattingEnd) : null
            if (merged) {
              replaceCanonicalRange(view, merged.start, merged.end, merged.text, merged.contentStart, true)
              selectCanonicalRange(view, merged.contentStart, merged.contentEnd)
              rememberFormattingRedo(view, merged.contentStart, merged.contentEnd)
              closeFormattingHistory(view)
              return true
            }
            if (selectionRangeFullyHasMark(view.state.doc, view.state.selection.from, view.state.selection.to, 'emphasis')) return true
            const leading = selected.match(/^\s*/)?.[0] ?? ''
            const trailing = selected.match(/\s*$/)?.[0] ?? ''
            const coreEnd = Math.max(leading.length, selected.length - trailing.length)
            const core = selected.slice(leading.length, coreEnd)
            if (!core) return true
            const replacement = `${leading}*${core}*${trailing}`
            replaceCanonicalRange(view, start, end, replacement, start + leading.length + 1, true)
            selectCanonicalRange(view, start + leading.length + 1, start + leading.length + 1 + core.length)
            rememberFormattingRedo(view, start + leading.length + 1, start + leading.length + 1 + core.length)
          }
          closeFormattingHistory(view)
          return true
        }
        const tableCommand = (event.altKey && event.shiftKey) || (event.metaKey && event.ctrlKey)
          ? event.key === 'ArrowUp'
            ? 'row-up' as const
            : event.key === 'ArrowDown'
              ? 'row-down' as const
              : event.key === 'ArrowLeft'
                ? 'column-left' as const
                : event.key === 'ArrowRight'
                  ? 'column-right' as const
                  : event.key === 'Enter'
                    ? 'row-insert' as const
                    : event.key === 'Backspace'
                      ? 'row-delete' as const
                      : event.key === '='
                        ? 'column-insert' as const
                        : event.key === '-'
                          ? 'column-delete' as const
                          : event.key.toLowerCase() === 'l'
                            ? 'align-left' as const
                            : event.key.toLowerCase() === 'c'
                              ? 'align-center' as const
                              : event.key.toLowerCase() === 'r'
                                ? 'align-right' as const
                                : null
          : null
        if (tableCommand) {
          const source = getSource()
          const sourceOffset = sourceOffsetFromPosition(view.state.doc, view.state.selection.from)
          const transform = transformTableAt(source, sourceOffset, tableCommand)
          if (!transform) return false
          replaceCanonicalRange(view, transform.start, transform.end, transform.text, transform.caret)
          return true
        }

        if ((event.metaKey || event.ctrlKey) && !(event.metaKey && event.ctrlKey) && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          const source = getSource()
          let target = source.length
          if (event.key === 'ArrowUp') {
            const firstLine = source.split('\n', 1)[0] ?? ''
            const block = parseSpikeBlockSource(firstLine)
            target = Math.min(firstLine.length, block.prefix.length)
          }
          selectCanonicalRange(view, target, target)
          return true
        }

        if (event.metaKey || event.ctrlKey || event.altKey) return false

        if (event.key === 'Tab') {
          const source = getSource()
          const sourceOffset = sourceOffsetFromPosition(view.state.doc, view.state.selection.from)
          const context = editableTableContextAt(source, sourceOffset)
          if (!context) {
            const transform = transformListIndentAt(source, sourceOffset, event.shiftKey ? 'outdent' : 'indent')
            if (!transform) return false
            replaceCanonicalRange(view, transform.start, transform.end, transform.text, transform.caret)
            return true
          }

          const currentRowOrder = context.rowIndexes.indexOf(context.lineIndex)
          const columnCount = context.columnCount
          let targetRowOrder = currentRowOrder
          let targetCellIndex = context.cellIndex + (event.shiftKey ? -1 : 1)
          if (!event.shiftKey && targetCellIndex >= columnCount) {
            targetCellIndex = 0
            targetRowOrder += 1
          } else if (event.shiftKey && targetCellIndex < 0) {
            targetCellIndex = columnCount - 1
            targetRowOrder -= 1
          }

          if (targetRowOrder >= 0 && targetRowOrder < context.rowIndexes.length) {
            const targetLineIndex = context.rowIndexes[targetRowOrder]
            const targetLine = context.lines[targetLineIndex]
            const targetCells = tableCellRanges(targetLine.text)
            if (targetCellIndex >= targetCells.length) {
              const insertion = missingTableCellInsertion(targetLine, targetCellIndex)
              if (!insertion) return true
              replaceCanonicalRange(view, insertion.start, insertion.start, insertion.text, insertion.caret, true)
              return true
            }
            const targetCell = targetCells[targetCellIndex]
            selectCanonicalRange(view, targetLine.start + targetCell.start, targetLine.start + targetCell.end)
            return true
          }

          const lastLineIndex = context.rowIndexes[context.rowIndexes.length - 1]
          const lastLine = context.lines[lastLineIndex]
          const newRow = `| ${Array.from({ length: columnCount }, () => '').join(' | ')} |`
          const insertionStart = lastLine.end
          const firstCellOffset = insertionStart + 1 + 2
          replaceCanonicalRange(view, insertionStart, insertionStart, `\n${newRow}`, firstCellOffset)
          return true
        }

        if (event.key === 'Enter') {
          const source = getSource()
          const sourceOffset = sourceOffsetFromPosition(view.state.doc, view.state.selection.from)
          const tableContext = editableTableContextAt(source, sourceOffset)
          if (tableContext && event.shiftKey) {
            const fromCell = view.state.selection.$from.parent
            const toCell = view.state.selection.$to.parent
            const sameRealCell = fromCell.type.name === 'tableCell' && fromCell === toCell && !fromCell.attrs.virtual
            if (sameRealCell) {
              const endOffset = Math.max(sourceOffset, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
              replaceCanonicalRange(view, sourceOffset, endOffset, '<br />', sourceOffset + '<br />'.length, true)
              return true
            }
            if (fromCell.type.name === 'tableCell') return true
          }
          if (tableContext) {
            const currentRowOrder = tableContext.rowIndexes.indexOf(tableContext.lineIndex)
            if (currentRowOrder < tableContext.rowIndexes.length - 1) {
              const targetLineIndex = tableContext.rowIndexes[currentRowOrder + 1]
              const targetLine = tableContext.lines[targetLineIndex]
              const targetCells = tableCellRanges(targetLine.text)
              if (tableContext.cellIndex >= targetCells.length) {
                const insertion = missingTableCellInsertion(targetLine, tableContext.cellIndex)
                if (!insertion) return true
                replaceCanonicalRange(view, insertion.start, insertion.start, insertion.text, insertion.caret, true)
                return true
              }
              const targetCell = targetCells[tableContext.cellIndex]
              selectCanonicalRange(view, targetLine.start + targetCell.start, targetLine.start + targetCell.end)
              return true
            }

            const lastLineIndex = tableContext.rowIndexes[tableContext.rowIndexes.length - 1]
            const lastLine = tableContext.lines[lastLineIndex]
            replaceCanonicalRange(view, lastLine.end, lastLine.end, '\n\n', lastLine.end + 2)
            return true
          }
        }

        if (event.key === 'Enter') {
          const source = getSource()
          const start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
          const end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))
          if (start === end && source === '---' && start === 3) {
            replaceCanonicalRange(view, start, end, '\n\n---\n\n', 4)
            return true
          }
          if (start === end) {
            const lineStart = source.lastIndexOf('\n', Math.max(0, start - 1)) + 1
            const nextTableNewline = source.indexOf('\n', start)
            const tableLineEnd = nextTableNewline === -1 ? source.length : nextTableNewline
            const tableLine = source.slice(lineStart, tableLineEnd)
            if (start === tableLineEnd && isPipeTableLineSource(tableLine) && !isTableSeparatorLineSource(tableLine) && !isOffsetInsideCodeFence(source, start) && !editableTableContextAt(source, start)) {
              const columnCount = Math.max(1, tableCellRanges(tableLine).length)
              const separator = `| ${Array.from({ length: columnCount }, () => '-').join(' | ')} |`
              const emptyRow = `| ${Array.from({ length: columnCount }, () => '').join(' | ')} |`
              const insertion = `\n${separator}\n${emptyRow}`
              const rowStart = start + 1 + separator.length + 1
              replaceCanonicalRange(view, start, end, insertion, rowStart + 2, true)
              return true
            }
          }
          if (start === end) {
            const lineStart = source.lastIndexOf('\n', Math.max(0, start - 1)) + 1
            const nextNewline = source.indexOf('\n', start)
            const lineEnd = nextNewline === -1 ? source.length : nextNewline
            const line = source.slice(lineStart, lineEnd)
            const restLines = nextNewline === -1 ? [] : source.slice(nextNewline + 1).split('\n')
            const fenceMatch = /^\s*(`{3,}|~{3,})[^\n]*$/.exec(line)
            if (start === lineEnd && fenceMatch) {
              const marker = fenceMatch[1]
              if (!restLines.some((restLine) => restLine.trim() === marker)) {
                replaceCanonicalRange(view, start, end, `\n\n${marker}\n\n`, start + 1)
                return true
              }
            }
            if (start === lineEnd && /^\s*\$\$\s*$/.test(line) && !restLines.some((restLine) => restLine.trim() === '$$')) {
              replaceCanonicalRange(view, start, end, '\n\n$$\n\n', start + 1)
              return true
            }
          }
          const { $from } = view.state.selection
          let insideListItem = false
          for (let depth = $from.depth; depth > 0; depth -= 1) {
            if ($from.node(depth).type.name === 'listItem') {
              insideListItem = true
              break
            }
          }
          if (!event.shiftKey && $from.parent.attrs.kind === 'quote' && !$from.parent.textContent.trim()) {
            const lineStart = source.lastIndexOf('\n', Math.max(0, start - 1)) + 1
            const nextNewline = source.indexOf('\n', start)
            const lineEnd = nextNewline === -1 ? source.length : nextNewline
            const prefix = $from.parent.attrs.prefix ?? ''
            const caretPrefix = /\s$/.test(prefix) ? prefix : `${prefix} `
            const previousEnd = lineStart - 1
            const previousStart = lineStart > 0 ? source.lastIndexOf('\n', Math.max(0, previousEnd - 1)) + 1 : 0
            const previousBlock = lineStart > 0 ? parseSpikeBlockSource(source.slice(previousStart, previousEnd)) : null
            const previousIsNonEmptyQuote = previousBlock?.kind === 'quote' && Boolean(previousBlock.content.trim())
            if (previousIsNonEmptyQuote) {
              replaceCanonicalRange(view, start, end, `\n${caretPrefix}`, undefined, true)
              return true
            }
            const leadingSpaces = prefix.match(/^ */)?.[0] ?? ''
            if (insideListItem || leadingSpaces) {
              replaceCanonicalRange(view, lineStart, lineEnd, leadingSpaces, lineStart + leadingSpaces.length, true)
              return true
            }
            const removeEnd = nextNewline === -1 ? lineEnd : lineEnd + 1
            replaceCanonicalRange(view, lineStart, removeEnd, '', lineStart, true)
            return true
          }
          const parentForContinuation = $from.parent
          if (!event.shiftKey && insideListItem && parentForContinuation.attrs.kind === 'paragraph' && parentForContinuation.attrs.prefix && !parentForContinuation.textContent.trim()) {
            const emptyContinuation = transformEmptyListContinuationEnter(source, start)
            if (emptyContinuation) {
              replaceCanonicalRange(view, emptyContinuation.start, emptyContinuation.end, emptyContinuation.text, emptyContinuation.caret, true)
              return true
            }
          }
          if (insideListItem && parentForContinuation.attrs.kind === 'paragraph' && parentForContinuation.attrs.prefix && parentForContinuation.textContent.trim()) {
            if (event.shiftKey) {
              replaceCanonicalRange(view, start, end, `\n${parentForContinuation.attrs.prefix}`)
              return true
            }

            let ownerListItem: ProseMirrorNode | null = null
            for (let depth = $from.depth; depth > 0; depth -= 1) {
              const node = $from.node(depth)
              if (node.type.name === 'listItem') {
                ownerListItem = node
                break
              }
            }
            const ownerMarkerBlock = ownerListItem?.firstChild
            if (ownerMarkerBlock && isSpikeListKind(ownerMarkerBlock.attrs.kind)) {
              const lineStart = source.lastIndexOf('\n', Math.max(0, start - 1)) + 1
              let ownerPrefix = nearestListPrefixBefore(source, lineStart)
              if (ownerMarkerBlock.attrs.kind === 'task-list-item') {
                ownerPrefix = ownerPrefix.replace(/\[[xX]\]/, '[ ]')
              }
              const insertion = `\n${ownerPrefix}`
              if (/^\s*\d/.test(ownerPrefix)) {
                const orderedTransform = orderedListEnterReplacement(source, start, end, insertion, ownerPrefix)
                if (orderedTransform) {
                  replaceCanonicalRange(view, orderedTransform.start, orderedTransform.end, orderedTransform.text, orderedTransform.caret)
                  return true
                }
              }
              replaceCanonicalRange(view, start, end, insertion, undefined, true)
              return true
            }
          }

          if ($from.parent.attrs.kind === 'html-line') {
            replaceCanonicalRange(view, start, end, `\n${$from.parent.attrs.prefix ?? ''}`, undefined, true)
            return true
          }

          if ($from.parent.attrs.kind === 'code-line' || $from.parent.attrs.kind === 'math-line' || $from.parent.attrs.kind === 'yaml-line') {
            const structuralIndent = $from.parent.attrs.kind === 'code-line' ? $from.parent.attrs.prefix ?? '' : ''
            const lineIndent = structuralIndent + ($from.parent.textContent.match(/^ */)?.[0] ?? '')
            replaceCanonicalRange(view, start, end, `\n${lineIndent}`, undefined, true)
            return true
          }

          if (event.shiftKey && (isSpikeListKind($from.parent.attrs.kind) || $from.parent.attrs.kind === 'quote')) {
            const continuationPrefix = $from.parent.attrs.kind === 'quote'
              ? $from.parent.attrs.prefix
              : ' '.repeat(($from.parent.attrs.prefix ?? '').length)
            replaceCanonicalRange(view, start, end, `\n${continuationPrefix}`, undefined, true)
            return true
          }

          if (event.shiftKey) {
            replaceCanonicalRange(view, start, end, '\n', undefined, true)
            return true
          }

          const emptyListExit = transformEmptyListItemExit(source, start)
          if (emptyListExit) {
            replaceCanonicalRange(view, emptyListExit.start, emptyListExit.end, emptyListExit.text, emptyListExit.caret)
            return true
          }

          const parent = view.state.selection.$from.parent
          let continuationPrefix = parent.attrs.prefix
          if (parent.attrs.kind === 'ordered-list-item') {
            continuationPrefix = continuationPrefix.replace(/\d+/, (number: string) => String(Number(number) + 1))
          } else if (parent.attrs.kind === 'task-list-item') {
            continuationPrefix = continuationPrefix.replace(/\[[xX]\]/, '[ ]')
          }
          const insertion = parent.attrs.kind === 'quote'
            ? `\n${continuationPrefix.trimEnd()}\n${continuationPrefix}`
            : parent.attrs.kind === 'list-item' || parent.attrs.kind === 'ordered-list-item' || parent.attrs.kind === 'task-list-item'
              ? `\n${continuationPrefix}`
              : '\n\n'
          if (parent.attrs.kind === 'ordered-list-item') {
            const orderedTransform = orderedListEnterReplacement(source, start, end, insertion, continuationPrefix)
            if (orderedTransform) {
              replaceCanonicalRange(view, orderedTransform.start, orderedTransform.end, orderedTransform.text, orderedTransform.caret)
              return true
            }
          }
          replaceCanonicalRange(view, start, end, insertion, undefined, true)
          return true
        }

        if (event.key !== 'Backspace' && event.key !== 'Delete') return false

        const source = getSource()
        let start = Math.max(0, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)))
        let end = Math.max(start, Math.min(source.length, sourceOffsetFromPosition(view.state.doc, view.state.selection.to)))

        if (start === end && event.key === 'Backspace' && view.state.selection.empty) {
          const parentKind = view.state.selection.$from.parent.attrs.kind
          const inRawTextBlock = parentKind === 'code-line' || parentKind === 'math-line' || parentKind === 'yaml-line'
          if (!inRawTextBlock && start > 0 && start < source.length) {
            const pair = `${source[start - 1]}${source[start]}`
            if (pair === '[]' || pair === '()') {
              replaceCanonicalRange(view, start - 1, start + 1, '')
              return true
            }
          }
        }

        if (start === end && event.key === 'Backspace' && view.state.selection.empty) {
          const { $from } = view.state.selection
          if ($from.parent.type.name === 'paragraph' && $from.parent.attrs.kind === 'quote' && !$from.parent.textContent.trim()) {
            const lineStart = source.lastIndexOf('\n', Math.max(0, start - 1)) + 1
            const nextNewline = source.indexOf('\n', start)
            const lineEnd = nextNewline === -1 ? source.length : nextNewline
            const prefix = $from.parent.attrs.prefix ?? ''
            const previousEnd = lineStart - 1
            const previousStart = lineStart > 0 ? source.lastIndexOf('\n', Math.max(0, previousEnd - 1)) + 1 : 0
            const previousBlock = lineStart > 0 ? parseSpikeBlockSource(source.slice(previousStart, previousEnd)) : null
            let insideListItem = false
            for (let depth = $from.depth; depth > 0; depth -= 1) {
              if ($from.node(depth).type.name === 'listItem') {
                insideListItem = true
                break
              }
            }
            if (insideListItem && previousBlock?.kind === 'quote' && previousBlock.prefix.trimEnd() === prefix.trimEnd() && Boolean(previousBlock.content.trim())) {
              replaceCanonicalRange(view, previousEnd, lineEnd, '', previousEnd, true)
              return true
            }
            const leadingSpaces = prefix.match(/^ */)?.[0] ?? ''
            replaceCanonicalRange(view, lineStart, lineEnd, leadingSpaces, lineStart + leadingSpaces.length, true)
            return true
          }
          if ($from.parent.type.name === 'paragraph' && $from.parent.attrs.prefix && !$from.parent.textContent.trim()) {
            const emptyContinuation = transformEmptyListContinuationBackspace(source, start)
            if (emptyContinuation) {
              replaceCanonicalRange(view, emptyContinuation.start, emptyContinuation.end, emptyContinuation.text, emptyContinuation.caret, true)
              return true
            }
          }
          const prefix = $from.parent.attrs.prefix ?? ''
          if ($from.parent.type.name === 'paragraph' && prefix && view.state.selection.from === $from.start()) {
            const leadingSpaces = prefix.match(/^ */)?.[0].length ?? 0
            if (leadingSpaces) {
              const indentWidth = Math.min(2, leadingSpaces)
              replaceCanonicalRange(view, Math.max(0, start - prefix.length), Math.max(0, start - prefix.length + indentWidth), '')
            } else {
              const prefixStart = Math.max(0, start - prefix.length)
              if ($from.parent.attrs.kind === 'ordered-list-item') {
                const orderedRemoval = orderedListPrefixRemovalReplacement(source, prefixStart, start, prefix)
                if (orderedRemoval) {
                  replaceCanonicalRange(view, orderedRemoval.start, orderedRemoval.end, orderedRemoval.text, orderedRemoval.caret)
                  return true
                }
              }
              replaceCanonicalRange(view, prefixStart, start, '')
            }
            return true
          }
        }

        if (start === end) {
          if (event.key === 'Backspace') {
            if (start === 0) return false
            let newlineCount = 0
            while (start - newlineCount > 0 && source[start - newlineCount - 1] === '\n') newlineCount += 1
            start -= newlineCount || 1
          } else {
            if (end >= source.length) return false
            let newlineCount = 0
            while (end + newlineCount < source.length && source[end + newlineCount] === '\n') newlineCount += 1
            end += newlineCount || 1
          }
        }

        if (view.state.selection.empty) selectCanonicalRange(view, start, start)
        replaceCanonicalRange(view, start, end, '')
        return true
      },
    },
  })
}

const createRetokenizeParagraphPlugin = (parseDocument: (source: string) => ProseMirrorNode, isComposing: () => boolean = () => false) => new Plugin({
  appendTransaction(transactions, _oldState, newState) {
    if (isComposing()) return null
    if (!transactions.some((tr) => tr.docChanged)) return null
    if (transactions.some((tr) => tr.getMeta('retokenize-paragraph'))) return null

    const source = serializeSpikeDocument(newState.doc)
    const retokenized = parseDocument(source)
    if (tokenizedStructureFingerprint(source) === documentStructureFingerprint(newState.doc)
      && documentIndentedCodeFingerprint(retokenized) === documentIndentedCodeFingerprint(newState.doc)) return null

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
        if (node.type.name === 'mdSyntax' && node.attrs.constructIds.length > 0 && node.attrs.constructIds.every((id: string) => active.has(id))) {
          decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'md-syntax-active' }))
        }
        if (node.isText && node.marks.some((mark) => mark.type.name === 'entity' && active.has(mark.attrs.constructId))) {
          decorations.push(Decoration.inline(pos, pos + node.nodeSize, { class: 'entity-source-active' }))
        }
        return true
      })
      return decorations.length ? DecorationSet.create(state.doc, decorations) : null
    },
  },
})

function serializeSpikeBlock(block: ProseMirrorNode) {
  let output = block.attrs.prefix ?? ''
  block.descendants((node) => {
    if (node.type.name === 'mdSyntax') output += node.attrs.char
    else if (node.isText) output += node.text
    return true
  })
  return output + (block.attrs.trailing ?? '')
}

export function serializeSpikeDocument(doc: ProseMirrorNode) {
  let output = ''
  forEachSpikeLeaf(doc, (block) => {
    output += serializeSpikeBlock(block) + (block.attrs.suffix ?? '')
  })
  return output
}

export interface SpikeEditorSnapshot {
  position: number
  sourceOffset: number
  inTable: boolean
  activeConstructIds: string[]
  serialized: string
}

export interface SpikeEditorController extends EditorView {
  getMarkdown: () => string
  replaceMarkdown: (markdown: string) => void
  runTableCommand: (command: TableCommand) => boolean
  copyTable: () => Promise<boolean>
}

export function createSpikeEditor(
  host: HTMLElement,
  markdown: string,
  onSnapshot: (snapshot: SpikeEditorSnapshot) => void,
) {
  clearTransientStrikeTemplates()
  let canonicalSource = markdown
  let compositionActive = false
  const parseDocument = (source: string) => spikeDocumentFromMarkdown(source)
  const state = EditorState.create({
    schema: spikeSchema,
    doc: parseDocument(markdown),
    plugins: [
      createCanonicalTypingPlugin(
        () => canonicalSource,
        (source) => { canonicalSource = source },
        parseDocument,
        (source, offset) => { registerTransientStrikeTemplate(source, offset) },
        (active) => { compositionActive = active },
      ),
      history(),
      keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo }),
      keymap(baseKeymap),
      createRetokenizeParagraphPlugin(parseDocument, () => compositionActive),
      activeSyntaxPlugin,
    ],
  })

  function snapshot(view: EditorView) {
    onSnapshot({
      position: view.state.selection.from,
      sourceOffset: sourceOffsetFromPosition(view.state.doc, view.state.selection.from),
      inTable: editableTableContextAt(canonicalSource, sourceOffsetFromPosition(view.state.doc, view.state.selection.from)) !== null,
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
  }) as SpikeEditorController

  view.getMarkdown = () => canonicalSource
  view.replaceMarkdown = (nextMarkdown: string) => {
    if (nextMarkdown === canonicalSource) return
    clearTransientStrikeTemplates()
    const nextDoc = parseDocument(nextMarkdown)
    const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content)
    tr.setMeta('canonical-input', true)
    const caret = positionFromSourceOffset(tr.doc, nextMarkdown.length)
    tr.setSelection(TextSelection.create(tr.doc, Math.max(1, Math.min(caret, tr.doc.content.size - 1))))
    view.dispatch(tr)
  }

  view.runTableCommand = (command) => {
    const sourceOffset = sourceOffsetFromPosition(view.state.doc, view.state.selection.from)
    const transform = transformTableAt(canonicalSource, sourceOffset, command)
    if (!transform) return false
    const nextSource = `${canonicalSource.slice(0, transform.start)}${transform.text}${canonicalSource.slice(transform.end)}`
    canonicalSource = nextSource
    const nextDoc = parseDocument(nextSource)
    const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content)
    tr.setMeta('canonical-input', true)
    const caret = positionFromSourceOffset(tr.doc, transform.caret)
    tr.setSelection(TextSelection.create(tr.doc, Math.max(1, Math.min(caret, tr.doc.content.size - 1))))
    view.dispatch(tr)
    view.focus()
    return true
  }

  view.copyTable = async () => {
    const sourceOffset = sourceOffsetFromPosition(view.state.doc, view.state.selection.from)
    const markdown = tableMarkdownAt(canonicalSource, sourceOffset, true)
    if (!markdown) return false
    await navigator.clipboard.writeText(markdown)
    return true
  }

  snapshot(view)
  return view
}
