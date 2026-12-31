// @vitest-environment jsdom
// Unit & interactive tests for Issue #138: sidebar drag-resize, 100px
// auto-collapse/expand threshold (Option A: min 160px, max 480px / 45% /
// stage >= 360px), zero per-frame React re-renders, no double-click reset,
// keyboard accessibility, and preserved pre-collapse width.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import {
  clampDualSidebarWidths,
  clampSidebarWidth,
  ICON_RAIL_WIDTH,
  maxSidebarWidth,
  resolveSidebarDrag,
  SIDEBAR_COLLAPSE_THRESHOLD,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_KEY_STEP,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  STAGE_MIN_WIDTH,
} from './sidebarResize'
import { dockRailPanel, getUi, setUi, subscribeUi, toggleRightSidebar } from './uiStore'
import { Sidebar } from './Sidebar'
import { createTreeModel } from './fileTree'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'
import { setLocale, resetLocaleForTests } from '../i18n'

function dispatchPointer(
  target: HTMLElement,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { clientX: number; button?: number; pointerId?: number },
): void {
  const Ctor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
  const ev = new Ctor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    button: init.button ?? 0,
  })
  Object.defineProperty(ev, 'pointerId', { value: init.pointerId ?? 1 })
  target.dispatchEvent(ev)
}

function makeStubs(): { controller: WorkspaceController; manager: CardManager } {
  const tree = createTreeModel(async () => [])
  const controller = {
    tree,
    openFolder: async () => {},
  } as unknown as WorkspaceController
  const manager = {
    cards: [],
    focused: null,
    onChange: () => () => {},
    onCardEvent: () => () => {},
    openUntitled: async () => null,
  } as unknown as CardManager
  return { controller, manager }
}

describe('sidebarResize pure helpers (Issue #138)', () => {
  it('enforces 100px collapse threshold and 160..480px bounds', () => {
    expect(SIDEBAR_DEFAULT_WIDTH).toBe(256)
    expect(SIDEBAR_MIN_WIDTH).toBe(160)
    expect(SIDEBAR_COLLAPSE_THRESHOLD).toBe(100)
    expect(SIDEBAR_MAX_WIDTH).toBe(480)

    expect(resolveSidebarDrag(99, 1280)).toEqual({ open: false, width: null })
    expect(resolveSidebarDrag(0, 1280)).toEqual({ open: false, width: null })
    expect(resolveSidebarDrag(-20, 1280)).toEqual({ open: false, width: null })

    expect(resolveSidebarDrag(100, 1280)).toEqual({ open: true, width: 160 })
    expect(resolveSidebarDrag(159, 1280)).toEqual({ open: true, width: 160 })
    expect(resolveSidebarDrag(220, 1280)).toEqual({ open: true, width: 220 })
    expect(resolveSidebarDrag(999, 1440)).toEqual({ open: true, width: 480 })
  })

  it('clamps dynamic maximum by 45% viewport width and stage >= 360px', () => {
    // 1000 * 0.45 = 450, 1000 - 44 - 360 = 596 -> max 450
    expect(maxSidebarWidth(1000)).toBe(450)
    expect(clampSidebarWidth(480, 1000)).toBe(450)

    // 600 * 0.45 = 270, 600 - 44 - 360 = 196 -> max 196 (protects stage >= 360px)
    expect(maxSidebarWidth(600)).toBe(196)
    expect(clampSidebarWidth(300, 600)).toBe(196)

    // Very narrow viewport floors at SIDEBAR_MIN_WIDTH (160)
    expect(maxSidebarWidth(480)).toBe(160)
    expect(clampSidebarWidth(300, 480)).toBe(160)
  })

  it('falls back to 256px on non-finite invalid inputs', () => {
    expect(clampSidebarWidth(Number.NaN)).toBe(256)
    expect(clampSidebarWidth(Number.POSITIVE_INFINITY)).toBe(256)
    expect(clampSidebarWidth(Number.NEGATIVE_INFINITY)).toBe(256)
    expect(resolveSidebarDrag(Number.NaN)).toEqual({ open: true, width: 256 })
  })

  it('protects stage >= 360px when both left and right sidebars are expanded (Issue #325)', () => {
    const vp = 1000
    // With right rail (44) + right drawer (260) occupied = 304 -> left max = 1000 - 44 - 304 - 360 = 292
    expect(maxSidebarWidth(vp, ICON_RAIL_WIDTH + 260)).toBe(292)
    expect(clampSidebarWidth(400, vp, ICON_RAIL_WIDTH + 260)).toBe(292)

    // Joint clamp trims both drawers fairly so stage retains >= 360px
    const joint = clampDualSidebarWidths(380, 380, {
      viewportWidth: 1000,
      leftOpen: true,
      rightOpen: true,
      rightRailVisible: true,
    })
    expect(joint.leftWidth).toBeGreaterThanOrEqual(SIDEBAR_MIN_WIDTH)
    expect(joint.rightWidth).toBeGreaterThanOrEqual(SIDEBAR_MIN_WIDTH)
    expect(1000 - ICON_RAIL_WIDTH * 2 - joint.leftWidth - joint.rightWidth).toBeGreaterThanOrEqual(
      STAGE_MIN_WIDTH,
    )

    // Live store transition: docking a panel to the right while left is wide (420px)
    // on a 1000px viewport IMMEDIATELY clamps both drawers so stage >= 360px
    const prevInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
    try {
      setUi({
        sidebarOpen: true,
        sidebarWidth: 420,
        sidebarRailOrder: ['home', 'search', 'sessions', 'git'],
        rightRailOrder: [],
        rightSidebarOpen: false,
        rightSidebarWidth: 256,
      })
      dockRailPanel('git', 'right')
      const afterDock = getUi()
      expect(afterDock.sidebarOpen).toBe(true)
      expect(afterDock.rightSidebarOpen).toBe(true)
      expect(
        1000 - ICON_RAIL_WIDTH * 2 - afterDock.sidebarWidth - afterDock.rightSidebarWidth,
      ).toBeGreaterThanOrEqual(STAGE_MIN_WIDTH)

      // Expanding right sidebar via toggleRightSidebar() while left was widened also clamps immediately
      toggleRightSidebar() // collapse right
      setUi({ sidebarWidth: 440, rightSidebarWidth: 300 })
      toggleRightSidebar() // re-open right
      const afterReopen = getUi()
      expect(afterReopen.rightSidebarOpen).toBe(true)
      expect(
        1000 - ICON_RAIL_WIDTH * 2 - afterReopen.sidebarWidth - afterReopen.rightSidebarWidth,
      ).toBeGreaterThanOrEqual(STAGE_MIN_WIDTH)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevInnerWidth })
      setUi({
        sidebarRailOrder: ['home', 'search', 'sessions', 'git'],
        rightRailOrder: [],
        rightSidebarOpen: false,
        sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
        rightSidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      })
    }
  })
})

describe('Sidebar drag-resize & 100px auto-collapse/expand interaction (Issue #138)', () => {
  let root: Root | null = null
  let host: HTMLDivElement

  beforeEach(() => {
    resetLocaleForTests()
    setLocale('zh')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    setUi({
      sidebarOpen: true,
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      sidebarPanel: 'home',
      homeTab: 'files',
      focusMode: false,
    })
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    document.body.classList.remove('wb-resizing-col')
    setUi({ sidebarOpen: true, sidebarWidth: SIDEBAR_DEFAULT_WIDTH, focusMode: false })
  })

  function renderSidebar() {
    const { controller, manager } = makeStubs()
    act(() => {
      root = createRoot(host)
      root.render(createElement(Sidebar, { controller, manager }))
    })
    const iconRail = host.querySelector<HTMLElement>('.wb-iconrail')!
    const sidebar = host.querySelector<HTMLElement>('.wb-sidebar')!
    const resizer = host.querySelector<HTMLElement>('.wb-sidebar-resizer')!
    // Stub icon rail right edge at 44px so clientX - 44 == rawWidth.
    iconRail.getBoundingClientRect = () =>
      ({ left: 0, right: 44, top: 0, bottom: 800, width: 44, height: 800 }) as DOMRect
    return { iconRail, sidebar, resizer }
  }

  it('drags to resize via CSS var with zero per-frame uiStore updates, then commits on pointerup', () => {
    const { sidebar, resizer } = renderSidebar()
    let uiCommits = 0
    const unsub = subscribeUi(() => {
      uiCommits++
    })
    try {
      act(() => {
        dispatchPointer(resizer, 'pointerdown', { clientX: 44 + 256 })
      })
      expect(sidebar.classList.contains('resizing')).toBe(true)
      expect(document.body.classList.contains('wb-resizing-col')).toBe(true)

      act(() => {
        dispatchPointer(resizer, 'pointermove', { clientX: 44 + 300 })
        dispatchPointer(resizer, 'pointermove', { clientX: 44 + 340 })
      })
      // Live CSS var updates directly without triggering React uiStore commits!
      expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('340px')
      expect(uiCommits).toBe(0)

      act(() => {
        dispatchPointer(resizer, 'pointerup', { clientX: 44 + 340 })
      })
      expect(sidebar.classList.contains('resizing')).toBe(false)
      expect(document.body.classList.contains('wb-resizing-col')).toBe(false)
      expect(getUi().sidebarWidth).toBe(340)
      expect(uiCommits).toBe(1)
    } finally {
      unsub()
    }
  })

  it('auto-collapses below 100px while preserving pre-collapse width and auto-expands >= 100px from collapsed', () => {
    setUi({ sidebarOpen: true, sidebarWidth: 320 })
    const { sidebar, resizer } = renderSidebar()

    // Drag left across 100px -> auto-collapses, keeping sidebarWidth = 320 intact.
    act(() => {
      dispatchPointer(resizer, 'pointerdown', { clientX: 44 + 320 })
      dispatchPointer(resizer, 'pointermove', { clientX: 44 + 90 })
      dispatchPointer(resizer, 'pointerup', { clientX: 44 + 90 })
    })
    expect(getUi().sidebarOpen).toBe(false)
    expect(getUi().sidebarWidth).toBe(320)
    expect(sidebar.classList.contains('collapsed')).toBe(true)
    // CSS var restored to pre-collapse width so next ⌘\ restores 320px.
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('320px')

    // From collapsed state, drag right past 100px -> auto-expands to >= 160px.
    act(() => {
      dispatchPointer(resizer, 'pointerdown', { clientX: 44 })
      dispatchPointer(resizer, 'pointermove', { clientX: 44 + 110 })
    })
    expect(getUi().sidebarOpen).toBe(true)
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('160px')

    // Continue dragging right to 240px and release -> persists 240px.
    act(() => {
      dispatchPointer(resizer, 'pointermove', { clientX: 44 + 240 })
      dispatchPointer(resizer, 'pointerup', { clientX: 44 + 240 })
    })
    expect(getUi().sidebarOpen).toBe(true)
    expect(getUi().sidebarWidth).toBe(240)
  })

  it('supports crossing 100px back and forth in one drag without releasing', () => {
    const { sidebar, resizer } = renderSidebar()
    act(() => {
      dispatchPointer(resizer, 'pointerdown', { clientX: 44 + 256 })
      dispatchPointer(resizer, 'pointermove', { clientX: 44 + 60 })
    })
    expect(getUi().sidebarOpen).toBe(false)

    act(() => {
      dispatchPointer(resizer, 'pointermove', { clientX: 44 + 210 })
    })
    expect(getUi().sidebarOpen).toBe(true)
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('210px')

    act(() => {
      dispatchPointer(resizer, 'pointerup', { clientX: 44 + 210 })
    })
    expect(getUi().sidebarWidth).toBe(210)
  })

  it('does NOT reset width on double-click and supports keyboard ArrowLeft/ArrowRight/Enter', () => {
    setUi({ sidebarOpen: true, sidebarWidth: 340 })
    const { resizer } = renderSidebar()

    // Double-click must NOT reset width back to 256px.
    act(() => {
      resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(getUi().sidebarWidth).toBe(340)

    // Keyboard ArrowRight / ArrowLeft adjust by ±16px.
    act(() => {
      resizer.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
      )
    })
    expect(getUi().sidebarWidth).toBe(340 + SIDEBAR_KEY_STEP)

    act(() => {
      resizer.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }),
      )
    })
    expect(getUi().sidebarWidth).toBe(340)

    // Enter toggles open/collapsed while preserving width.
    act(() => {
      resizer.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    expect(getUi().sidebarOpen).toBe(false)
    expect(getUi().sidebarWidth).toBe(340)
  })
})
