// @vitest-environment jsdom
// Unit & dispatcher integration tests for ADR 0002 / ADR 0020 drawing canvas
// shortcut isolation policy (Issue #207).
import { describe, it, expect, afterEach } from 'vitest'
import { classifyCanvasKey, shouldDispatcherSkipCanvasKey, type CanvasKeyLike } from './keyPolicy'
import { installDispatcher } from '../../commands/dispatcher'
import { registerCommand } from '../../commands/registry'
import type { BindingTable } from '../../commands/keymap'

function key(
  k: string,
  mods: Partial<
    Pick<CanvasKeyLike, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'>
  > = {},
): CanvasKeyLike {
  return {
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('drawing/keyPolicy', () => {
  it('keeps global Pica shortcuts owned by the shell on macOS and Windows/Linux', () => {
    for (const k of ['k', '.', '\\', 'w', ',', 'q', 's', 'o', 'n']) {
      expect(classifyCanvasKey(key(k, { metaKey: true }), 'mac')).toBe('pica')
      expect(shouldDispatcherSkipCanvasKey(key(k, { metaKey: true }), 'mac')).toBe(false)
      expect(classifyCanvasKey(key(k, { ctrlKey: true }), 'windows')).toBe('pica')
      expect(classifyCanvasKey(key(k, { ctrlKey: true }), 'linux')).toBe('pica')
    }
    for (const k of ['s', 'f', 'o', 'k']) {
      expect(classifyCanvasKey(key(k, { metaKey: true, shiftKey: true }), 'mac')).toBe('pica')
      expect(classifyCanvasKey(key(k, { ctrlKey: true, shiftKey: true }), 'windows')).toBe('pica')
    }
    // Ctrl+Tab / Ctrl+Shift+Tab switch shelf cards across all OSes.
    expect(classifyCanvasKey(key('Tab', { ctrlKey: true }), 'mac')).toBe('pica')
    expect(classifyCanvasKey(key('Tab', { ctrlKey: true, shiftKey: true }), 'mac')).toBe('pica')
    expect(classifyCanvasKey(key('Tab', { ctrlKey: true }), 'linux')).toBe('pica')
  })

  it('leaves single-letter tool keys, canvas navigation, canvas undo/copy, and IME to Excalidraw', () => {
    for (const k of [
      'v',
      'r',
      'd',
      'o',
      'a',
      'l',
      'p',
      't',
      'e',
      'h',
      ' ',
      'Delete',
      'Backspace',
      'Escape',
      'Tab',
    ]) {
      expect(classifyCanvasKey(key(k), 'mac')).toBe('canvas')
      expect(shouldDispatcherSkipCanvasKey(key(k), 'mac')).toBe(true)
    }
    // Canvas-internal undo/redo/clipboard/group shortcuts stay in Excalidraw.
    for (const k of ['z', 'c', 'v', 'x', 'a', 'g']) {
      expect(classifyCanvasKey(key(k, { metaKey: true }), 'mac')).toBe('canvas')
      expect(classifyCanvasKey(key(k, { ctrlKey: true }), 'windows')).toBe('canvas')
    }
    expect(classifyCanvasKey(key('z', { metaKey: true, shiftKey: true }), 'mac')).toBe('canvas')
    // Active IME composition always stays local to canvas.
    expect(classifyCanvasKey(key('k', { metaKey: true, isComposing: true }), 'mac')).toBe('canvas')
  })

  it('integrates with commands/dispatcher so single-letter keys never trigger Pica commands while Cmd+K/Cmd+S still do', () => {
    const ran: string[] = []
    registerCommand({
      id: 'palette.toggle',
      title: 'Palette',
      scope: 'global',
      run: () => {
        ran.push('palette.toggle')
        return true
      },
    })
    registerCommand({
      id: 'file.save',
      title: 'Save',
      scope: 'global',
      run: () => {
        ran.push('file.save')
        return true
      },
    })
    registerCommand({
      id: 'global.singleR',
      title: 'Hypothetical R',
      scope: 'global',
      run: () => {
        ran.push('global.singleR')
        return true
      },
    })

    const table: BindingTable = [
      { key: 'Meta-k', command: 'palette.toggle', scope: 'global', source: 'core' },
      { key: 'Meta-s', command: 'file.save', scope: 'global', source: 'core' },
      { key: 'r', command: 'global.singleR', scope: 'global', source: 'core' },
    ]

    const cardFrame = document.createElement('div')
    cardFrame.className = 'wb-card focused'
    const drawingRoot = document.createElement('div')
    drawingRoot.className = 'wb-drawing-root'
    const canvasEl = document.createElement('canvas')
    drawingRoot.appendChild(canvasEl)
    cardFrame.appendChild(drawingRoot)
    document.body.appendChild(cardFrame)

    const uninstall = installDispatcher({
      getTable: () => table,
      getActiveScopes: () => ['global'],
      getContext: () => ({ editor: null, card: null }),
      getOS: () => 'mac',
    })

    try {
      // Single-letter 'r' inside drawing canvas must NOT be hijacked by Pica.
      const evR = new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true })
      canvasEl.dispatchEvent(evR)
      expect(ran).toEqual([])
      expect(evR.defaultPrevented).toBe(false)

      // Cmd+K and Cmd+S inside drawing canvas MUST still dispatch to Pica.
      const evK = new KeyboardEvent('keydown', {
        key: 'k',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      })
      canvasEl.dispatchEvent(evK)
      const evS = new KeyboardEvent('keydown', {
        key: 's',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      })
      canvasEl.dispatchEvent(evS)
      expect(ran).toEqual(['palette.toggle', 'file.save'])
      expect(evK.defaultPrevented).toBe(true)
      expect(evS.defaultPrevented).toBe(true)
    } finally {
      uninstall()
    }
  })
})
