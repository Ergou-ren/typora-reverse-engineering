// @vitest-environment jsdom
import { history, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom lacks Range.prototype.getClientRects used by CM6 layout measurement ticks.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
}

import { browserPlatform, clearBrowserMockCodex, seedBrowserMockCodex } from '../platform/browser'
import type { Platform } from '../platform/types'
import { __setSettingsForTest } from '../settings/store'
import {
  connectAntigravity,
  getAntigravityState,
  resetAntigravityStoreForTest,
} from './antigravityStore'
import { resetAgentHandoffForTest } from './agentHandoff'
import { agentHandoffCommands } from './agentHandoffCommands'
import type { CardManager } from './cardManager'
import { connectCodex, getCodexState, resetCodexStoreForTest } from './codexStore'
import { EditorContextMenu } from './EditorContextMenu'
import { getUi, setUi } from './uiStore'

describe('EditorContextMenu (Scheme 1) & ADR 0002 agent handoff commands (Issue #336)', () => {
  let host: HTMLDivElement
  let editorParent: HTMLDivElement
  let root: Root | null = null
  let activeViews: EditorView[] = []
  let clipboardBuf = ''

  const mockPlat: Platform = {
    ...browserPlatform,
    readClipboardText: vi.fn(async () => clipboardBuf),
    writeClipboardText: vi.fn(async (text: string) => {
      clipboardBuf = text
      return true
    }),
    antigravityConnect: vi.fn(async (workspaceRoot: string) => ({
      connected: true,
      workspaceRoot,
      protocolVersion: 1,
      agentName: 'Antigravity ACP Server',
      agentVersion: '1.6.1',
      sandboxEnabled: true,
      sessionId: 'sess-1',
      sessions: [{ sessionId: 'sess-1', title: 'Session 1', cwd: workspaceRoot, updatedAt: null }],
      availableModels: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: null }],
      currentModelId: 'gemini-3-pro',
    })),
    antigravityPromptStart: vi.fn(async (_ws: string, sessionId: string) => ({
      turnId: 'turn-agy-1',
      sessionId,
    })),
  }

  beforeEach(() => {
    clipboardBuf = ''
    clearBrowserMockCodex()
    resetCodexStoreForTest()
    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
    __setSettingsForTest({ 'agent.defaultTarget': 'lastActive' })
    setUi({
      workspaceRoot: '/ws',
      sidebarOpen: false,
      sidebarPanel: 'home',
      rightSidebarOpen: false,
      rightSidebarPanel: null,
      sidebarRailOrder: ['home', 'search', 'sessions', 'git', 'agent'],
      rightRailOrder: [],
      activeAgentEngine: 'antigravity',
    })
    host = document.createElement('div')
    editorParent = document.createElement('div')
    document.body.appendChild(editorParent)
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    for (const v of activeViews) v.destroy()
    activeViews = []
    host.remove()
    editorParent.remove()
    resetCodexStoreForTest()
    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
    clearBrowserMockCodex()
  })

  function makeMarkdownManager(opts?: {
    docPath?: string | null
    docText?: string
    selFrom?: number
    selTo?: number
    readOnly?: boolean
  }) {
    const docText = opts?.docText ?? '# Spec\nLine two content\nLine three content\nLine four'
    const view = new EditorView({
      parent: editorParent,
      state: EditorState.create({
        doc: docText,
        selection:
          opts?.selFrom !== undefined && opts?.selTo !== undefined
            ? { anchor: opts.selFrom, head: opts.selTo }
            : undefined,
        extensions: [history(), ...(opts?.readOnly ? [EditorState.readOnly.of(true)] : [])],
      }),
    })
    activeViews.push(view)
    const listeners = new Set<() => void>()
    const card = {
      kind: 'markdown',
      path: () => (opts?.docPath === undefined ? '/ws/docs/spec.md' : opts.docPath),
      title: () => 'spec.md',
      view,
      previewView: null,
      activeEditor: () => view,
    }
    const manager = {
      focused: card,
      lastMarkdownCard: card,
      onChange: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    } as unknown as CardManager

    const setSelection = (from: number, to: number) => {
      view.dispatch({ selection: { anchor: from, head: to } })
    }
    return { manager, card, view, setSelection }
  }

  function openContextMenu(targetEl: HTMLElement, x = 220, y = 180) {
    const ev = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    })
    act(() => {
      targetEl.dispatchEvent(ev)
    })
    return ev
  }

  it('keeps the writing canvas 100% quiet on selection and opens Scheme 1 menu only on right-click, supporting Cut/Copy/Paste/Select All with ⌘Z undo', async () => {
    const docText = '# Spec\nLine two content\nLine three content\nLine four'
    const selFrom = docText.indexOf('Line two')
    const selTo = docText.indexOf('Line two content') + 'Line two content'.length
    const { manager, view, setSelection } = makeMarkdownManager({ docText, selFrom, selTo })

    root = createRoot(host)
    act(() => {
      root!.render(<EditorContextMenu manager={manager} platform={mockPlat} />)
    })

    // Selecting text (pointerup / keyup) must NEVER pop up any floating bar or menu.
    act(() => {
      view.dom.dispatchEvent(new Event('pointerup', { bubbles: true }))
      view.dom.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true }))
    })
    expect(document.body.querySelector('[data-testid="editor-context-menu"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="agent-selection-bar"]')).toBeNull()

    // Right-click with empty selection -> Cut and Copy are disabled; Paste and Select All enabled.
    setSelection(selFrom, selFrom)
    const emptyEv = openContextMenu(view.dom)
    expect(emptyEv.defaultPrevented).toBe(true)
    const menuEmpty = document.body.querySelector('[data-testid="editor-context-menu"]')!
    expect(menuEmpty.classList.contains('wb-ftmenu')).toBe(true)
    expect(menuEmpty.querySelector<HTMLButtonElement>('[data-menu-action="cut"]')!.disabled).toBe(
      true,
    )
    expect(menuEmpty.querySelector<HTMLButtonElement>('[data-menu-action="copy"]')!.disabled).toBe(
      true,
    )
    expect(menuEmpty.querySelector<HTMLButtonElement>('[data-menu-action="paste"]')!.disabled).toBe(
      false,
    )
    // Cursor line badge shows L2.
    expect(
      menuEmpty.querySelector('[data-menu-action="send-antigravity"] .wb-ftmenu-ext')?.textContent,
    ).toBe('L2')

    // Click Select All -> selects entire document.
    await act(async () => {
      menuEmpty.querySelector<HTMLButtonElement>('[data-menu-action="select-all"]')!.click()
      await Promise.resolve()
    })
    expect(view.state.selection.main.from).toBe(0)
    expect(view.state.selection.main.to).toBe(docText.length)
    expect(document.body.querySelector('[data-testid="editor-context-menu"]')).toBeNull()

    // Select "Line two content" and Copy via context menu.
    setSelection(selFrom, selTo)
    openContextMenu(view.dom)
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="copy"]')!.click()
      await Promise.resolve()
    })
    expect(clipboardBuf).toBe('Line two content')
    expect(view.state.doc.toString()).toBe(docText)

    // Cut via context menu -> deletes range in CM6 history, reversible in one undo step.
    openContextMenu(view.dom)
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="cut"]')!.click()
      await Promise.resolve()
    })
    expect(clipboardBuf).toBe('Line two content')
    expect(view.state.doc.toString()).toBe('# Spec\n\nLine three content\nLine four')
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(docText)

    // Paste via context menu at cursor -> inserts via CM6 transaction and supports ⌘Z undo.
    clipboardBuf = 'INSERTED '
    setSelection(selFrom, selFrom)
    openContextMenu(view.dom)
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="paste"]')!.click()
      await Promise.resolve()
    })
    expect(view.state.doc.toString()).toContain('INSERTED Line two content')
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(docText)
  })

  it('sends exact line range directly to Antigravity or Codex and runs 3 cascading submenu presets via preferred Agent', async () => {
    const docText = '# Spec\nLine two content\nLine three content\nLine four'
    const selFrom = docText.indexOf('Line two')
    const selTo = docText.indexOf('Line three content') + 'Line three content'.length
    const { manager, view } = makeMarkdownManager({ docText, selFrom, selTo })

    await connectAntigravity('/ws', mockPlat)
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.181.0',
      threads: [
        {
          id: 'thr-1',
          title: 'Review',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws',
        },
      ],
    })
    await connectCodex('/ws', mockPlat)

    root = createRoot(host)
    act(() => {
      root!.render(<EditorContextMenu manager={manager} platform={mockPlat} />)
    })

    // 1. One-click "发送到 Antigravity" with L2–L3 badge (fills composer without auto-sending).
    openContextMenu(view.dom)
    expect(
      document.body.querySelector('[data-menu-action="send-antigravity"] .wb-ftmenu-ext')
        ?.textContent,
    ).toBe('L2–L3')
    expect(
      document.body.querySelector('[data-menu-action="send-codex"] .wb-ftmenu-ext')?.textContent,
    ).toBe('L2–L3')

    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[data-menu-action="send-antigravity"]')!
        .click()
      await Promise.resolve()
    })
    expect(getUi().sidebarOpen).toBe(true)
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('antigravity')
    expect(getAntigravityState().composerAttachments).toEqual([
      { relPath: 'docs/spec.md', startLine: 2, endLine: 3 },
    ])

    // 2. One-click "发送到 Codex" with exact path, lines 2-3, and excerpt.
    openContextMenu(view.dom)
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="send-codex"]')!.click()
      await Promise.resolve()
    })
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('codex')
    expect(getCodexState().composerContexts).toEqual([
      {
        path: 'docs/spec.md',
        startLine: 2,
        endLine: 3,
        excerpt: 'Line two content\nLine three content',
      },
    ])

    // 3. Cascading submenu "让 Agent 处理 ▸" -> Polish / Verify / Explain route via default preferred Agent.
    __setSettingsForTest({ 'agent.defaultTarget': 'antigravity' })
    for (const actionId of ['preset-polish', 'preset-verify', 'preset-explain'] as const) {
      openContextMenu(view.dom)
      act(() => {
        document.body
          .querySelector<HTMLButtonElement>('[data-menu-action="agent-presets"]')!
          .click()
      })
      const submenu = document.body.querySelector('[data-testid="editor-context-submenu"]')
      expect(submenu).not.toBeNull()
      expect(submenu!.classList.contains('wb-ftmenu-sub')).toBe(true)
      await act(async () => {
        submenu!.querySelector<HTMLButtonElement>(`[data-menu-action="${actionId}"]`)!.click()
        await Promise.resolve()
      })
      expect(document.body.querySelector('[data-testid="editor-context-menu"]')).toBeNull()
    }

    const sid = getAntigravityState().activeSessionId!
    const agyMsgs = getAntigravityState().messagesBySession[sid]
    expect(agyMsgs.length).toBeGreaterThanOrEqual(1)
    expect(agyMsgs[0].fileRefs).toEqual([{ relPath: 'docs/spec.md', startLine: 2, endLine: 3 }])
  })

  it('strictly yields to image resize context menus and supports keyboard navigation + Escape dismissal', () => {
    const docText = '# Spec\nLine two content\nLine three content'
    const selFrom = docText.indexOf('Line two')
    const selTo = docText.indexOf('Line two content') + 'Line two content'.length
    const { manager, view } = makeMarkdownManager({ docText, selFrom, selTo })

    root = createRoot(host)
    act(() => {
      root!.render(<EditorContextMenu manager={manager} platform={mockPlat} />)
    })

    // 1. Image frame inside editor -> must yield completely without opening editor menu.
    const imgFrame = document.createElement('span')
    imgFrame.className = 'wb-image-frame'
    const img = document.createElement('img')
    imgFrame.appendChild(img)
    view.dom.appendChild(imgFrame)

    const imgEv = openContextMenu(img)
    expect(imgEv.defaultPrevented).toBe(false)
    expect(document.body.querySelector('[data-testid="editor-context-menu"]')).toBeNull()

    // 2. Pre-prevented contextmenu event -> must also yield.
    const prePrevented = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 120,
    })
    prePrevented.preventDefault()
    act(() => {
      view.dom.dispatchEvent(prePrevented)
    })
    expect(document.body.querySelector('[data-testid="editor-context-menu"]')).toBeNull()

    // 3. Keyboard navigation: End jumps to submenu trigger, ArrowRight opens submenu,
    //    Escape closes submenu first, second Escape closes primary menu.
    openContextMenu(view.dom)
    const layer = document.body.querySelector<HTMLDivElement>(
      '[data-testid="editor-context-menu-layer"]',
    )!
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.body.querySelector('[data-testid="editor-context-submenu"]')).not.toBeNull()

    // First Escape collapses submenu, primary menu remains open.
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[data-testid="editor-context-submenu"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="editor-context-menu"]')).not.toBeNull()

    // Second Escape dismisses primary menu cleanly.
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[data-testid="editor-context-menu"]')).toBeNull()
  })

  it('registers ADR 0002 Mod-Shift-l binding and attaches selection or whole file when selection is empty', async () => {
    const docText = '# Spec\nLine two content\nLine three content'
    const { manager, setSelection } = makeMarkdownManager({
      docText,
      selFrom: 0,
      selTo: 0,
    })

    const { commands, bindings } = agentHandoffCommands({
      getManager: () => manager,
      platform: browserPlatform,
    })
    expect(bindings).toEqual([{ key: 'Mod-Shift-l', command: 'agent.askSelection' }])
    expect(commands.map((c) => c.id)).toEqual([
      'agent.askSelection',
      'agent.polishSelection',
      'agent.verifySelection',
      'agent.explainSelection',
      'agent.attachActiveFile',
      'agent.summarizeActiveFile',
      'agent.proofreadActiveFile',
    ])

    // With empty selection, ⌘⇧L safely attaches the whole active Markdown file to preferred Agent.
    const askCmd = commands.find((c) => c.id === 'agent.askSelection')!
    await act(async () => {
      askCmd.run({ editor: null, card: null })
      await Promise.resolve()
    })
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('antigravity')
    expect(getAntigravityState().composerAttachments).toEqual([{ relPath: 'docs/spec.md' }])

    // With a selection, ⌘⇧L attaches exact line range.
    const from = docText.indexOf('Line two')
    const to = docText.indexOf('Line three') + 'Line three'.length
    setSelection(from, to)
    await act(async () => {
      askCmd.run({ editor: null, card: null })
      await Promise.resolve()
    })
    expect(getAntigravityState().composerAttachments).toContainEqual({
      relPath: 'docs/spec.md',
      startLine: 2,
      endLine: 3,
    })
  })
})
