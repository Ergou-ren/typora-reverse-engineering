// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createPdfFindPanel } from './findPanel'

function createPanel() {
  const callbacks = {
    onQueryChange: vi.fn(),
    onNext: vi.fn(),
    onPrevious: vi.fn(),
    onClose: vi.fn(),
  }
  const panel = createPdfFindPanel({ query: '', caseSensitive: false, wholeWord: false }, callbacks)
  document.body.appendChild(panel.dom)
  return { panel, callbacks }
}

describe('createPdfFindPanel IME composition', () => {
  it('does not commit or navigate during composition, then commits once at composition end', () => {
    const { panel, callbacks } = createPanel()
    try {
      panel.input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      panel.input.value = 'shenjing'
      panel.input.dispatchEvent(new Event('input', { bubbles: true }))
      expect(callbacks.onQueryChange).not.toHaveBeenCalled()

      panel.input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      )
      panel.input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      )
      expect(callbacks.onNext).not.toHaveBeenCalled()
      expect(callbacks.onClose).not.toHaveBeenCalled()

      panel.input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      expect(callbacks.onQueryChange).toHaveBeenCalledTimes(1)
      expect(callbacks.onQueryChange).toHaveBeenLastCalledWith({
        query: 'shenjing',
        caseSensitive: false,
        wholeWord: false,
      })

      panel.input.dispatchEvent(new Event('input', { bubbles: true }))
      expect(callbacks.onQueryChange).toHaveBeenCalledTimes(1)
    } finally {
      panel.dom.remove()
    }
  })
})
