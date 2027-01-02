// @vitest-environment jsdom
// Unit tests for Unified Agent Sidebar Panel — Plan 2 Single-Row 40px Engine Dropdown Pill (Issue #352).

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readCombinedAppStyles } from '../testUtils/readCombinedStyles'
import agentPanelSource from './AgentPanel.tsx?raw'
import { installDispatcher } from '../commands/dispatcher'
import type { AntigravityEvent, CodexEvent, Platform } from '../platform/types'
import { browserPlatform } from '../platform/browser'
import { AgentPanel } from './AgentPanel'
import {
  getAntigravityState,
  resetAntigravityStoreForTest,
  setAntigravityComposerDraft,
} from './antigravityStore'
import type { CardManager } from './cardManager'
import { getCodexState, resetCodexStoreForTest } from './codexStore'
import { createTreeModel } from './fileTree'
import { Sidebar } from './Sidebar'
import { getUi, setUi } from './uiStore'
import type { WorkspaceController } from './workspaceController'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function createHarness() {
  const agyListeners = new Set<(ev: AntigravityEvent) => void>()
  const codexListeners = new Set<(ev: CodexEvent) => void>()

  let agySessionSeq = 2
  let codexThreadSeq = 2

  const antigravityProbe = vi.fn(async () => ({
    available: true,
    binaryPath: '/usr/local/bin/agy',
    version: 'agy 1.2.3',
    authenticated: true,
    installHint: 'npm install -g @google/antigravity-cli',
  }))
  const antigravityConnect = vi.fn(async (workspaceRoot: string) => ({
    connected: true,
    workspaceRoot,
    protocolVersion: 1,
    agentName: 'Antigravity',
    agentVersion: '1.2.3',
    sandboxEnabled: true,
    sessionId: 'agy-s1',
    sessions: [
      { sessionId: 'agy-s1', title: 'Architecture Spec', cwd: workspaceRoot, updatedAt: null },
      { sessionId: 'agy-s2', title: 'Second Session', cwd: workspaceRoot, updatedAt: null },
    ],
    availableModels: [],
    currentModelId: null,
  }))
  const antigravityDisconnect = vi.fn(async () => {})
  const antigravitySessionNew = vi.fn(async (workspaceRoot: string) => {
    agySessionSeq += 1
    return {
      sessionId: `agy-s${agySessionSeq}`,
      title: `New Agy ${agySessionSeq}`,
      cwd: workspaceRoot,
      updatedAt: null,
    }
  })

  const codexProbe = vi.fn(async () => ({
    available: true,
    binaryPath: '/opt/homebrew/bin/codex',
    version: 'codex 0.42.0',
    error: null,
    availableInstallers: [],
  }))
  const codexConnect = vi.fn(async (workspaceRoot: string) => ({
    connected: true,
    workspaceRoot,
    binaryPath: '/opt/homebrew/bin/codex',
    serverName: 'codex',
    serverVersion: '0.42.0',
  }))
  const codexDisconnect = vi.fn(async () => {})
  const codexThreadStart = vi.fn(async (workspaceRoot: string) => {
    codexThreadSeq += 1
    return {
      id: `codex-t${codexThreadSeq}`,
      title: `New Codex ${codexThreadSeq}`,
      createdAt: null,
      updatedAt: null,
      cwd: workspaceRoot,
    }
  })
  const codexThreadList = vi.fn(async (workspaceRoot: string) => [
    {
      id: 'codex-t1',
      title: 'Codex Review Thread',
      createdAt: null,
      updatedAt: null,
      cwd: workspaceRoot,
    },
    {
      id: 'codex-t2',
      title: 'Refactor Thread',
      createdAt: null,
      updatedAt: null,
      cwd: workspaceRoot,
    },
  ])

  const plat: Platform = {
    ...browserPlatform,
    antigravityProbe,
    antigravityConnect,
    antigravityDisconnect,
    antigravitySessionNew,
    onAntigravityEvent: (cb) => {
      agyListeners.add(cb)
      return () => agyListeners.delete(cb)
    },
    codexProbe,
    codexConnect,
    codexDisconnect,
    codexThreadStart,
    codexThreadList,
    onCodexEvent: (cb) => {
      codexListeners.add(cb)
      return () => codexListeners.delete(cb)
    },
  }

  const controller = {
    tree: createTreeModel(async () => [], '/ws'),
    openFolder: vi.fn(async () => {}),
  } as unknown as WorkspaceController

  const manager = {
    focused: null,
    cards: [],
    onChange: () => () => {},
    onCardEvent: () => () => {},
    open: vi.fn(async () => null),
    openKind: vi.fn(async () => null),
  } as unknown as CardManager

  return {
    plat,
    controller,
    manager,
    antigravityProbe,
    antigravityConnect,
    antigravityDisconnect,
    antigravitySessionNew,
    codexProbe,
    codexConnect,
    codexDisconnect,
    codexThreadStart,
    emitAgy: (ev: AntigravityEvent) => {
      for (const l of agyListeners) l(ev)
    },
    emitCodex: (ev: CodexEvent) => {
      for (const l of codexListeners) l(ev)
    },
  }
}

describe('Unified AgentPanel (Issue #352)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
    host = document.createElement('div')
    document.body.appendChild(host)
    setUi({
      workspaceRoot: '/ws',
      sidebarOpen: true,
      sidebarPanel: 'agent',
      activeAgentEngine: 'antigravity',
      sidebarRailOrder: ['home', 'search', 'sessions', 'git', 'agent'],
      rightRailOrder: [],
      rightSidebarOpen: false,
      rightSidebarPanel: null,
    })
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
  })

  it('enforces strict lazy connect, single-row 40px topbar without duplicate headers, background keep-alive, and cross-engine amber pending indicator', async () => {
    const h = createHarness()
    const uninstall = installDispatcher({
      getTable: () => [],
      getActiveScopes: () => ['global'],
      getContext: () => ({ editor: null, card: null }),
      getOS: () => 'mac',
    })

    try {
      root = createRoot(host)
      await act(async () => {
        root!.render(<AgentPanel controller={h.controller} manager={h.manager} plat={h.plat} />)
      })
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })

      // 1. Strict lazy connect: Antigravity connected, Codex NOT mounted and NEVER probed/connected!
      expect(h.antigravityConnect).toHaveBeenCalledTimes(1)
      expect(h.codexProbe).toHaveBeenCalledTimes(0)
      expect(h.codexConnect).toHaveBeenCalledTimes(0)
      expect(host.querySelector('[data-testid="agent-pane-antigravity"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="agent-pane-codex"]')).toBeNull()

      // Single-row topbar rendered cleanly WITHOUT duplicate embedded Antigravity header
      expect(host.querySelector('[data-testid="agent-topbar"]')).not.toBeNull()
      expect(host.querySelector('.wb-agy-header')).toBeNull()
      expect(host.querySelector('[data-testid="agent-engine-pill"]')?.textContent).toContain(
        'Antigravity',
      )
      expect(host.querySelector('[data-testid="agent-session-selector"]')?.textContent).toContain(
        'Architecture Spec',
      )

      // Save unsent composer draft in Antigravity to verify keep-alive across engine switch
      act(() => {
        setAntigravityComposerDraft('Draft preserved while switching to Codex')
      })

      // 2. Open engine popover, verify keyboard navigation & Escape close via ADR 0002 dispatcher
      const enginePill = host.querySelector<HTMLButtonElement>('[data-testid="agent-engine-pill"]')!
      act(() => {
        enginePill.click()
      })
      const popover = host.querySelector<HTMLElement>('[data-testid="agent-engine-popover"]')
      expect(popover).not.toBeNull()
      act(() => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
      })
      expect(host.querySelector('[data-testid="agent-engine-popover"]')).toBeNull()

      // Reopen popover and switch to Codex
      act(() => {
        enginePill.click()
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="agent-engine-option-codex"]')!.click()
        await Promise.resolve()
        await Promise.resolve()
      })

      // 3. Switching to Codex triggers Codex connect NOW and keeps Antigravity 100% alive in background!
      expect(getUi().activeAgentEngine).toBe('codex')
      expect(h.codexConnect).toHaveBeenCalledTimes(1)
      expect(h.antigravityDisconnect).toHaveBeenCalledTimes(0)
      expect(
        host
          .querySelector('[data-testid="agent-pane-antigravity"]')
          ?.classList.contains('is-hidden'),
      ).toBe(true)
      expect(
        host.querySelector('[data-testid="agent-pane-codex"]')?.classList.contains('is-hidden'),
      ).toBe(false)
      // Codex embedded mode hides duplicate standalone topbar
      expect(host.querySelector('.wb-codex-topbar')).toBeNull()
      expect(host.querySelector('[data-testid="agent-session-selector"]')?.textContent).toContain(
        'Codex Review Thread',
      )

      // 4. While viewing Codex, background Antigravity receives a permission approval request ->
      //    inactive amber dot appears on engine pill AND pending count appears inside popover!
      expect(host.querySelector('[data-testid="agent-inactive-pending-dot"]')).toBeNull()
      await act(async () => {
        h.emitAgy({
          type: 'permissionRequest',
          requestId: 'perm-1',
          sessionId: 'agy-s1',
          turnId: 'turn-1',
          toolCallId: 'tc-1',
          title: 'Edit docs/spec.md',
          kind: 'edit',
          detail: null,
          locations: ['docs/spec.md'],
          options: [],
        })
      })
      const amberDot = host.querySelector('[data-testid="agent-inactive-pending-dot"]')
      expect(amberDot).not.toBeNull()
      expect(amberDot?.getAttribute('data-count')).toBe('1')

      // Open popover -> Antigravity row highlights pending count
      act(() => {
        enginePill.click()
      })
      expect(host.querySelector('[data-testid="agent-engine-pending-antigravity"]')).not.toBeNull()

      // Close popover and verify the bottom warm-amber background approval banner switches in 1 click (Issue #358)
      act(() => {
        enginePill.click()
      })
      const bgBanner = host.querySelector('[data-testid="agent-bg-approval-banner"]')
      expect(bgBanner).not.toBeNull()
      expect(bgBanner?.textContent).toContain('Antigravity')

      // Click bottom background approval banner -> switches straight back to Antigravity in 1 click!
      await act(async () => {
        host
          .querySelector<HTMLButtonElement>('[data-testid="agent-bg-approval-switch-btn"]')!
          .click()
        await Promise.resolve()
      })
      expect(getUi().activeAgentEngine).toBe('antigravity')
      expect(h.antigravityConnect).toHaveBeenCalledTimes(1)
      expect(h.codexDisconnect).toHaveBeenCalledTimes(0)
      expect(getAntigravityState().composerDraft).toBe('Draft preserved while switching to Codex')
      expect(host.querySelector('[data-testid="agent-inactive-pending-dot"]')).toBeNull()
      expect(host.querySelector('[data-testid="agent-bg-approval-banner"]')).toBeNull()

      // 5. Topbar '+' creates new session for active engine, and session selector switches sessions
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="agent-new-session-btn"]')!.click()
        await Promise.resolve()
      })
      expect(h.antigravitySessionNew).toHaveBeenCalledTimes(1)

      // Open session dropdown and switch to second session
      act(() => {
        host.querySelector<HTMLButtonElement>('[data-testid="agent-session-selector"]')!.click()
      })
      const sessionPopover = host.querySelector('[data-testid="agent-session-popover"]')
      expect(sessionPopover).not.toBeNull()
      const secondOption = Array.from(
        sessionPopover!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((b) => b.textContent?.includes('Second Session'))
      expect(secondOption).toBeTruthy()
      act(() => {
        secondOption!.click()
      })
      expect(getAntigravityState().activeSessionId).toBe('agy-s2')

      // Disconnect from engine popover footer
      act(() => {
        enginePill.click()
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="agent-disconnect-btn"]')!.click()
        await Promise.resolve()
      })
      expect(h.antigravityDisconnect).toHaveBeenCalledTimes(1)
    } finally {
      uninstall()
    }
  })

  it('merges Antigravity and Codex pending approval counts on the single 5-item Sidebar agent rail button', async () => {
    const h = createHarness()
    root = createRoot(host)

    // Render AgentPanel once briefly or subscribe via Sidebar with both stores receiving approvals
    await act(async () => {
      // Mount Sidebar on 'home' so neither engine auto-connects during this badge test
      setUi({ sidebarPanel: 'home', sidebarOpen: true })
      root!.render(<Sidebar controller={h.controller} manager={h.manager} />)
    })

    // Icon rail has exact 5 buttons: home, search, sessions, git, agent (zero legacy codex/antigravity buttons)
    const railButtons = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[data-rail-side="left"] [data-rail-panel]'),
    ).map((b) => b.getAttribute('data-rail-panel'))
    expect(railButtons).toEqual(['home', 'search', 'sessions', 'git', 'agent'])
    expect(host.querySelector('[data-testid="agent-rail-badge"]')).toBeNull()

    // Connect both stores via harness directly and emit 1 Antigravity + 2 Codex approvals
    const agyStore = await import('./antigravityStore')
    const codexStore = await import('./codexStore')
    agyStore.ensureAntigravityEventsSubscribed(h.plat)
    codexStore.ensureCodexEventsSubscribed(h.plat)
    await agyStore.connectAntigravity('/ws', h.plat)
    await codexStore.connectCodex('/ws', h.plat)

    await act(async () => {
      h.emitAgy({
        type: 'permissionRequest',
        requestId: 'agy-p1',
        sessionId: 'agy-s1',
        turnId: 't1',
        toolCallId: 'tc1',
        title: 'Agy perm',
        kind: 'edit',
        detail: null,
        locations: [],
        options: [],
      })
      h.emitCodex({
        type: 'approvalRequest',
        requestId: '101',
        kind: 'command',
        threadId: 'codex-t1',
        turnId: 'ct1',
        title: 'Run git status',
        command: 'git status',
        patch: null,
        paths: [],
      })
      h.emitCodex({
        type: 'approvalRequest',
        requestId: '102',
        kind: 'command',
        threadId: 'codex-t1',
        turnId: 'ct1',
        title: 'Run ls',
        command: 'ls',
        patch: null,
        paths: [],
      })
    })

    expect(getAntigravityState().pendingPermissions).toHaveLength(1)
    expect(getCodexState().pendingApprovalCount).toBe(2)

    const mergedBadge = host.querySelector('[data-testid="agent-rail-badge"]')
    expect(mergedBadge).not.toBeNull()
    expect(mergedBadge?.getAttribute('data-count')).toBe('3')
    expect(mergedBadge?.textContent).toBe('3')
  })

  it('positions popovers within narrow 256px/260px sidebar bounds and isolates AgentPanel from engine streaming re-renders', () => {
    const stylesCss = readCombinedAppStyles()
    const topbarBlock = stylesCss.match(/\.wb-agent-topbar\s*\{[^}]*\}/)?.[0] ?? ''
    const enginePopoverBlock = stylesCss.match(/\.wb-agent-engine-popover\s*\{[^}]*\}/)?.[0] ?? ''
    const sessionWrapBlock = stylesCss.match(/\.wb-agent-session-wrap\s*\{[^}]*\}/)?.[0] ?? ''
    const sessionPopoverBlock = stylesCss.match(/\.wb-agent-session-popover\s*\{[^}]*\}/)?.[0] ?? ''

    // Session popover anchors to .wb-agent-topbar (not .wb-agent-session-wrap) with symmetric inset so 256px drawers never clip it
    expect(topbarBlock).toContain('position: relative')
    expect(sessionWrapBlock).not.toContain('position: relative')
    expect(sessionPopoverBlock).toContain('left: var(--space-2)')
    expect(sessionPopoverBlock).toContain('right: var(--space-2)')
    expect(sessionPopoverBlock).not.toContain('min-width:')
    expect(enginePopoverBlock).toContain('width: min(240px, calc(100vw - 24px))')

    // Outer AgentPanel must not subscribe to antigravityStore or codexStore (isolated in AgentTopbar)
    const outerPanelBody = agentPanelSource.slice(
      agentPanelSource.indexOf('export function AgentPanel('),
    )
    expect(outerPanelBody).not.toContain('subscribeAntigravity')
    expect(outerPanelBody).not.toContain('subscribeCodex')
    expect(outerPanelBody).toContain('<AgentTopbar')
  })
})
