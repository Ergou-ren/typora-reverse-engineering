// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { Shelf } from './Shelf'
import { platform } from '../../platform'
import { __setSettingsForTest } from '../../settings/store'
import { getUi, setUi } from '../uiStore'
import { t, setLocale, resetLocaleForTests } from '../../i18n'
import type { CardManager } from '../cardManager'

function makeManager(shelf: string[] = ['c1']) {
  const card = {
    kind: 'markdown' as const,
    title: () => 'notes.md',
    path: () => '/ws/notes.md',
  }
  return {
    shelf,
    byId: () => card,
    snapshots: new Map<string, { url: string }>(),
    focused: null,
    onChange: () => () => {},
    closeShelfCard: vi.fn(),
    cardId: () => 'stage',
    hostFor: () => null,
    captureSnapshot: vi.fn(async () => {}),
    swapIn: vi.fn(async () => {}),
  } as unknown as CardManager & { swapIn: ReturnType<typeof vi.fn> }
}

describe('Shelf preference demos', () => {
  let handler: ((payload: unknown) => void) | null = null
  let root: Root | null = null
  let container: HTMLDivElement

  function mount(manager: CardManager) {
    const stage = document.createElement('div')
    Object.defineProperty(stage, 'clientHeight', { value: 600 })
    act(() => {
      root = createRoot(container)
      root.render(<Shelf manager={manager} stageRef={{ current: stage }} />)
    })
  }

  beforeEach(() => {
    __setSettingsForTest({})
    setLocale('en')
    setUi({ toast: null })
    handler = null
    vi.spyOn(platform, 'onAppEvent').mockImplementation((name, cb) => {
      if (name === 'prefs-preview') handler = cb
      return () => {}
    })
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    if (root) act(() => root!.unmount())
    root = null
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
    resetLocaleForTests()
  })

  it('reveals the shelf and walks the highlight for kind=thumbs', () => {
    vi.useFakeTimers()
    mount(makeManager())
    // Startup peek reveals the shelf for 1.4s (+380ms retract grace).
    act(() => vi.advanceTimersByTime(2000))
    expect(container.querySelector('.wb-shelfedge')).toBeTruthy()
    expect(container.querySelector('.wb-shelf')?.classList.contains('revealed')).toBe(false)

    act(() => handler!({ kind: 'thumbs' }))
    expect(container.querySelector('.wb-shelf')?.classList.contains('revealed')).toBe(true)
    expect(container.querySelector('.wb-shelfedge')).toBeNull()

    act(() => vi.advanceTimersByTime(420))
    expect(container.querySelector('.wb-shelfthumb')?.classList.contains('selected')).toBe(true)
    act(() => vi.advanceTimersByTime(420))
    expect(container.querySelector('.wb-shelfthumb')?.classList.contains('selected')).toBe(false)
  })

  it('keeps a demo-pressed shelf revealed while the startup peek retract is pending', () => {
    vi.useFakeTimers()
    mount(makeManager())
    // Startup peek is still running (1.4s reveal + 380ms retract grace).
    act(() => vi.advanceTimersByTime(200))
    act(() => handler!({ kind: 'thumbs' }))
    act(() => vi.advanceTimersByTime(2000))
    expect(container.querySelector('.wb-shelf')?.classList.contains('revealed')).toBe(true)
  })

  it('restarts the highlight walk when the demo is pressed again', () => {
    vi.useFakeTimers()
    mount(makeManager(['c1', 'c2']))
    act(() => vi.advanceTimersByTime(2000))
    act(() => handler!({ kind: 'thumbs' }))
    act(() => vi.advanceTimersByTime(420))
    const thumbs = container.querySelectorAll('.wb-shelfthumb')
    expect(thumbs[0].classList.contains('selected')).toBe(true)

    act(() => handler!({ kind: 'thumbs' }))
    act(() => vi.advanceTimersByTime(420))
    // The old walk was stopped, so the second slot is not selected yet.
    expect(container.querySelectorAll('.wb-shelfthumb')[1].classList.contains('selected')).toBe(
      false,
    )
    act(() => vi.advanceTimersByTime(420))
    expect(container.querySelectorAll('.wb-shelfthumb')[1].classList.contains('selected')).toBe(
      true,
    )
  })

  it('swaps the first shelved card in for kind=swap', async () => {
    const manager = makeManager()
    mount(manager)
    await act(async () => {
      handler!({ kind: 'swap' })
    })
    expect(manager.swapIn).toHaveBeenCalledWith('c1')
  })

  it('shows a hint instead of staying silent when the shelf is empty', () => {
    vi.useFakeTimers()
    mount(makeManager([]))
    act(() => handler!({ kind: 'thumbs' }))
    expect(getUi().toast).toBe(t('shelf.empty'))
    act(() => handler!({ kind: 'swap' }))
    expect(getUi().toast).toBe(t('shelf.empty'))
  })

  it('hovering a thumbnail never triggers captureSnapshot, and clicking clears hover preview and skips duplicate swapIn recapture (Issue #79)', async () => {
    const focused = {
      kind: 'markdown' as const,
      title: () => 'active.md',
      path: () => '/ws/active.md',
    }
    const manager = makeManager(['c1'])
    ;(manager as unknown as { focused: unknown }).focused = focused
    const stage = document.createElement('div')
    Object.defineProperty(stage, 'clientHeight', { value: 600 })
    stage.classList.add('wb-swapping')

    let swappingClearedBeforeCapture = false
    manager.captureSnapshot = vi.fn(async () => {
      swappingClearedBeforeCapture = !stage.classList.contains('wb-swapping')
    })

    act(() => {
      root = createRoot(container)
      root.render(<Shelf manager={manager} stageRef={{ current: stage }} />)
    })

    // Hover thumbnail slot -> preview popup appears, captureSnapshot is NOT called.
    const slot = container.querySelector('.wb-shelfslot') as HTMLElement
    expect(slot).toBeTruthy()
    act(() => {
      slot.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelfpreview')).toBeTruthy()
    expect(manager.captureSnapshot).not.toHaveBeenCalled()

    // Click thumbnail -> preview clears, wb-swapping is cleared before capture,
    // captureSnapshot runs once, and swapIn receives skipOutgoingSnapshot: true.
    await act(async () => {
      slot.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelfpreview')).toBeNull()
    expect(swappingClearedBeforeCapture).toBe(true)
    expect(manager.captureSnapshot).toHaveBeenCalledTimes(1)
    expect(manager.captureSnapshot).toHaveBeenCalledWith(focused)
    expect(manager.swapIn).toHaveBeenCalledWith('c1', { skipOutgoingSnapshot: true })
  })
})
