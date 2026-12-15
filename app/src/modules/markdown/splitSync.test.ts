// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { EditorState, EditorSelection } from '@codemirror/state'
import { undo, redo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { ensureSyntaxTree } from '@codemirror/language'
import { sharedMarkdownExtensions } from './parserConfig'
import { eligibleRanges, previewOnlyFacet } from './eligibility'
import { computeHybridDecorations } from './hybrid'
import { createPreviewEditor } from './editor'
import { MarkdownCard } from './card'
import { markdownCommands } from './commands'
import {
  DEFAULT_SPLIT_RATIO,
  clampSplitRatio,
  computeScrollAnchor,
  isRemoteSyncTransaction,
  splitSyncOrigin,
  syncChanges,
  targetScrollTopForAnchor,
  type LineBlockMetrics,
  type ScrollSurface,
} from './splitSync'
import { browserPlatform } from '../../platform/browser'
import { coreDefaultBindings } from '../../commands/defaults'
import { mergeBindings } from '../../commands/keymap'
import { initCommandsSync, registerModule } from '../../commands'
import { buildMenuSpec } from '../../menu'
import { setLocale } from '../../i18n'

// jsdom lacks Range.prototype.getClientRects used by CM6 layout measurement ticks.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
}

function makeFakeSurface(opts: {
  blocks: LineBlockMetrics[]
  scrollTop: number
  clientHeight: number
}): ScrollSurface {
  const { blocks, scrollTop, clientHeight } = opts
  const last = blocks[blocks.length - 1]
  const scrollHeight = last ? last.top + last.height : 0
  return {
    docLines: blocks.length,
    scrollTop,
    scrollHeight,
    clientHeight,
    lineBlockAtHeight(y: number): LineBlockMetrics {
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i]
        if (y < b.top + b.height || i === blocks.length - 1) return b
      }
      return { from: 0, top: 0, height: 0 }
    },
    lineNumberAtPos(pos: number): number {
      const idx = blocks.findIndex((b) => b.from === pos)
      return idx >= 0 ? idx + 1 : 1
    },
    lineBlockForLine(line: number): LineBlockMetrics {
      return (
        blocks[Math.max(0, Math.min(line - 1, blocks.length - 1))] ?? {
          from: 0,
          top: 0,
          height: 0,
        }
      )
    },
  }
}

function makeCard(
  text: string,
  opts: { initialMode?: 'hybrid' | 'source' | 'split'; splitRatio?: number } = {},
): MarkdownCard {
  const card = new MarkdownCard(
    {
      platform: browserPlatform,
      showError: () => {},
      showStatus: () => {},
    },
    {
      path: '/docs/demo.md',
      text,
      initialMode: opts.initialMode,
      splitRatio: opts.splitRatio,
    },
  )
  return card
}

const mountedCards: MarkdownCard[] = []
afterEach(() => {
  while (mountedCards.length > 0) mountedCards.pop()!.dispose()
  document.body.innerHTML = ''
})

describe('splitSync pure helpers', () => {
  it('clamps split ratios to [0.2, 0.8] and defaults invalid values to 0.5', () => {
    expect(clampSplitRatio(0.5)).toBe(0.5)
    expect(clampSplitRatio(0.05)).toBe(0.2)
    expect(clampSplitRatio(0.95)).toBe(0.8)
    expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO)
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(DEFAULT_SPLIT_RATIO)
  })

  it('maps scroll anchors across panes with mismatched tall blocks (images/tables)', () => {
    // Source pane: 5 uniform 20px lines (total 100px, viewport 40px)
    const sourceBlocks: LineBlockMetrics[] = [
      { from: 0, top: 0, height: 20 },
      { from: 10, top: 20, height: 20 },
      { from: 20, top: 40, height: 20 },
      { from: 30, top: 60, height: 20 },
      { from: 40, top: 80, height: 20 },
    ]
    // Preview pane: line 3 is a 300px tall diagram/table block (total 380px, viewport 100px)
    const previewBlocks: LineBlockMetrics[] = [
      { from: 0, top: 0, height: 20 },
      { from: 10, top: 20, height: 20 },
      { from: 20, top: 40, height: 300 },
      { from: 30, top: 340, height: 20 },
      { from: 40, top: 360, height: 20 },
    ]

    // Midpoint of line 3 in source (y = 50 -> line 3, fraction 0.5) maps to y = 40 + 150 = 190 in preview
    const srcMid = makeFakeSurface({ blocks: sourceBlocks, scrollTop: 50, clientHeight: 40 })
    const prevMid = makeFakeSurface({ blocks: previewBlocks, scrollTop: 0, clientHeight: 100 })
    const anchor = computeScrollAnchor(srcMid)
    expect(anchor).toEqual({ line: 3, fraction: 0.5 })
    expect(targetScrollTopForAnchor(prevMid, anchor)).toBe(190)

    // Reverse direction: preview scrolled to y = 190 maps back to source y = 50
    const prevAt190 = makeFakeSurface({ blocks: previewBlocks, scrollTop: 190, clientHeight: 100 })
    const revAnchor = computeScrollAnchor(prevAt190)
    expect(revAnchor).toEqual({ line: 3, fraction: 0.5 })
    expect(targetScrollTopForAnchor(srcMid, revAnchor)).toBe(50)

    // Document top and bottom boundaries
    const atTop = computeScrollAnchor(
      makeFakeSurface({ blocks: sourceBlocks, scrollTop: 0, clientHeight: 40 }),
    )
    expect(atTop).toEqual({ line: 1, fraction: 0 })
    expect(targetScrollTopForAnchor(prevMid, atTop)).toBe(0)

    const atBottom = computeScrollAnchor(
      makeFakeSurface({ blocks: sourceBlocks, scrollTop: 60, clientHeight: 40 }),
    )
    expect(atBottom).toEqual({ line: 5, fraction: 1 })
    expect(targetScrollTopForAnchor(prevMid, atBottom)).toBe(280) // 380 - 100

    // Single-line / empty document boundary
    const single = makeFakeSurface({
      blocks: [{ from: 0, top: 0, height: 20 }],
      scrollTop: 0,
      clientHeight: 100,
    })
    expect(computeScrollAnchor(single)).toEqual({ line: 1, fraction: 0 })
    expect(targetScrollTopForAnchor(single, { line: 1, fraction: 0.5 })).toBe(0)
  })
})

describe('previewOnlyFacet and read-only preview rendering', () => {
  it('makes eligibleRanges return empty so inline syntax never reveals on cursor/selection', () => {
    const doc = 'Hello **bold** and [link](https://example.com)'
    const state = EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.indexOf('bold') + 1),
      extensions: [
        previewOnlyFacet.of(true),
        markdown({ extensions: sharedMarkdownExtensions, codeLanguages: languages }),
      ],
    })
    ensureSyntaxTree(state, state.doc.length, 2000)
    expect(eligibleRanges(state)).toEqual([])
    const decos = computeHybridDecorations(state, [{ from: 0, to: state.doc.length }])
    // Opening and closing `**` marks stay hidden even with cursor inside `bold`
    expect(decos.hidden.length).toBeGreaterThanOrEqual(2)
    expect(decos.marks.some((m) => m.class === 'wb-strong')).toBe(true)
  })

  it('keeps tables non-editable and checkboxes disabled in the read-only preview EditorView', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const doc = '# Title\n\n- [ ] task item\n\n| A | B |\n|---|---|\n| 1 | 2 |\n'
    const base = EditorState.create({ doc })
    const created = createPreviewEditor({ parent: host, doc: base.doc, docPath: '/docs/a.md' })

    const tableWrap = created.view.dom.querySelector<HTMLElement>('.wb-table')
    expect(tableWrap?.classList.contains('wb-table-readonly')).toBe(true)
    const cells = Array.from(created.view.dom.querySelectorAll<HTMLElement>('.wb-table-cell'))
    expect(cells.length).toBe(4)
    for (const cell of cells) {
      expect(cell.getAttribute('contenteditable')).toBeNull()
      expect(cell.contentEditable).not.toBe('true')
      expect(cell.contentEditable).not.toBe('plaintext-only')
    }

    const checkbox = created.view.dom.querySelector<HTMLInputElement>('.wb-checkbox')!
    expect(checkbox).toBeTruthy()
    expect(checkbox.disabled).toBe(true)
    checkbox.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(created.view.state.doc.toString()).toBe(doc)

    created.dispose()
  })

  it('syncChanges forwards incremental ChangeSet with splitSyncOrigin annotation', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const base = EditorState.create({ doc: 'hello world' })
    const created = createPreviewEditor({ parent: host, doc: base.doc, docPath: null })

    const seenOrigins: (string | undefined)[] = []
    const tr = base.update({ changes: { from: 5, to: 11, insert: ' split' } })
    expect(isRemoteSyncTransaction(tr)).toBe(false)

    const dispatched = syncChanges(created.view, tr.changes, 'source')
    expect(dispatched).toBe(true)
    expect(created.view.state.doc.toString()).toBe('hello split')

    const tagged = created.view.state.update({
      annotations: splitSyncOrigin.of('source'),
    })
    seenOrigins.push(tagged.annotation(splitSyncOrigin))
    expect(isRemoteSyncTransaction(tagged)).toBe(true)
    expect(isRemoteSyncTransaction(tagged, 'source')).toBe(true)
    expect(isRemoteSyncTransaction(tagged, 'preview')).toBe(false)
    expect(seenOrigins).toEqual(['source'])

    // Empty ChangeSet without effects is a no-op
    const noop = base.update({})
    expect(syncChanges(created.view, noop.changes, 'source')).toBe(false)

    created.dispose()
  })
})

describe('MarkdownCard split mode lifecycle, sync, divider, and commands', () => {
  it('lazily creates previewView on entering split and destroys it on exit or dispose', () => {
    const card = makeCard('# Heading\n\nBody text\n')
    mountedCards.push(card)
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)

    // Non-split mode: zero preview view created
    expect(card.mode).toBe('hybrid')
    expect(card.previewView).toBeNull()
    expect(host.querySelector('.wb-split-editor')).toBeNull()

    // Enter split via toggleSplitMode (hybrid -> split)
    card.toggleSplitMode()
    expect(card.mode).toBe('split')
    expect(card.previewView).not.toBeNull()
    expect(card.previewView!.state.doc.toString()).toBe('# Heading\n\nBody text\n')
    expect(host.querySelector('.wb-split-editor')).not.toBeNull()
    expect(host.querySelector('.wb-split-divider')).not.toBeNull()

    // Exit split via toggleSplitMode restores prior 'hybrid'
    card.toggleSplitMode()
    expect(card.mode).toBe('hybrid')
    expect(card.previewView).toBeNull()
    expect(host.querySelector('.wb-split-divider')).toBeNull()

    // Enter split from 'source', then exit restores 'source'
    card.setMode('source')
    card.toggleSplitMode()
    expect(card.mode).toBe('split')
    expect(card.previewView).not.toBeNull()
    card.toggleSplitMode()
    expect(card.mode).toBe('source')
    expect(card.previewView).toBeNull()

    // toggleMode (Cmd+/) from split exits back to single-pane hybrid
    card.setMode('split')
    card.toggleMode()
    expect(card.mode).toBe('hybrid')
    expect(card.previewView).toBeNull()
  })

  it('synchronizes typing, paste, deletion, undo, and redo incrementally to previewView', () => {
    const card = makeCard('# Hello\n\nParagraph\n', { initialMode: 'split' })
    mountedCards.push(card)
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)

    expect(card.previewView).not.toBeNull()

    // Single-char typing
    card.view.dispatch({ changes: { from: 7, insert: '!' }, userEvent: 'input.type' })
    expect(card.previewView!.state.doc.toString()).toBe('# Hello!\n\nParagraph\n')

    // Multi-line paste
    const end = card.view.state.doc.length
    card.view.dispatch({
      changes: { from: end, insert: '\n**bold** and `code`\n' },
      userEvent: 'input.paste',
    })
    expect(card.previewView!.state.doc.toString()).toContain('**bold** and `code`')

    // Deletion
    card.view.dispatch({ changes: { from: 0, to: 2, insert: '##' }, userEvent: 'input.type' })
    expect(card.previewView!.state.doc.toString().startsWith('##Hello!')).toBe(true)

    // Undo and redo stay synchronized in previewView
    expect(undo(card.view)).toBe(true)
    expect(card.previewView!.state.doc.toString()).toBe(card.view.state.doc.toString())
    expect(redo(card.view)).toBe(true)
    expect(card.previewView!.state.doc.toString()).toBe(card.view.state.doc.toString())

    // Mode toggle roundtrip preserves undo history
    card.setMode('hybrid')
    expect(undo(card.view)).toBe(true)
    card.setMode('split')
    expect(card.previewView!.state.doc.toString()).toBe(card.view.state.doc.toString())
  })

  it('renders three-state bottom bar and supports divider clamping + double-click reset', () => {
    setLocale('zh')
    const card = makeCard('Hello\n')
    mountedCards.push(card)
    const host = document.createElement('div')
    const bar = document.createElement('div')
    document.body.append(host, bar)
    card.mount(host)
    const unmountBar = card.mountBottomBar(bar)

    const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>('.wb-modebtn'))
    expect(buttons.map((b) => b.textContent)).toEqual(['实时预览', '源码', '分屏'])
    expect(buttons[0].classList.contains('active')).toBe(true)

    buttons[2].click()
    expect(card.mode).toBe('split')
    expect(buttons[2].classList.contains('active')).toBe(true)

    // Divider clamping and double-click reset
    card.setSplitRatio(0.32)
    expect(card.splitRatio).toBeCloseTo(0.32)
    const divider = host.querySelector<HTMLElement>('.wb-split-divider')!
    expect(divider).toBeTruthy()
    expect(divider.getAttribute('aria-valuenow')).toBe('32')
    divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(card.splitRatio).toBe(0.5)
    expect(divider.getAttribute('aria-valuenow')).toBe('50')

    unmountBar()
  })

  it('registers editor.toggleSplitMode with Alt-Mod-/ conflict-free and includes it in View menu', () => {
    const md = markdownCommands({
      getMode: () => 'hybrid',
      onToggleMode: () => {},
      onToggleSplitMode: () => {},
    })
    expect(md.commands.some((c) => c.id === 'editor.toggleSplitMode')).toBe(true)
    expect(
      md.bindings.some((b) => b.command === 'editor.toggleSplitMode' && b.key === 'Alt-Mod-/'),
    ).toBe(true)

    const commandIds = new Set<string>([
      ...coreDefaultBindings.map((b) => b.command),
      ...md.commands.map((c) => c.id),
    ])
    const commandScopes = new Map<string, 'global' | 'module:markdown'>()
    for (const b of coreDefaultBindings) commandScopes.set(b.command, 'global')
    for (const c of md.commands) commandScopes.set(c.id, 'module:markdown')

    const merged = mergeBindings({
      core: coreDefaultBindings,
      modules: md.bindings,
      user: [],
      os: 'mac',
      commandIds,
      commandScopes,
    })
    expect(merged.warnings).toEqual([])
    expect(merged.table.some((e) => e.command === 'editor.toggleSplitMode')).toBe(true)

    const uninstall = initCommandsSync(() => ({ editor: null, card: null }))
    registerModule(md.commands, md.bindings)
    const spec = buildMenuSpec(['module:markdown', 'global'])
    const hasMenuItem = spec.submenus.some((sub) =>
      sub.items.some((item) => item.kind === 'command' && item.id === 'editor.toggleSplitMode'),
    )
    expect(hasMenuItem).toBe(true)
    uninstall()
  })
})
