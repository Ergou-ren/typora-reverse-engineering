// @vitest-environment jsdom
// Security, parsing, CM6 undoable write-back, and dual-panel (`AntigravityPanel` +
// `CodexPanel`) integration tests for Agent Reply Backflow (Issue #341).

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undo as cmUndo } from '@codemirror/commands'
import {
  browserPlatform,
  clearBrowserMockCodex,
  emitBrowserMockCodexEvent,
  seedBrowserMockCodex,
} from '../platform/browser'
import type { AntigravityEvent, Platform } from '../platform/types'
import {
  insertAtCursorInFocusedMarkdown,
  parseWorkspaceFileRef,
  replaceSelectionInFocusedMarkdown,
  resolveWorkspaceFilePath,
  tokenizeWorkspaceFileRefs,
} from './agentBackflow'
import { AntigravityPanel } from './AntigravityPanel'
import {
  applyAntigravityEvent,
  getAntigravityState,
  resetAntigravityStoreForTest,
  subscribeAntigravity,
} from './antigravityStore'
import { AgentMarkdown } from './agentMarkdown'
import { CodexPanel } from './CodexPanel'
import {
  applyCodexEvent,
  getCodexState,
  resetCodexStoreForTest,
  subscribeCodex,
} from './codexStore'
import { CardManager } from './cardManager'
import { registerModule, resetModulesForTests } from './modules'
import { createTreeModel } from './fileTree'
import { clearNotifications, getUi, setUi } from './uiStore'
import type { WorkspaceController } from './workspaceController'
import type { CardInstance } from './types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom lacks Range.prototype.getClientRects used by CM6 layout measurement ticks.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }) as unknown as DOMRectList
}

function createRealEditorCard(initialDoc: string, selection?: { anchor: number; head?: number }) {
  const editorHost = document.createElement('div')
  document.body.appendChild(editorHost)
  const view = new EditorView({
    parent: editorHost,
    state: EditorState.create({
      doc: initialDoc,
      selection: selection
        ? { anchor: selection.anchor, head: selection.head ?? selection.anchor }
        : { anchor: 0 },
      extensions: [history()],
    }),
  })
  const focus = vi.fn()
  const card = {
    kind: 'markdown',
    path: () => '/ws/docs/notes.md',
    title: () => 'notes.md',
    dirty: () => false,
    view,
    activeEditor: () => view,
    focus,
  }
  const cleanup = () => {
    view.destroy()
    editorHost.remove()
  }
  return { card, view, focus, cleanup }
}

describe('agentBackflow — pure workspace file:line parsing & path traversal defenses (Issue #341)', () => {
  it('recognizes valid workspace-relative path:line and path:start-end formats', () => {
    expect(parseWorkspaceFileRef('src/shell/shelf/Shelf.tsx:120')).toEqual({
      raw: 'src/shell/shelf/Shelf.tsx:120',
      relPath: 'src/shell/shelf/Shelf.tsx',
      startLine: 120,
    })
    expect(parseWorkspaceFileRef('docs/adr/0025.md:18-46')).toEqual({
      raw: 'docs/adr/0025.md:18-46',
      relPath: 'docs/adr/0025.md',
      startLine: 18,
      endLine: 46,
    })
    expect(parseWorkspaceFileRef('app/src/shell/App.tsx:42')).toEqual({
      raw: 'app/src/shell/App.tsx:42',
      relPath: 'app/src/shell/App.tsx',
      startLine: 42,
    })
    expect(parseWorkspaceFileRef('./README.md:10')).toEqual({
      raw: './README.md:10',
      relPath: 'README.md',
      startLine: 10,
    })
    expect(parseWorkspaceFileRef('notes/架构设计.md:5-12')).toEqual({
      raw: 'notes/架构设计.md:5-12',
      relPath: 'notes/架构设计.md',
      startLine: 5,
      endLine: 12,
    })
    expect(parseWorkspaceFileRef('Makefile:8')).toEqual({
      raw: 'Makefile:8',
      relPath: 'Makefile',
      startLine: 8,
    })
  })

  it('strictly rejects traversal, absolute paths, Windows drives, URLs, schemes, clock times, and host:port', () => {
    const rejected = [
      '../etc/passwd:1',
      'docs/../../etc/passwd:1',
      'a/../b.md:5',
      '/etc/passwd:1',
      '/Users/dev/docs/spec.md:10',
      '~/secret.md:1',
      'C:\\Windows\\win.ini:1',
      'C:/Users/dev/spec.md:1',
      'https://example.com:8080',
      'https://example.com/src/App.tsx:42',
      'http://localhost:3000',
      'file:///etc/passwd:1',
      'javascript:alert(1):1',
      'data:text/html:1',
      '14:30',
      '09:05-10:30',
      'example.com:8080',
      'localhost:3000',
      '127.0.0.1:8080',
      'docs/spec.md:0',
      'docs/spec.md:30-10',
      '<script>alert(1)</script>:1',
    ]
    for (const sample of rejected) {
      expect(parseWorkspaceFileRef(sample), `should reject ${sample}`).toBeNull()
    }
  })

  it('tokenizes prose safely without false positives inside URLs, traversal strings, or timestamps', () => {
    const text =
      '已核对 src/shell/shelf/Shelf.tsx:120 与 docs/adr/0025.md:18-46，忽略 https://foo:8080、../etc/passwd:1、/etc/passwd:1、14:30。'
    const tokens = tokenizeWorkspaceFileRefs(text)
    const refs = tokens.filter((tok) => tok.kind === 'fileref').map((tok) => tok.ref)
    expect(refs).toEqual([
      {
        raw: 'src/shell/shelf/Shelf.tsx:120',
        relPath: 'src/shell/shelf/Shelf.tsx',
        startLine: 120,
      },
      {
        raw: 'docs/adr/0025.md:18-46',
        relPath: 'docs/adr/0025.md',
        startLine: 18,
        endLine: 46,
      },
    ])
    // Reconstructing all token text preserves the exact original string.
    const reconstructed = tokens
      .map((tok) => (tok.kind === 'fileref' ? tok.ref.raw : tok.text))
      .join('')
    expect(reconstructed).toBe(text)
  })

  it('enforces workspace boundary in resolveWorkspaceFilePath', () => {
    expect(resolveWorkspaceFilePath('/ws', 'docs/adr/0025.md')).toBe('/ws/docs/adr/0025.md')
    expect(resolveWorkspaceFilePath('/ws/', './src/App.tsx')).toBe('/ws/src/App.tsx')
    expect(resolveWorkspaceFilePath(null, 'docs/adr/0025.md')).toBeNull()
    expect(resolveWorkspaceFilePath('/ws', '../etc/passwd')).toBeNull()
    expect(resolveWorkspaceFilePath('/ws', '/etc/passwd')).toBeNull()
  })
})

describe('agentBackflow — CM6 undoable direct write-back & CardManager.openFileAtLine', () => {
  afterEach(() => {
    resetModulesForTests()
  })

  it('replaces active selection via CM6 transaction and restores original text with single ⌘Z undo', () => {
    const initial = '第一行\n旧的描述内容\n第三行'
    const from = initial.indexOf('旧的描述内容')
    const to = from + '旧的描述内容'.length
    const { card, view, focus, cleanup } = createRealEditorCard(initial, { anchor: from, head: to })

    try {
      const manager = { focused: card } as unknown as CardManager
      const res = replaceSelectionInFocusedMarkdown(manager, '新的精简描述')
      expect(res.ok).toBe(true)
      expect(view.state.doc.toString()).toBe('第一行\n新的精简描述\n第三行')
      expect(focus).toHaveBeenCalledTimes(1)

      // Single CM6 undo restores exact original document.
      expect(cmUndo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe(initial)
    } finally {
      cleanup()
    }
  })

  it('inserts at cursor head via CM6 transaction and restores with single ⌘Z undo', () => {
    const initial = 'Hello World'
    const { card, view, cleanup } = createRealEditorCard(initial, { anchor: 5 })

    try {
      const manager = { focused: card } as unknown as CardManager
      const res = insertAtCursorInFocusedMarkdown(manager, ' Pica')
      expect(res.ok).toBe(true)
      expect(view.state.doc.toString()).toBe('Hello Pica World')
      expect(view.state.selection.main.head).toBe(10)

      expect(cmUndo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe(initial)
    } finally {
      cleanup()
    }
  })

  it('safely refuses direct write-back on non-Markdown cards or empty selection without mutating anything', () => {
    const { card, view, cleanup } = createRealEditorCard('unchanged', { anchor: 3, head: 3 })
    try {
      const mdManager = { focused: card } as unknown as CardManager
      const noSel = replaceSelectionInFocusedMarkdown(mdManager, 'replacement')
      expect(noSel).toEqual({ ok: false, reason: 'no-selection' })
      expect(view.state.doc.toString()).toBe('unchanged')

      const pdfCard = { kind: 'pdf', path: () => '/ws/paper.pdf', title: () => 'paper.pdf' }
      const pdfManager = { focused: pdfCard } as unknown as CardManager
      expect(replaceSelectionInFocusedMarkdown(pdfManager, 'x')).toEqual({
        ok: false,
        reason: 'no-markdown',
      })
      expect(insertAtCursorInFocusedMarkdown(pdfManager, 'x')).toEqual({
        ok: false,
        reason: 'no-markdown',
      })
    } finally {
      cleanup()
    }
  })

  it('CardManager.openFileAtLine checks path grant and locates with flash=true', async () => {
    const locate = vi.fn()
    registerModule({
      id: 'test-md',
      fileExtensions: ['md'],
      definition: {
        id: 'test-md',
        cardKinds: [
          {
            kind: 'markdown',
            category: 'text',
            fileExtensions: ['md'],
            create: async (_ctx, input) =>
              ({
                kind: 'markdown',
                mount: () => {},
                unmount: () => {},
                focus: () => {},
                dispose: () => {},
                path: () => input.path ?? null,
                title: () => 'spec.md',
                dirty: () => false,
                onChange: () => () => {},
                locate,
              }) as unknown as CardInstance,
          },
        ],
      },
    })

    const isPathGranted = vi.fn(async (p: string) => p.startsWith('/ws/'))
    const notify = vi.fn()
    const manager = new CardManager({
      platform: {
        ...browserPlatform,
        isPathGranted,
        canonicalizePath: async (p) => p,
      },
      notify,
    })

    // Unauthorized path is blocked before open.
    const denied = await manager.openFileAtLine('/etc/passwd', 1)
    expect(denied).toBeNull()
    expect(locate).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith('error', expect.any(String))

    // Granted workspace file opens and flashes the target line.
    const opened = await manager.openFileAtLine('/ws/docs/spec.md', 42)
    expect(opened).not.toBeNull()
    expect(locate).toHaveBeenCalledWith({ line: 42, flash: true })
  })
})

describe('Dual-panel Backflow Integration — AntigravityPanel & CodexPanel (Issue #341)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
    clearBrowserMockCodex()
    clearNotifications()
    setUi({ workspaceRoot: '/ws' })
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
    clearBrowserMockCodex()
  })

  it('AntigravityPanel: file:line jump, XSS safety, streaming guard, replace+undo, insert+undo, new doc, copy, and non-Markdown degradation', async () => {
    const listeners = new Set<(ev: AntigravityEvent) => void>()
    const emit = (ev: AntigravityEvent) => {
      for (const l of listeners) l(ev)
    }

    const writeClipboardText = vi.fn(async () => true)
    const plat: Platform = {
      ...browserPlatform,
      writeClipboardText,
      antigravityProbe: vi.fn(async () => ({
        available: true,
        binaryPath: '/usr/local/bin/agy',
        version: '1.6.1',
        authenticated: true,
        installHint: '',
      })),
      antigravityConnect: vi.fn(async (workspaceRoot: string) => ({
        connected: true,
        workspaceRoot,
        protocolVersion: 1,
        agentName: 'Antigravity',
        agentVersion: '1.6.1',
        sandboxEnabled: true,
        sessionId: 'sess-1',
        sessions: [
          { sessionId: 'sess-1', title: 'Backflow Test', cwd: workspaceRoot, updatedAt: null },
        ],
        availableModels: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: null }],
        currentModelId: 'gemini-3-pro',
      })),
      antigravityPromptStart: vi.fn(async (_ws: string, sessionId: string) => ({
        turnId: 'turn-1',
        sessionId,
      })),
      onAntigravityEvent: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }

    const initial = '头部\n需要被替换的旧文本\n尾部'
    const from = initial.indexOf('需要被替换的旧文本')
    const to = from + '需要被替换的旧文本'.length
    const editorHarness = createRealEditorCard(initial, { anchor: from, head: to })

    const changeListeners = new Set<() => void>()
    const openFileAtLine = vi.fn(async () => editorHarness.card)
    const openUntitled = vi.fn(async () => editorHarness.card)
    const manager = {
      focused: editorHarness.card as unknown as CardInstance | null,
      lastMarkdownCard: editorHarness.card as unknown as CardInstance | null,
      cards: [editorHarness.card],
      openFileAtLine,
      openUntitled,
      openKind: vi.fn(async () => null),
      onChange: (cb: () => void) => {
        changeListeners.add(cb)
        return () => changeListeners.delete(cb)
      },
      onCardEvent: () => () => {},
    } as unknown as CardManager

    const controller = {
      tree: createTreeModel(async () => [], '/ws'),
      openFolder: vi.fn(async () => {}),
    } as unknown as WorkspaceController

    try {
      root = createRoot(host)
      await act(async () => {
        root!.render(<AntigravityPanel controller={controller} manager={manager} plat={plat} />)
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="agy-connect-btn"]')!.click()
      })

      // Start a turn so assistant message streams.
      const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="agy-prompt-input"]')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => {
        setter.call(textarea, '请帮我核对并重写')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="agy-send-btn"]')!.click()
      })

      // Emit streaming chunk first: write-back buttons must stay hidden during streaming, copy remains available.
      const replyMd = [
        '已核对 `src/shell/shelf/Shelf.tsx:120` 与 docs/adr/0025.md:18-46。',
        '忽略 `../etc/passwd:1`、/etc/passwd:1、https://foo:8080、14:30 与 <script>alert(1)</script>。',
        '',
        '```markdown',
        '精简后的全新说明文字',
        '```',
      ].join('\n')

      act(() => {
        emit({ type: 'assistantDelta', sessionId: 'sess-1', turnId: 'turn-1', delta: replyMd })
      })

      expect(host.querySelectorAll('[data-testid="agent-bf-replace"]').length).toBe(0)
      expect(host.querySelectorAll('[data-testid="agent-bf-copy"]').length).toBeGreaterThan(0)

      // Finish streaming -> full action bars appear.
      act(() => {
        emit({
          type: 'turnCompleted',
          sessionId: 'sess-1',
          turnId: 'turn-1',
          stopReason: 'end_turn',
        })
      })

      // XSS safety: zero raw <script> elements.
      expect(host.querySelector('script')).toBeNull()

      // Exactly 2 valid workspace file:line buttons rendered; unsafe paths & URLs/times stay inert.
      const fileRefBtns = Array.from(
        host.querySelectorAll<HTMLButtonElement>('[data-testid="agent-file-ref"]'),
      )
      expect(fileRefBtns.map((b) => b.textContent)).toEqual([
        'src/shell/shelf/Shelf.tsx:120',
        'docs/adr/0025.md:18-46',
      ])

      // Clicking file:line buttons calls manager.openFileAtLine with normalized workspace absPath + startLine.
      await act(async () => {
        fileRefBtns[0].click()
        fileRefBtns[1].click()
      })
      expect(openFileAtLine).toHaveBeenNthCalledWith(1, '/ws/src/shell/shelf/Shelf.tsx', 120)
      expect(openFileAtLine).toHaveBeenNthCalledWith(2, '/ws/docs/adr/0025.md', 18)

      // Code block backflow bar: Replace Selection + single ⌘Z undo.
      const codeBar = host.querySelector<HTMLElement>('[data-testid="agent-codeblock-actions"]')!
      expect(codeBar).not.toBeNull()
      act(() => {
        codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-replace"]')!.click()
      })
      expect(editorHarness.view.state.doc.toString()).toBe('头部\n精简后的全新说明文字\n尾部')
      expect(cmUndo(editorHarness.view)).toBe(true)
      expect(editorHarness.view.state.doc.toString()).toBe(initial)

      // Insert at cursor on code block + single ⌘Z undo.
      editorHarness.view.dispatch({ selection: { anchor: 2 } })
      act(() => {
        codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-insert"]')!.click()
      })
      expect(editorHarness.view.state.doc.toString()).toBe(
        '头部精简后的全新说明文字\n需要被替换的旧文本\n尾部',
      )
      expect(cmUndo(editorHarness.view)).toBe(true)
      expect(editorHarness.view.state.doc.toString()).toBe(initial)

      // Paragraph-level backflow bar exists and supports insert at cursor + undo.
      const paraBars = host.querySelectorAll<HTMLElement>('[data-testid="agent-para-actions"]')
      expect(paraBars.length).toBeGreaterThan(0)
      editorHarness.view.dispatch({ selection: { anchor: initial.length } })
      act(() => {
        paraBars[0].querySelector<HTMLButtonElement>('[data-testid="agent-bf-insert"]')!.click()
      })
      expect(editorHarness.view.state.doc.toString()).toContain('Shelf.tsx:120')
      expect(cmUndo(editorHarness.view)).toBe(true)
      expect(editorHarness.view.state.doc.toString()).toBe(initial)

      // New Document on code block.
      await act(async () => {
        codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-newdoc"]')!.click()
        await Promise.resolve()
      })
      expect(openUntitled).toHaveBeenCalledWith('精简后的全新说明文字')

      // Copy on code block.
      await act(async () => {
        codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-copy"]')!.click()
        await Promise.resolve()
      })
      expect(writeClipboardText).toHaveBeenCalledWith('精简后的全新说明文字')

      // Switch focus to a non-Markdown card (PDF) -> write buttons show aria-disabled="true" & refuse writes.
      ;(manager as unknown as { focused: CardInstance }).focused = {
        kind: 'pdf',
        path: () => '/ws/spec.pdf',
        title: () => 'spec.pdf',
      } as unknown as CardInstance
      act(() => {
        for (const cb of changeListeners) cb()
      })
      const replaceBtn = codeBar.querySelector<HTMLButtonElement>(
        '[data-testid="agent-bf-replace"]',
      )!
      const insertBtn = codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-insert"]')!
      expect(replaceBtn.getAttribute('aria-disabled')).toBe('true')
      expect(insertBtn.getAttribute('aria-disabled')).toBe('true')
      expect(replaceBtn.title).toBeTruthy()
      clearNotifications()
      act(() => {
        replaceBtn.click()
      })
      expect(editorHarness.view.state.doc.toString()).toBe(initial)
      expect(getUi().notifications.some((n) => n.level === 'info')).toBe(true)
    } finally {
      editorHarness.cleanup()
    }
  })

  it('CodexPanel: file:line jump, streaming guard, replace+undo, insert+undo, new doc, copy, and non-Markdown degradation', async () => {
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.180.0',
      threads: [
        {
          id: 'thr-1',
          title: 'Backflow Thread',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws',
        },
      ],
    })

    const writeClipboardText = vi.fn(async () => true)
    const plat: Platform = {
      ...browserPlatform,
      writeClipboardText,
    }

    const initial = 'Alpha\nOLD_LINE\nOmega'
    const from = initial.indexOf('OLD_LINE')
    const to = from + 'OLD_LINE'.length
    const editorHarness = createRealEditorCard(initial, { anchor: from, head: to })

    const changeListeners = new Set<() => void>()
    const openFileAtLine = vi.fn(async () => editorHarness.card)
    const openUntitled = vi.fn(async () => editorHarness.card)
    const manager = {
      focused: editorHarness.card as unknown as CardInstance | null,
      lastMarkdownCard: editorHarness.card as unknown as CardInstance | null,
      openFileAtLine,
      openUntitled,
      openKind: vi.fn(async () => null),
      open: vi.fn(async () => null),
      onChange: (cb: () => void) => {
        changeListeners.add(cb)
        return () => changeListeners.delete(cb)
      },
    } as unknown as CardManager

    try {
      root = createRoot(host)
      await act(async () => {
        root!.render(<CodexPanel manager={manager} platform={plat} />)
      })

      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="codex-connect-btn"]')!.click()
        await Promise.resolve()
      })

      // Send a prompt so a turn starts.
      const textarea = host.querySelector<HTMLTextAreaElement>(
        '[data-testid="codex-composer-input"]',
      )!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => {
        setter.call(textarea, 'Review App.tsx')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="codex-send-btn"]')!.click()
        await Promise.resolve()
      })

      const codexReply = [
        'Checked app/src/shell/App.tsx:42 and `docs/adr/0025.md:18-46`.',
        'Safe ignore: ../etc/passwd:1, /etc/passwd:1, https://foo:8080, 14:30, <script>alert(1)</script>.',
        '',
        '```ts',
        'NEW_LINE',
        '```',
      ].join('\n')

      // While streaming: hide direct write buttons.
      act(() => {
        emitBrowserMockCodexEvent({
          type: 'assistantDelta',
          threadId: 'thr-1',
          turnId: 'turn-1',
          itemId: 'msg-1',
          delta: codexReply,
        })
      })
      expect(host.querySelectorAll('[data-testid="agent-bf-replace"]').length).toBe(0)
      expect(host.querySelectorAll('[data-testid="agent-bf-copy"]').length).toBeGreaterThan(0)

      // Complete turn -> backflow controls appear.
      act(() => {
        emitBrowserMockCodexEvent({
          type: 'turnCompleted',
          threadId: 'thr-1',
          turnId: 'turn-1',
          status: 'completed',
          finalText: null,
        })
      })

      expect(host.querySelector('script')).toBeNull()

      const fileRefBtns = Array.from(
        host.querySelectorAll<HTMLButtonElement>('[data-testid="agent-file-ref"]'),
      )
      expect(fileRefBtns.map((b) => b.textContent)).toEqual([
        'app/src/shell/App.tsx:42',
        'docs/adr/0025.md:18-46',
      ])

      await act(async () => {
        fileRefBtns[0].click()
      })
      expect(openFileAtLine).toHaveBeenCalledWith('/ws/app/src/shell/App.tsx', 42)

      // Replace selection from code block + CM6 undo.
      const codeBar = host.querySelector<HTMLElement>('[data-testid="agent-codeblock-actions"]')!
      act(() => {
        codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-replace"]')!.click()
      })
      expect(editorHarness.view.state.doc.toString()).toBe('Alpha\nNEW_LINE\nOmega')
      expect(cmUndo(editorHarness.view)).toBe(true)
      expect(editorHarness.view.state.doc.toString()).toBe(initial)

      // Insert at cursor + CM6 undo.
      editorHarness.view.dispatch({ selection: { anchor: 5 } })
      act(() => {
        codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-insert"]')!.click()
      })
      expect(editorHarness.view.state.doc.toString()).toBe('AlphaNEW_LINE\nOLD_LINE\nOmega')
      expect(cmUndo(editorHarness.view)).toBe(true)
      expect(editorHarness.view.state.doc.toString()).toBe(initial)

      // Paragraph-level backflow bar exists in CodexPanel as well.
      const codexParaBars = host.querySelectorAll<HTMLElement>('[data-testid="agent-para-actions"]')
      expect(codexParaBars.length).toBeGreaterThan(0)

      // New Document + Copy.
      await act(async () => {
        codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-newdoc"]')!.click()
        codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-copy"]')!.click()
        await Promise.resolve()
      })
      expect(openUntitled).toHaveBeenCalledWith('NEW_LINE')
      expect(writeClipboardText).toHaveBeenCalledWith('NEW_LINE')

      // Non-Markdown card degradation (terminal focused).
      ;(manager as unknown as { focused: CardInstance }).focused = {
        kind: 'terminal',
        path: () => null,
        title: () => 'zsh',
      } as unknown as CardInstance
      act(() => {
        for (const cb of changeListeners) cb()
      })
      const insertBtn = codeBar.querySelector<HTMLButtonElement>('[data-testid="agent-bf-insert"]')!
      expect(insertBtn.getAttribute('aria-disabled')).toBe('true')
      act(() => {
        insertBtn.click()
      })
      expect(editorHarness.view.state.doc.toString()).toBe(initial)
    } finally {
      editorHarness.cleanup()
    }
  })
})

describe('Streaming safety & performance regressions (Issue #341 P0 fix)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    vi.useRealTimers()
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
  })

  it('never enters an infinite loop on any character-by-character streaming Markdown prefix', () => {
    const samples = [
      '## ',
      '###   ',
      '###### ',
      '```ts title="foo"\nconst x = 1\n```',
      '````markdown\n```ts\nconst inner = true\n```\n````',
      '```inline```',
      '- ',
      '1. ',
      '> ',
      [
        '# Heading 1',
        '## ',
        '### Title with `src/App.tsx:42`',
        '#### Level 4',
        '##### Level 5',
        '###### Level 6',
        '',
        '> Quote line 1',
        '> Quote line 2',
        '',
        '- item 1',
        '- ',
        '1. ordered 1',
        '2. ',
        '',
        'Inline ```triple``` text and docs/adr/0025.md:10-20.',
        '',
        '```ts title="example.ts" linenos',
        'export const answer = 42',
        '```',
        '',
        '````markdown',
        '```sh',
        'echo nested',
        '```',
        '````',
      ].join('\n'),
    ]

    root = createRoot(host)
    for (const sample of samples) {
      for (let len = 1; len <= sample.length; len++) {
        const prefix = sample.slice(0, len)
        act(() => {
          root!.render(<AgentMarkdown text={prefix} variant="agy" streaming />)
        })
      }
      // Also verify completed render with Codex variant.
      act(() => {
        root!.render(<AgentMarkdown text={sample} variant="codex" streaming={false} />)
      })
    }

    // Final full document rendered heading, nested 4-backtick code block, and valid file:line ref.
    expect(host.querySelectorAll('pre').length).toBeGreaterThanOrEqual(2)
    expect(host.textContent).toContain('echo nested')
    expect(host.textContent).toContain('export const answer = 42')
  })

  it('batches high-frequency Antigravity assistantDelta bursts and flushes synchronously on turnCompleted', () => {
    vi.useFakeTimers()
    const notifySpy = vi.fn()
    const unsub = subscribeAntigravity(notifySpy)
    try {
      // 20 rapid tokens arrive inside a single 32ms frame.
      for (let k = 0; k < 20; k++) {
        applyAntigravityEvent({
          type: 'assistantDelta',
          sessionId: 'sess-batch',
          turnId: 'turn-batch',
          delta: `t${k} `,
        })
      }
      // Leading edge emitted immediately once; remaining 19 chunks are buffered.
      expect(notifySpy).toHaveBeenCalledTimes(1)
      expect(getAntigravityState().messagesBySession['sess-batch'][0].text).toBe('t0 ')

      // Trailing edge flushes all 19 buffered tokens in a single emit after 32ms.
      vi.advanceTimersByTime(35)
      expect(notifySpy).toHaveBeenCalledTimes(2)
      expect(getAntigravityState().messagesBySession['sess-batch'][0].text).toBe(
        Array.from({ length: 20 }, (_, k) => `t${k} `).join(''),
      )

      // Mid-window buffered tokens flush synchronously before turnCompleted.
      applyAntigravityEvent({
        type: 'assistantDelta',
        sessionId: 'sess-batch',
        turnId: 'turn-batch',
        delta: 'tail1 ',
      })
      applyAntigravityEvent({
        type: 'assistantDelta',
        sessionId: 'sess-batch',
        turnId: 'turn-batch',
        delta: 'tail2',
      })
      applyAntigravityEvent({
        type: 'turnCompleted',
        sessionId: 'sess-batch',
        turnId: 'turn-batch',
        stopReason: 'end_turn',
      })
      const finalMsg = getAntigravityState().messagesBySession['sess-batch'][0]
      expect(finalMsg.text.endsWith('tail1 tail2')).toBe(true)
      expect(finalMsg.streaming).toBe(false)
    } finally {
      unsub()
    }
  })

  it('batches high-frequency Codex assistantDelta bursts and flushes synchronously on turnCompleted', () => {
    vi.useFakeTimers()
    applyCodexEvent({
      type: 'threadUpdated',
      thread: {
        id: 'thr-batch',
        title: 'Batch',
        createdAt: null,
        updatedAt: null,
        cwd: '/ws',
      },
    })
    applyCodexEvent({ type: 'turnStarted', threadId: 'thr-batch', turnId: 'turn-b1' })

    const notifySpy = vi.fn()
    const unsub = subscribeCodex(notifySpy)
    try {
      for (let k = 0; k < 15; k++) {
        applyCodexEvent({
          type: 'assistantDelta',
          threadId: 'thr-batch',
          turnId: 'turn-b1',
          itemId: 'msg-1',
          delta: `c${k}-`,
        })
      }
      expect(notifySpy).toHaveBeenCalledTimes(1)
      expect(getCodexState().turnsByThread['thr-batch'][0].assistantText).toBe('c0-')

      vi.advanceTimersByTime(35)
      expect(notifySpy).toHaveBeenCalledTimes(2)
      expect(getCodexState().turnsByThread['thr-batch'][0].assistantText).toBe(
        Array.from({ length: 15 }, (_, k) => `c${k}-`).join(''),
      )

      applyCodexEvent({
        type: 'assistantDelta',
        threadId: 'thr-batch',
        turnId: 'turn-b1',
        itemId: 'msg-1',
        delta: 'END',
      })
      applyCodexEvent({
        type: 'turnCompleted',
        threadId: 'thr-batch',
        turnId: 'turn-b1',
        status: 'completed',
        finalText: null,
      })
      const finalTurn = getCodexState().turnsByThread['thr-batch'][0]
      expect(finalTurn.assistantText.endsWith('END')).toBe(true)
      expect(finalTurn.status).toBe('completed')
    } finally {
      unsub()
    }
  })
})
