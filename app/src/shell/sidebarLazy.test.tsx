// @vitest-environment jsdom
// Regression tests for Issue #360: Sidebar on-demand React.lazy loading of
// AgentPanel and GitPanel (rail badge preservation, agentHandoff wake with
// store context handoff, and dual-sidebar session restore).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import sidebarSource from './Sidebar.tsx?raw'
import { Sidebar } from './Sidebar'
import {
  browserPlatform,
  clearBrowserMockGitRepos,
  seedBrowserMockGitRepo,
} from '../platform/browser'
import { __setSettingsForTest } from '../settings/store'
import { resetAgentHandoffForTest, sendToAgent } from './agentHandoff'
import { getAntigravityState, resetAntigravityStoreForTest } from './antigravityStore'
import { CardManager } from './cardManager'
import { resetCodexStoreForTest } from './codexStore'
import { refreshGitStatus, resetGitStoreForTests } from './gitStore'
import { setUi } from './uiStore'
import { WorkspaceController } from './workspaceController'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function waitForSelector(
  rootEl: HTMLElement,
  selector: string,
  timeoutMs = 3000,
): Promise<HTMLElement> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = rootEl.querySelector<HTMLElement>(selector)
    if (hit) return hit
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15))
    })
  }
  throw new Error(`Timed out waiting for selector: ${selector}`)
}

describe('Sidebar on-demand lazy loading for AgentPanel & GitPanel (Issue #360)', () => {
  let host: HTMLDivElement
  let root: Root | null = null
  let manager: CardManager
  let controller: WorkspaceController

  beforeEach(() => {
    clearBrowserMockGitRepos()
    resetGitStoreForTests()
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
    resetAgentHandoffForTest()
    setUi({
      workspaceRoot: null,
      sidebarOpen: true,
      sidebarPanel: 'home',
      sidebarRailOrder: ['home', 'search', 'sessions', 'git', 'agent'],
      rightRailOrder: [],
      rightSidebarOpen: false,
      rightSidebarPanel: 'agent',
      activeAgentEngine: 'antigravity',
    })
    __setSettingsForTest({ 'agent.defaultTarget': 'antigravity' })

    host = document.createElement('div')
    document.body.appendChild(host)
    manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    controller = new WorkspaceController({
      platform: browserPlatform,
      manager,
      notify: vi.fn(),
      fileExtensions: () => ['md'],
    })
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    controller.dispose()
    host.remove()
    clearBrowserMockGitRepos()
    resetGitStoreForTests()
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
    resetAgentHandoffForTest()
    setUi({
      workspaceRoot: null,
      sidebarOpen: true,
      sidebarPanel: 'home',
      sidebarRailOrder: ['home', 'search', 'sessions', 'git', 'agent'],
      rightRailOrder: [],
      rightSidebarOpen: false,
      rightSidebarPanel: 'agent',
      activeAgentEngine: 'antigravity',
    })
    vi.restoreAllMocks()
  })

  it('uses React.lazy dynamic imports for AgentPanel and GitPanel without eager static imports', () => {
    expect(sidebarSource).not.toMatch(/^import\s+\{\s*GitPanel\s*\}\s+from\s+['"]\.\/GitPanel['"]/m)
    expect(sidebarSource).not.toMatch(
      /^import\s+\{\s*AgentPanel\s*\}\s+from\s+['"]\.\/AgentPanel['"]/m,
    )
    expect(sidebarSource).toContain("import('./GitPanel')")
    expect(sidebarSource).toContain("import('./AgentPanel')")
  })

  it('keeps Git badge live on home tab, wakes unloaded AgentPanel via agentHandoff with intact context, and restores dual-sidebar agent+git sessions smoothly', async () => {
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      headShort: '6f0730a',
      staged: [{ path: 'docs/spec.md', code: 'M' }],
      unstaged: [{ path: 'README.md', code: 'M' }],
    })
    setUi({
      workspaceRoot: '/ws',
      sidebarOpen: true,
      sidebarPanel: 'home',
      sidebarRailOrder: ['home', 'search', 'sessions', 'git'],
      rightRailOrder: ['agent'],
      rightSidebarOpen: false,
      rightSidebarPanel: 'agent',
    })
    await refreshGitStatus('/ws', browserPlatform)

    root = createRoot(host)
    await act(async () => {
      root!.render(
        <>
          <Sidebar side="left" controller={controller} manager={manager} />
          <Sidebar side="right" controller={controller} manager={manager} />
        </>,
      )
    })

    // Default home tab: neither lazy panel is mounted yet, yet Git rail badge is already live (2 changes)
    expect(host.querySelector('[data-testid="git-panel"]')).toBeNull()
    expect(host.querySelector('[data-testid="agent-panel"]')).toBeNull()
    expect(host.querySelector('[data-testid="git-rail-badge"]')?.getAttribute('data-count')).toBe(
      '2',
    )

    // Trigger agentHandoff while AgentPanel has never been loaded -> wakes right drawer,
    // lazy-loads AgentPanel, and preserves context attachment & prompt written to store.
    await act(async () => {
      await sendToAgent(
        {
          target: 'antigravity',
          contexts: [{ kind: 'selection', relPath: 'docs/spec.md', startLine: 10, endLine: 20 }],
          prompt: 'Please review this paragraph.',
          autoSend: false,
          source: 'test:lazy-wake',
        },
        browserPlatform,
      )
    })
    const agentPanel = await waitForSelector(host, '[data-testid="agent-panel"]')
    expect(agentPanel).not.toBeNull()
    expect(getAntigravityState().composerDraft).toBe('Please review this paragraph.')
    expect(getAntigravityState().composerAttachments).toEqual([
      { relPath: 'docs/spec.md', startLine: 10, endLine: 20 },
    ])

    // Switch left sidebar to Git -> lazy-loads GitPanel seamlessly alongside right AgentPanel
    const gitBtn = host.querySelector<HTMLButtonElement>(
      '[data-rail-side="left"] [data-rail-panel="git"]',
    )!
    await act(async () => {
      gitBtn.click()
    })
    const gitPanel = await waitForSelector(host, '[data-testid="git-panel"]')
    expect(gitPanel).not.toBeNull()
    expect(host.querySelector('[data-testid="agent-panel"]')).not.toBeNull()

    // Unmount and simulate cold-start restore with both left=git & right=agent already open
    act(() => root!.unmount())
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <>
          <Sidebar side="left" controller={controller} manager={manager} />
          <Sidebar side="right" controller={controller} manager={manager} />
        </>,
      )
    })
    expect(await waitForSelector(host, '[data-testid="git-panel"]')).not.toBeNull()
    expect(await waitForSelector(host, '[data-testid="agent-panel"]')).not.toBeNull()
  })
})
