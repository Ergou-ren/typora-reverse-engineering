// @vitest-environment jsdom
// Unit + DOM integration + command/menu/settings tests for Paragraph Focus &
// Typewriter Mode (Issue #64).
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { EditorState, EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { sharedMarkdownExtensions } from './parserConfig'
import { fullyParsed } from './testSupport'
import {
  computeDimmedLineStarts,
  computeFocusedBlockRangeAt,
  computeFocusedRanges,
  computeTypewriterScrollTop,
  writingModesExtension,
} from './writingModes'
import { splitSyncOrigin } from './splitSync'
import { markdownCommands } from './commands'
import { registerCommand } from '../../commands/registry'
import { buildMenuSpec } from '../../menu'
import { commandItems } from '../../shell/palette/paletteModel'
import { __setSettingsForTest, getSettings } from '../../settings/store'
import { setLocale } from '../../i18n'

function makeState(doc: string, caret = 0): EditorState {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(caret),
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: sharedMarkdownExtensions }),
    ],
  })
  return fullyParsed(state)
}

function lineRangeText(state: EditorState, range: { from: number; to: number }): string {
  return state.doc.sliceString(range.from, range.to)
}

beforeEach(() => {
  document.body.innerHTML = ''
  __setSettingsForTest({})
  setLocale('zh')
})

describe('computeFocusedBlockRangeAt & computeFocusedRanges (unit)', () => {
  const sample = [
    '# Heading One',
    '',
    'First paragraph line 1',
    'First paragraph line 2',
    '',
    '```ts',
    'const x = 1',
    'const y = 2',
    '```',
    '',
    '- list item one',
    '- list item two',
    '',
    '> quoted paragraph line 1',
    '> quoted paragraph line 2',
    '',
    '| A | B |',
    '| - | - |',
    '| 1 | 2 |',
  ].join('\n')

  it('focuses heading, multi-line paragraph, fenced code, list item, blockquote, and table cleanly', () => {
    // Heading
    const sHeading = makeState(sample, 3)
    expect(lineRangeText(sHeading, computeFocusedBlockRangeAt(sHeading, 3))).toBe('# Heading One')

    // Multi-line paragraph (cursor on second line focuses both lines)
    const p2Pos = sample.indexOf('First paragraph line 2') + 4
    const sPara = makeState(sample, p2Pos)
    expect(lineRangeText(sPara, computeFocusedBlockRangeAt(sPara, p2Pos))).toBe(
      'First paragraph line 1\nFirst paragraph line 2',
    )

    // Fenced code block (cursor inside code focuses entire fence)
    const codePos = sample.indexOf('const x = 1') + 2
    const sCode = makeState(sample, codePos)
    expect(lineRangeText(sCode, computeFocusedBlockRangeAt(sCode, codePos))).toBe(
      '```ts\nconst x = 1\nconst y = 2\n```',
    )

    // List item (cursor on marker `- ` focuses just that item, not the whole list)
    const listPos = sample.indexOf('- list item two')
    const sList = makeState(sample, listPos)
    expect(lineRangeText(sList, computeFocusedBlockRangeAt(sList, listPos))).toBe('- list item two')

    // Blockquote paragraph
    const qPos = sample.indexOf('quoted paragraph line 2')
    const sQuote = makeState(sample, qPos)
    expect(lineRangeText(sQuote, computeFocusedBlockRangeAt(sQuote, qPos))).toBe(
      '> quoted paragraph line 1\n> quoted paragraph line 2',
    )

    // Table (cursor inside table focuses whole table)
    const tblPos = sample.indexOf('| 1 | 2 |') + 2
    const sTable = makeState(sample, tblPos)
    expect(lineRangeText(sTable, computeFocusedBlockRangeAt(sTable, tblPos))).toBe(
      '| A | B |\n| - | - |\n| 1 | 2 |',
    )
  })

  it('handles blank lines between blocks and multi-block selections', () => {
    const blankPos = sample.indexOf('\n\nFirst paragraph') + 1
    const sBlank = makeState(sample, blankPos)
    const blankRange = computeFocusedBlockRangeAt(sBlank, blankPos)
    expect(blankRange.from).toBe(blankPos)
    expect(blankRange.to).toBe(blankPos)

    // Selection spanning heading into first paragraph keeps both blocks unfocused-free
    const selFrom = 2
    const selTo = sample.indexOf('First paragraph line 1') + 5
    const sSpan = fullyParsed(
      EditorState.create({
        doc: sample,
        selection: EditorSelection.range(selFrom, selTo),
        extensions: [markdown({ extensions: sharedMarkdownExtensions })],
      }),
    )
    const ranges = computeFocusedRanges(sSpan)
    expect(ranges).toHaveLength(1)
    expect(ranges[0].from).toBe(0)
    expect(ranges[0].to).toBe(
      sample.indexOf('First paragraph line 2') + 'First paragraph line 2'.length,
    )
  })

  it('bounds local paragraph scan on unparsed documents without full-doc traversal', () => {
    // Plain state with no markdown parser (syntaxTree is empty Document) simulates unparsed tail of 10MB doc
    const lines = Array.from({ length: 120 }, (_, i) => `line ${i}`)
    const doc = lines.join('\n')
    const midPos = doc.indexOf('line 60')
    const state = EditorState.create({ doc, selection: EditorSelection.cursor(midPos) })
    const range = computeFocusedBlockRangeAt(state, midPos)
    const startLine = state.doc.lineAt(range.from).number
    const endLine = state.doc.lineAt(range.to).number
    // Bounded to at most 50 lines above and 50 lines below line 61
    expect(startLine).toBeGreaterThanOrEqual(11)
    expect(endLine).toBeLessThanOrEqual(111)
  })
})

describe('computeDimmedLineStarts (viewport-only)', () => {
  it('only visits lines within visibleRanges and omits focused block lines', () => {
    const doc = 'Para 1\n\nPara 2a\nPara 2b\n\nPara 3\n\nPara 4'
    const p2Pos = doc.indexOf('Para 2a')
    const state = makeState(doc, p2Pos)
    const focused = computeFocusedRanges(state)

    // Viewport covers only Para 1 through Para 3 (excludes Para 4)
    const visibleTo = doc.indexOf('Para 3') + 'Para 3'.length
    const dimmed = computeDimmedLineStarts(state, [{ from: 0, to: visibleTo }], focused)
    const dimmedTexts = dimmed.map((pos) => state.doc.lineAt(pos).text)

    expect(dimmedTexts).toContain('Para 1')
    expect(dimmedTexts).toContain('Para 3')
    expect(dimmedTexts).not.toContain('Para 2a')
    expect(dimmedTexts).not.toContain('Para 2b')
    expect(dimmedTexts).not.toContain('Para 4')
  })
})

describe('computeTypewriterScrollTop (unit)', () => {
  it('centers caret vertically and respects deadzone and zero floor', () => {
    // Viewport 600px (center 300px); caret at 420..440 (center 430px) -> delta +130px
    expect(
      computeTypewriterScrollTop({
        scrollTop: 100,
        viewportHeight: 600,
        caretTop: 420,
        caretBottom: 440,
        containerTop: 0,
      }),
    ).toBe(230)

    // Within 6px deadzone of center -> returns null (no scroll jitter)
    expect(
      computeTypewriterScrollTop({
        scrollTop: 100,
        viewportHeight: 600,
        caretTop: 292,
        caretBottom: 312,
        containerTop: 0,
      }),
    ).toBeNull()

    // Caret near top -> clamped to 0
    expect(
      computeTypewriterScrollTop({
        scrollTop: 20,
        viewportHeight: 600,
        caretTop: 10,
        caretBottom: 30,
        containerTop: 0,
      }),
    ).toBe(0)

    // Collapsed viewport -> returns null
    expect(
      computeTypewriterScrollTop({
        scrollTop: 0,
        viewportHeight: 0,
        caretTop: 100,
        caretBottom: 120,
        containerTop: 0,
      }),
    ).toBeNull()
  })
})

describe('EditorView integration: focus dimming, typewriter centering, IME & split guards', () => {
  it('dims non-focused lines and preserves decorations without rebuilding while composing', () => {
    const doc = 'Alpha paragraph\n\nBeta paragraph\n\nGamma paragraph'
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(doc.indexOf('Beta')),
        extensions: [
          markdown({ extensions: sharedMarkdownExtensions }),
          writingModesExtension({ focusParagraph: true, typewriterMode: false }),
        ],
      }),
      parent: host,
    })
    try {
      expect(view.dom.classList.contains('wb-focus-paragraph')).toBe(true)
      const dimmed = () =>
        Array.from(view.dom.querySelectorAll('.cm-line.wb-dimmed')).map((el) => el.textContent)
      expect(dimmed()).toContain('Alpha paragraph')
      expect(dimmed()).toContain('Gamma paragraph')
      expect(dimmed()).not.toContain('Beta paragraph')

      // Moving caret to Gamma shifts dimming immediately.
      view.dispatch({ selection: EditorSelection.cursor(doc.indexOf('Gamma')) })
      expect(dimmed()).toContain('Beta paragraph')
      expect(dimmed()).not.toContain('Gamma paragraph')

      // While composing (IME), decorations map without rebuilding onto a new block.
      Object.defineProperty(view, 'composing', { value: true, configurable: true })
      view.dispatch({ selection: EditorSelection.cursor(doc.indexOf('Alpha')) })
      expect(dimmed()).toContain('Alpha paragraph')
      expect(dimmed()).not.toContain('Gamma paragraph')
    } finally {
      view.destroy()
    }
  })

  it('centers active pane via rAF in typewriter mode, skipping IME, inactive pane, and splitSync', () => {
    const rafQueue: FrameRequestCallback[] = []
    const origRaf = window.requestAnimationFrame
    const origCancel = window.cancelAnimationFrame
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    }
    window.cancelAnimationFrame = () => {}

    const scrollEl = document.createElement('div')
    Object.defineProperty(scrollEl, 'clientHeight', { value: 600, configurable: true })
    scrollEl.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
    scrollEl.scrollTop = 100
    document.body.appendChild(scrollEl)

    let active = true
    const view = new EditorView({
      state: EditorState.create({
        doc: 'Line 1\nLine 2\nLine 3',
        selection: EditorSelection.cursor(0),
        extensions: [
          writingModesExtension({
            focusParagraph: false,
            typewriterMode: true,
            isActiveView: () => active,
            getScrollContainer: () => scrollEl,
          }),
        ],
      }),
      parent: scrollEl,
    })
    vi.spyOn(view, 'coordsAtPos').mockReturnValue({ top: 440, bottom: 460, left: 0, right: 10 })

    const flushRaf = () => {
      while (rafQueue.length > 0) rafQueue.shift()!(16)
    }

    try {
      // Initial rAF centers caret: caretCenterY=450, target=300, delta=+150 -> scrollTop=250
      flushRaf()
      expect(scrollEl.scrollTop).toBe(250)

      // Mirrored splitSync transaction must NOT schedule typewriter scroll
      scrollEl.scrollTop = 100
      view.dispatch({
        changes: { from: 0, to: 0, insert: 'x' },
        annotations: splitSyncOrigin.of('preview'),
      })
      flushRaf()
      expect(scrollEl.scrollTop).toBe(100)

      // Inactive pane in split mode must NOT scroll
      active = false
      view.dispatch({ selection: EditorSelection.cursor(5) })
      flushRaf()
      expect(scrollEl.scrollTop).toBe(100)

      // Composing (IME) must NOT schedule scroll
      active = true
      Object.defineProperty(view, 'composing', { value: true, configurable: true })
      view.dispatch({ changes: { from: 1, to: 1, insert: 'n' } })
      flushRaf()
      expect(scrollEl.scrollTop).toBe(100)
      Object.defineProperty(view, 'composing', { value: false, configurable: true })

      // Normal newline / line change on active pane schedules rAF centering
      view.dispatch({
        changes: { from: 2, to: 2, insert: '\na' },
        selection: EditorSelection.cursor(4),
      })
      flushRaf()
      expect(scrollEl.scrollTop).toBe(250)

      // Off-viewport programmatic selection without scrollIntoView must NOT yank scroll
      scrollEl.scrollTop = 100
      const origVisible = Object.getOwnPropertyDescriptor(EditorView.prototype, 'visibleRanges')
      Object.defineProperty(view, 'visibleRanges', {
        get: () => [{ from: 0, to: 1 }],
        configurable: true,
      })
      view.dispatch({ selection: EditorSelection.cursor(6) })
      flushRaf()
      expect(scrollEl.scrollTop).toBe(100)

      // Off-viewport navigation WITH scrollIntoView: true MUST still center
      view.dispatch({ selection: EditorSelection.cursor(8), scrollIntoView: true })
      flushRaf()
      expect(scrollEl.scrollTop).toBe(250)
      if (origVisible) {
        Object.defineProperty(view, 'visibleRanges', origVisible)
      } else {
        delete (view as unknown as Record<string, unknown>).visibleRanges
      }
    } finally {
      view.destroy()
      window.requestAnimationFrame = origRaf
      window.cancelAnimationFrame = origCancel
    }
  })

  it('registers both commands in View menu with no default keybindings and toggles settings independently', async () => {
    const md = markdownCommands({ getMode: () => 'hybrid', onToggleMode: () => {} })
    for (const c of md.commands) registerCommand(c)

    // Default unbound (user can bind via keybindings editor)
    expect(md.bindings.some((b) => b.command === 'editor.toggleFocusParagraph')).toBe(false)
    expect(md.bindings.some((b) => b.command === 'editor.toggleTypewriterMode')).toBe(false)

    // Both appear in View menu (`显示` in zh) and Command Palette (`palette: true`)
    const spec = buildMenuSpec(['module:markdown', 'global'])
    const allIds = spec.submenus.flatMap((s) =>
      s.items.map((i) => (i.kind === 'command' ? i.id : null)),
    )
    expect(allIds).toContain('editor.toggleFocusParagraph')
    expect(allIds).toContain('editor.toggleTypewriterMode')

    const paletteIds = commandItems(md.commands, () => null).map((i) => i.id)
    expect(paletteIds).toContain('cmd:editor.toggleFocusParagraph')
    expect(paletteIds).toContain('cmd:editor.toggleTypewriterMode')

    // Toggle both on independently and simultaneously
    const focusCmd = md.commands.find((c) => c.id === 'editor.toggleFocusParagraph')!
    const typeCmd = md.commands.find((c) => c.id === 'editor.toggleTypewriterMode')!

    expect(getSettings()['editor.focusParagraph']).toBe(false)
    expect(getSettings()['editor.typewriterMode']).toBe(false)

    focusCmd.run({ editor: null, card: null })
    await Promise.resolve()
    expect(getSettings()['editor.focusParagraph']).toBe(true)
    expect(getSettings()['editor.typewriterMode']).toBe(false)

    typeCmd.run({ editor: null, card: null })
    await Promise.resolve()
    expect(getSettings()['editor.focusParagraph']).toBe(true)
    expect(getSettings()['editor.typewriterMode']).toBe(true)

    focusCmd.run({ editor: null, card: null })
    await Promise.resolve()
    expect(getSettings()['editor.focusParagraph']).toBe(false)
    expect(getSettings()['editor.typewriterMode']).toBe(true)
  })
})
