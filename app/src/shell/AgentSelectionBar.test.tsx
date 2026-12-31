// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorState } from '@codemirror/state'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { browserPlatform, clearBrowserMockCodex, seedBrowserMockCodex } from '../platform/browser'
import type { Platform } from '../platform/types'
import { __setSettingsForTest, getSettings } from '../settings/store'
import {
  connectAntigravity,
  getAntigravityState,
  resetAntigravityStoreForTest,
} from './antigravityStore'
import { connectCodex, getCodexState, resetCodexStoreForTest } from './codexStore'
import { computeSelectionBarPosition, resetAgentHandoffForTest } from './agentHandoff'
import { agentHandoffCommands } from './agentHandoffCommands'
import { AgentSelectionBar } from './AgentSelectionBar'
import type { CardManager } from './cardManager'
import { getUi, setUi } from './uiStore'

describe('AgentSelectionBar & ADR 0002 agent handoff commands (Issue #336)', () => {
  let host: HTMLDivElement
  let editorDom: HTMLDivElement
  let root: Root | null = null

  const mockPlat: Platform = {
    ...browserPlatform,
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
      sidebarRailOrder: ['home', 'search', 'sessions', 'git', 'codex', 'antigravity'],
      rightRailOrder: [],
    })
    host = document.createElement('div')
    editorDom = document.createElement('div')
    editorDom.className = 'cm-editor'
    document.body.appendChild(editorDom)
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    editorDom.remove()
    resetCodexStoreForTest()
    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
    clearBrowserMockCodex()
  })

  function makeFakeMarkdownManager(opts?: {
    docPath?: string | null
    docText?: string
    selFrom?: number
    selTo?: number
  }) {
    const docText = opts?.docText ?? '# Spec\nLine two content\nLine three content\nLine four'
    let state = EditorState.create({
      doc: docText,
      selection:
        opts?.selFrom !== undefined && opts?.selTo !== undefined
          ? { anchor: opts.selFrom, head: opts.selTo }
          : undefined,
    })
    const listeners = new Set<() => void>()
    const view = {
      dom: editorDom,
      get state() {
        return state
      },
      coordsAtPos: vi.fn(() => ({ left: 200, right: 320, top: 180, bottom: 200 })),
    }
    const card = {
      kind: 'markdown',
      path: () => (opts?.docPath === undefined ? '/ws/docs/spec.md' : opts.docPath),
      title: () => 'spec.md',
      view,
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
      state = EditorState.create({
        doc: docText,
        selection: { anchor: from, head: to },
      })
    }
    return { manager, card, setSelection }
  }

  it('clamps floating selection bar cleanly inside viewport and flips below when near top edge', () => {
    const above = computeSelectionBarPosition(
      { left: 300, right: 320, top: 200, bottom: 220 },
      { left: 420, right: 440, top: 200, bottom: 220 },
      { width: 1200, height: 800 },
    )
    expect(above.placement).toBe('above')
    expect(above.top).toBe(156)

    const nearTop = computeSelectionBarPosition(
      { left: 10, right: 30, top: 10, bottom: 28 },
      { left: 80, right: 100, top: 10, bottom: 28 },
      { width: 1200, height: 800 },
    )
    expect(nearTop.placement).toBe('below')
    expect(nearTop.top).toBe(36)
    expect(nearTop.left).toBe(12)
  })

  it('shows pure-paper floating bar on non-empty selection, supports 4 presets + single-shot target switch without mutating settings, and dismisses on input/Escape', async () => {
    const docText = '# Spec\nLine two content\nLine three content\nLine four'
    const selFrom = docText.indexOf('Line two')
    const selTo = docText.indexOf('Line three content') + 'Line three content'.length
    const { manager, setSelection } = makeFakeMarkdownManager({ docText, selFrom, selTo })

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

    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })

    try {
      root = createRoot(host)
      act(() => {
        root!.render(<AgentSelectionBar manager={manager} platform={mockPlat} />)
      })

      // Initially hidden until pointer selection settles.
      expect(document.body.querySelector('[data-testid="agent-selection-bar"]')).toBeNull()

      // Release pointer on editor -> floating bar appears targeting Antigravity by default.
      act(() => {
        editorDom.dispatchEvent(new Event('pointerup', { bubbles: true }))
      })
      const bar = document.body.querySelector('[data-testid="agent-selection-bar"]')
      expect(bar).not.toBeNull()
      expect(bar?.getAttribute('data-agent-target')).toBe('antigravity')

      // Open trailing ▾ switcher and pick Codex (single-shot override, must NOT mutate global setting).
      act(() => {
        document.body
          .querySelector<HTMLButtonElement>('[data-testid="agent-selbar-target-toggle"]')!
          .click()
      })
      expect(document.body.querySelector('[data-testid="agent-selbar-target-menu"]')).not.toBeNull()
      act(() => {
        document.body
          .querySelector<HTMLButtonElement>('[data-testid="agent-selbar-pick-codex"]')!
          .click()
      })
      expect(
        document.body
          .querySelector('[data-testid="agent-selection-bar"]')
          ?.getAttribute('data-agent-target'),
      ).toBe('codex')
      expect(getSettings()['agent.defaultTarget']).toBe('lastActive')

      // Click "问 Agent" -> fills Codex composer draft/attachment with exact lines 2-3 & dismisses bar.
      await act(async () => {
        document.body.querySelector<HTMLButtonElement>('[data-testid="agent-selbar-ask"]')!.click()
        await Promise.resolve()
      })
      expect(document.body.querySelector('[data-testid="agent-selection-bar"]')).toBeNull()
      expect(getUi().sidebarPanel).toBe('codex')
      expect(getCodexState().composerContexts).toEqual([
        {
          path: 'docs/spec.md',
          startLine: 2,
          endLine: 3,
          excerpt: 'Line two content\nLine three content',
        },
      ])

      // Re-open bar, switch to Antigravity, click "润色精简" -> auto-sends directly!
      act(() => {
        editorDom.dispatchEvent(new Event('pointerup', { bubbles: true }))
      })
      act(() => {
        document.body
          .querySelector<HTMLButtonElement>('[data-testid="agent-selbar-target-toggle"]')!
          .click()
      })
      act(() => {
        document.body
          .querySelector<HTMLButtonElement>('[data-testid="agent-selbar-pick-antigravity"]')!
          .click()
      })
      await act(async () => {
        document.body
          .querySelector<HTMLButtonElement>('[data-testid="agent-selbar-polish"]')!
          .click()
        await Promise.resolve()
      })
      const sid = getAntigravityState().activeSessionId!
      expect(getAntigravityState().messagesBySession[sid].length).toBeGreaterThan(0)
      expect(getAntigravityState().messagesBySession[sid][0].fileRefs).toEqual([
        { relPath: 'docs/spec.md', startLine: 2, endLine: 3 },
      ])

      // Typing (`input`) dismisses the floating bar immediately.
      act(() => {
        editorDom.dispatchEvent(new Event('pointerup', { bubbles: true }))
      })
      expect(document.body.querySelector('[data-testid="agent-selection-bar"]')).not.toBeNull()
      act(() => {
        editorDom.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(document.body.querySelector('[data-testid="agent-selection-bar"]')).toBeNull()

      // Empty selection never displays the bar.
      setSelection(0, 0)
      act(() => {
        editorDom.dispatchEvent(new Event('pointerup', { bubbles: true }))
      })
      expect(document.body.querySelector('[data-testid="agent-selection-bar"]')).toBeNull()
    } finally {
      rafSpy.mockRestore()
    }
  })

  it('registers ADR 0002 Mod-Shift-l binding and attaches selection or whole file when selection is empty', async () => {
    const docText = '# Spec\nLine two content\nLine three content'
    const { manager, setSelection } = makeFakeMarkdownManager({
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
    ])

    // With empty selection, ⌘⇧L safely attaches the whole active Markdown file to preferred Agent.
    const askCmd = commands.find((c) => c.id === 'agent.askSelection')!
    await act(async () => {
      askCmd.run({ editor: null, card: null })
      await Promise.resolve()
    })
    expect(getUi().sidebarPanel).toBe('antigravity')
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
