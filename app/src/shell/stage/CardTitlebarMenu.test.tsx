// @vitest-environment jsdom
import { EditorState } from '@codemirror/state'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { t } from '../../i18n'
import { browserPlatform, clearBrowserMockCodex } from '../../platform/browser'
import { __setSettingsForTest } from '../../settings/store'
import * as agentHandoff from '../agentHandoff'
import { agentHandoffCommands, extractCardFileAttachment } from '../agentHandoffCommands'
import { getAntigravityState, resetAntigravityStoreForTest } from '../antigravityStore'
import type { CardManager } from '../cardManager'
import { getCodexState, resetCodexStoreForTest } from '../codexStore'
import type { CardInstance } from '../types'
import { getUi, setUi } from '../uiStore'
import { Stage } from './Stage'

describe('Stage card titlebar "Send to Agent ▸" & ADR 0002 active-file commands (Issue #337)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    clearBrowserMockCodex()
    resetCodexStoreForTest()
    resetAntigravityStoreForTest()
    agentHandoff.resetAgentHandoffForTest()
    __setSettingsForTest({ 'agent.defaultTarget': 'lastActive' })
    setUi({
      workspaceRoot: '/ws',
      focusMode: false,
      sidebarOpen: false,
      sidebarPanel: 'home',
      rightSidebarOpen: false,
      rightSidebarPanel: null,
      sidebarRailOrder: ['home', 'search', 'sessions', 'git', 'agent'],
      rightRailOrder: [],
      activeAgentEngine: 'antigravity',
      notifications: [],
      toast: null,
    })
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    resetCodexStoreForTest()
    resetAntigravityStoreForTest()
    agentHandoff.resetAgentHandoffForTest()
    clearBrowserMockCodex()
  })

  function makeCard(opts: {
    id: string
    kind: string
    title: string
    path: string | null
    docText?: string
  }): { card: CardInstance; hostEl: HTMLDivElement } {
    const hostEl = document.createElement('div')
    const state =
      opts.kind === 'markdown'
        ? EditorState.create({ doc: opts.docText ?? '# Draft\nHello' })
        : null
    const view = state ? { state, dom: document.createElement('div') } : undefined
    const card = {
      id: opts.id,
      kind: opts.kind,
      title: () => opts.title,
      path: () => opts.path,
      dirty: () => false,
      focus: vi.fn(),
      dispose: vi.fn(),
      onChange: () => () => {},
      ...(view ? { view, activeEditor: () => view } : {}),
    } as unknown as CardInstance
    return { card, hostEl }
  }

  function makeManager(entries: Array<{ id: string; card: CardInstance; hostEl: HTMLDivElement }>) {
    const byIdMap = new Map(entries.map((e) => [e.id, e]))
    const focused = entries[0]?.card ?? null
    const collapseSpy = vi.fn(async () => {})
    const closeSpy = vi.fn(async () => {})
    const focusCardSpy = vi.fn()
    const tree =
      entries.length === 1
        ? { type: 'leaf' as const, cardId: entries[0].id }
        : {
            type: 'split' as const,
            id: 'sp-1',
            dir: 'row' as const,
            ratio: 0.5,
            a: { type: 'leaf' as const, cardId: entries[0].id },
            b: { type: 'leaf' as const, cardId: entries[1].id },
          }
    const manager = {
      platform: browserPlatform,
      focused,
      lastMarkdownCard: entries.find((e) => e.card.kind === 'markdown')?.card ?? null,
      stageTree: tree,
      shelf: [],
      byId: (id: string) => byIdMap.get(id)?.card ?? null,
      cardId: (c: CardInstance) => entries.find((e) => e.card === c)?.id ?? 'unknown',
      hostFor: (c: CardInstance) => entries.find((e) => e.card === c)?.hostEl ?? null,
      onChange: () => () => {},
      focusCard: focusCardSpy,
      collapse: collapseSpy,
      close: closeSpy,
      setSplitRatio: vi.fn(),
      dockStageCard: vi.fn(),
    } as unknown as CardManager
    return { manager, collapseSpy, closeSpy, focusCardSpy }
  }

  it('opens Scheme 1 cascading titlebar context menu & button dropdown on document cards while excluding terminal cards', async () => {
    const sendSpy = vi
      .spyOn(agentHandoff, 'sendToAgent')
      .mockResolvedValue({ target: 'antigravity', sent: false })
    const docEntry = makeCard({
      id: 'c-doc',
      kind: 'markdown',
      title: 'arch.md',
      path: '/ws/docs/arch.md',
    })
    const termEntry = makeCard({
      id: 'c-term',
      kind: 'terminal',
      title: 'zsh',
      path: null,
    })
    const { manager, collapseSpy } = makeManager([
      { id: 'c-doc', ...docEntry },
      { id: 'c-term', ...termEntry },
    ])

    root = createRoot(host)
    act(() => {
      root!.render(<Stage manager={manager} />)
    })

    const docFrame = host.querySelector<HTMLElement>('[data-card-id="c-doc"]')!
    const termFrame = host.querySelector<HTMLElement>('[data-card-id="c-term"]')!
    const docTitlebar = docFrame.querySelector<HTMLElement>('.wb-card-titlebar')!
    const termTitlebar = termFrame.querySelector<HTMLElement>('.wb-card-titlebar')!

    // Terminal card does NOT render the document Send-to-Agent button and leaves titlebar contextmenu untouched.
    expect(termFrame.querySelector('[data-card-action="send-agent"]')).toBeNull()
    const termCtx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    act(() => {
      termTitlebar.dispatchEvent(termCtx)
    })
    expect(termCtx.defaultPrevented).toBe(false)
    expect(document.body.querySelector('[data-testid="card-titlebar-context-menu"]')).toBeNull()

    // Document card titlebar right-click -> Scheme 1 `.wb-ftmenu` with cascading "发给 Agent ▸" submenu.
    const docCtx = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 160,
      clientY: 48,
    })
    act(() => {
      docTitlebar.dispatchEvent(docCtx)
    })
    expect(docCtx.defaultPrevented).toBe(true)
    const menu = document.body.querySelector<HTMLElement>(
      '[data-testid="card-titlebar-context-menu"]',
    )!
    expect(menu).not.toBeNull()
    expect(menu.classList.contains('wb-ftmenu')).toBe(true)

    // Keyboard ArrowRight opens cascading submenu; Escape collapses submenu first; second Escape closes menu.
    const layer = document.body.querySelector<HTMLDivElement>(
      '[data-testid="card-titlebar-menu-layer"]',
    )!
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    const sub = document.body.querySelector<HTMLElement>(
      '[data-testid="card-titlebar-agent-submenu"]',
    )!
    expect(sub).not.toBeNull()
    expect(sub.classList.contains('wb-ftmenu-sub')).toBe(true)

    await act(async () => {
      sub.querySelector<HTMLButtonElement>('[data-menu-action="agent-summarize"]')!.click()
      await Promise.resolve()
    })
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        autoSend: true,
        prompt: t('agent.prompt.summarizeFile'),
        contexts: [
          expect.objectContaining({
            kind: 'file',
            relPath: 'docs/arch.md',
            absPath: '/ws/docs/arch.md',
            label: 'arch.md',
          }),
        ],
      }),
      browserPlatform,
    )

    // Clicking titlebar quiet Sparkles button opens direct Scheme 1 agent dropdown -> Target: Codex.
    const agentBtn = docFrame.querySelector<HTMLButtonElement>('[data-card-action="send-agent"]')!
    expect(agentBtn).not.toBeNull()
    act(() => {
      agentBtn.click()
    })
    const dropdown = document.body.querySelector<HTMLElement>('[data-testid="card-agent-menu"]')!
    expect(dropdown).not.toBeNull()
    await act(async () => {
      dropdown.querySelector<HTMLButtonElement>('[data-menu-action="agent-target-codex"]')!.click()
      await Promise.resolve()
    })
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: 'codex',
        autoSend: false,
        contexts: [expect.objectContaining({ kind: 'file', relPath: 'docs/arch.md' })],
      }),
      browserPlatform,
    )

    // Titlebar context menu also supports Collapse action.
    act(() => {
      docTitlebar.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 160,
          clientY: 48,
        }),
      )
    })
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="collapse"]')!.click()
    })
    expect(collapseSpy).toHaveBeenCalledWith(docEntry.card)
  })

  it('safely attaches unsaved Markdown title + bounded in-memory excerpt without touching disk, and exposes ADR 0002 active-file commands', async () => {
    const unsaved = makeCard({
      id: 'c-unsaved',
      kind: 'markdown',
      title: 'Untitled-1.md',
      path: null,
      docText: '# Unsaved Notes\nImportant draft details.',
    })
    const att = extractCardFileAttachment(unsaved.card, '/ws')
    expect(att).toEqual({
      kind: 'file',
      relPath: null,
      absPath: null,
      startLine: null,
      endLine: null,
      excerpt: '# Unsaved Notes\nImportant draft details.',
      label: 'Untitled-1.md',
    })

    const saved = makeCard({
      id: 'c-saved',
      kind: 'markdown',
      title: 'spec.md',
      path: '/ws/docs/spec.md',
    })
    const { manager } = makeManager([{ id: 'c-saved', ...saved }])
    const { commands } = agentHandoffCommands({
      getManager: () => manager,
      platform: browserPlatform,
    })

    // 1. agent.attachActiveFile wakes preferred Agent and injects @docs/spec.md
    const attachCmd = commands.find((c) => c.id === 'agent.attachActiveFile')!
    expect(attachCmd.palette).toBe(true)
    await act(async () => {
      attachCmd.run({ editor: null, card: null })
      await Promise.resolve()
    })
    expect(getUi().sidebarOpen).toBe(true)
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('antigravity')
    expect(getAntigravityState().composerAttachments).toEqual([{ relPath: 'docs/spec.md' }])

    // 2. agent.summarizeActiveFile & agent.proofreadActiveFile route via preferred Agent (Codex when configured)
    __setSettingsForTest({ 'agent.defaultTarget': 'codex' })
    const proofreadCmd = commands.find((c) => c.id === 'agent.proofreadActiveFile')!
    expect(proofreadCmd.palette).toBe(true)
    await act(async () => {
      proofreadCmd.run({ editor: null, card: null })
      await Promise.resolve()
    })
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('codex')
    expect(getCodexState().composerDraft).toBe(t('agent.prompt.proofreadFile'))
    expect(getCodexState().composerContexts).toEqual([
      { path: 'docs/spec.md', startLine: null, endLine: null, excerpt: null },
    ])
  })
})
