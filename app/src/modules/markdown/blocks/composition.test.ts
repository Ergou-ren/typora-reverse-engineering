// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { undo, history } from '@codemirror/commands'
import { hybridModeView } from '../hybridView'
import { sharedMarkdownExtensions } from '../parserConfig'
import { blockField, mathRenderReadyEffect, setScanRecorder } from './field'
import './blockMath'

const formula = '$$\nx\n$$'
let view: EditorView

function mount(doc: string, anchor: number, start = true) {
  vi.useFakeTimers()
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor },
      extensions: [
        markdown({ extensions: sharedMarkdownExtensions }),
        history(),
        blockField,
        hybridModeView(),
      ],
    }),
  })
  view.focus()
  const { node, offset } = view.domAtPos(anchor, -1)
  const original = node.nodeValue!
  const dom = view.contentDOM
  if (start) dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  return {
    async input(data: string) {
      node.nodeValue = original.slice(0, offset) + data + original.slice(offset)
      window.getSelection()!.collapse(node, offset + data.length)
      dom.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          data,
          isComposing: true,
          inputType: 'insertCompositionText',
        }),
      )
      await Promise.resolve()
    },
    async end() {
      dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(0)
    },
  }
}

afterEach(() => {
  setScanRecorder(null)
  view.destroy()
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('IME block lifecycle (#65)', () => {
  it('refreshes a committed preview without waiting for another edit or a tree update', async () => {
    const prefix = '$$\na\n$$\n\nseparate\n\n'
    const pos = prefix.length + 4
    const ime = mount(prefix + formula, pos)
    const scan = vi.fn()
    setScanRecorder(scan)
    await ime.input('zh')
    expect(view.composing).toBe(true)
    expect(view.state.field(blockField).blocks[1].data.tex).toBe('x')
    await ime.input('中')
    expect(scan).not.toHaveBeenCalled()
    await ime.end()
    const layer = view.state.field(blockField)
    expect(layer.blocks[1].data.tex).toBe('x中')
    expect(layer.pending).toEqual([])
    expect(scan).toHaveBeenCalledExactlyOnceWith([
      { from: prefix.length, to: view.state.doc.length },
    ])
    expect(view.state.selection.main.head).toBe(pos + 1)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(prefix + formula)
  })

  it('defers a renderer loaded before the first character and refreshes it on cancel', async () => {
    const ime = mount(formula, 4)
    await vi.advanceTimersByTimeAsync(0)
    const preview = view.state.field(blockField).deco.iter().value
    view.dispatch({ effects: mathRenderReadyEffect.of(undefined) })
    expect(view.state.field(blockField).deco.iter().value).toBe(preview)
    await ime.end()
    const layer = view.state.field(blockField)
    expect(layer.deco.iter().value).not.toBe(preview)
    expect(layer.pending).toEqual([])
  })

  it('keeps the next composition intact when the previous end callback runs', async () => {
    const ime = mount(formula, 4)
    const scan = vi.fn()
    setScanRecorder(scan)
    await ime.input('中')
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(view.compositionStarted).toBe(true)
    expect(scan).not.toHaveBeenCalled()
    await ime.input('中文')
    await ime.end()
    const layer = view.state.field(blockField)
    expect(layer.blocks[0].data.tex).toBe('x中文')
    expect(layer.pending).toEqual([])
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('preserves a final DOM mutation when the next composition starts in the same task', async () => {
    const ime = mount(formula, 4)
    await ime.input('zh')
    const lastInput = ime.input('中')
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await lastInput
    await vi.advanceTimersByTimeAsync(0)
    await ime.end()
    expect(view.state.doc.toString()).toBe('$$\nx中\n$$')
    expect(view.state.field(blockField).blocks[0].data.tex).toBe('x中')
  })

  it('keeps typed text that has not reached CodeMirror when composition starts', async () => {
    const ime = mount(formula, 4, false)
    const { node } = view.domAtPos(4, -1)
    node.nodeValue = 'xy'
    window.getSelection()!.collapse(node, 2)
    view.contentDOM.dispatchEvent(
      new InputEvent('input', { bubbles: true, data: 'y', inputType: 'insertText' }),
    )
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await Promise.resolve()
    await ime.end()
    expect(view.state.doc.toString()).toBe('$$\nxy\n$$')
    expect(view.state.field(blockField).blocks[0].data.tex).toBe('xy')
  })

  it('recovers when focus moves to another input without a native end event', async () => {
    const ime = mount(formula, 4)
    await ime.input('中')
    document.body.appendChild(document.createElement('input')).focus()
    await vi.advanceTimersByTimeAsync(2)
    expect(view.compositionStarted).toBe(false)
    expect(view.state.field(blockField).blocks[0].data.tex).toBe('x中')
    expect(view.state.field(blockField).pending).toEqual([])
  })

  it('flushes an IME transaction that arrives after the native end event', async () => {
    const ime = mount(formula, 4)
    await ime.end()
    view.dispatch({
      changes: { from: 4, insert: '中' },
      selection: { anchor: 5 },
      userEvent: 'input.type.compose',
    })
    await vi.advanceTimersByTimeAsync(0)
    const layer = view.state.field(blockField)
    expect(layer.blocks[0].data.tex).toBe('x中')
    expect(layer.pending).toEqual([])
  })

  it.each(['中', ''])(
    'keeps the composing EOF line stable across a renderer refresh, final input %j',
    async (final) => {
      const ime = mount(formula, formula.length)
      const before = view.state.field(blockField).deco.iter().value
      await ime.input('zh')
      expect(view.composing).toBe(true)
      view.dispatch({ effects: mathRenderReadyEffect.of(undefined) })
      expect(view.state.field(blockField).deco.iter().value).toBe(before)
      await ime.input(final)
      await ime.end()
      expect(view.state.doc.toString()).toBe(formula + final)
      expect(view.state.selection.main.head).toBe(formula.length + final.length)
      const layer = view.state.field(blockField)
      expect(layer.pending).toEqual([])
      expect(layer.blocks[0].data.tex).toBe(final ? 'x\n$$中' : 'x')
      expect(layer.deco.iter().value).not.toBe(before)
    },
  )
})
