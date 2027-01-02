import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { MetadataDocumentUpdatedEvent } from './types'

type EventHandler = (event: { payload: MetadataDocumentUpdatedEvent }) => void

const harness = vi.hoisted(() => {
  let activeHandler: EventHandler | null = null
  let unlistenCalls = 0
  let listenCalls = 0
  let invokeCalls = 0
  let listenImpl: (event: string, handler: EventHandler) => Promise<() => void> = async (
    _event,
    handler,
  ) => {
    activeHandler = handler
    return () => {
      unlistenCalls++
      if (activeHandler === handler) activeHandler = null
    }
  }
  let invokeImpl: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> = async () => ({
    id: 'prov-1',
    possiblyOutdated: false,
  })

  return {
    reset() {
      activeHandler = null
      unlistenCalls = 0
      listenCalls = 0
      invokeCalls = 0
      listenImpl = async (_event, handler) => {
        activeHandler = handler
        return () => {
          unlistenCalls++
          if (activeHandler === handler) activeHandler = null
        }
      }
      invokeImpl = async () => ({ id: 'prov-1', possiblyOutdated: false })
    },
    get activeHandler() {
      return activeHandler
    },
    get unlistenCalls() {
      return unlistenCalls
    },
    get listenCalls() {
      return listenCalls
    },
    get invokeCalls() {
      return invokeCalls
    },
    setListenImpl(fn: (event: string, handler: EventHandler) => Promise<() => void>) {
      listenImpl = fn
    },
    setInvokeImpl(fn: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>) {
      invokeImpl = fn
    },
    emit(payload: MetadataDocumentUpdatedEvent) {
      activeHandler?.({ payload })
    },
    listenMock: vi.fn((event: string, handler: EventHandler) => {
      listenCalls++
      return listenImpl(event, handler)
    }),
    invokeMock: vi.fn((cmd: string, args?: Record<string, unknown>) => {
      invokeCalls++
      return invokeImpl(cmd, args)
    }),
  }
})

vi.mock('@tauri-apps/api/event', () => ({
  listen: harness.listenMock,
  emit: vi.fn(async () => {}),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: harness.invokeMock,
  Channel: class MockChannel<T = unknown> {
    onmessage: ((message: T) => void) | null = null
  },
}))

import { tauriPlatform } from './tauri'
import { detectPlatformOS } from './os'

it('sends the Markdown save directory as a separate optional native dialog hint', async () => {
  harness.setInvokeImpl(async () => null)
  await tauriPlatform.saveMarkdownDialog('untitled.md', 'Save', '/docs')
  expect(harness.invokeMock).toHaveBeenLastCalledWith('save_markdown_dialog', {
    suggestedName: 'untitled.md',
    title: 'Save',
    initialDirectory: '/docs',
  })
  await tauriPlatform.saveMarkdownDialog('note.md')
  expect(harness.invokeMock).toHaveBeenLastCalledWith('save_markdown_dialog', {
    suggestedName: 'note.md',
    title: null,
    initialDirectory: null,
  })
})

describe('tauriPlatform metadata-document-updated ordering & hub', () => {
  beforeEach(() => {
    harness.reset()
    harness.listenMock.mockClear()
    harness.invokeMock.mockClear()
  })

  it('awaits Tauri listen registration before invoking metadata_resolve_document', async () => {
    const order: string[] = []
    let finishListen!: () => void
    let registeredHandler: EventHandler | null = null

    harness.setListenImpl((_event, handler) => {
      order.push('listen:start')
      return new Promise<() => void>((resolve) => {
        finishListen = () => {
          registeredHandler = handler
          order.push('listen:ready')
          resolve(() => {
            if (registeredHandler === handler) registeredHandler = null
            order.push('unlisten')
          })
        }
      })
    })

    harness.setInvokeImpl(async (cmd) => {
      order.push(`invoke:${cmd}`)
      // Simulate Rust immediately emitting metadata-document-updated during resolve.
      expect(registeredHandler).not.toBeNull()
      registeredHandler!({
        payload: {
          id: 'orig-doc',
          previousId: 'prov-doc',
          path: '/private/tmp/wb/renamed.pdf',
          possiblyOutdated: false,
        },
      })
      return { id: 'prov-doc', possiblyOutdated: false }
    })

    const received: MetadataDocumentUpdatedEvent[] = []
    const unsub = tauriPlatform.onMetadataDocumentUpdated((ev) => {
      order.push(`cb:${ev.id}`)
      received.push(ev)
    })

    const resolvePromise = tauriPlatform.metadataResolveDocument('/tmp/wb/renamed.pdf', 'pdf')

    // Yield microtasks: invoke MUST NOT run until listen() has resolved.
    await Promise.resolve()
    await Promise.resolve()
    expect(harness.invokeCalls).toBe(0)
    expect(order).toEqual(['listen:start'])

    finishListen()
    const ref = await resolvePromise

    expect(ref).toEqual({ id: 'prov-doc', possiblyOutdated: false })
    expect(order).toEqual([
      'listen:start',
      'listen:ready',
      'invoke:metadata_resolve_document',
      'cb:orig-doc',
    ])
    expect(received).toHaveLength(1)
    expect(received[0].id).toBe('orig-doc')

    unsub()
    expect(order[order.length - 1]).toBe('unlisten')
  })

  it('fans events out to multiple subscribers on a single shared listener and unsubscribes cleanly', async () => {
    const a: string[] = []
    const b: string[] = []

    const unsubA = tauriPlatform.onMetadataDocumentUpdated((ev) => a.push(ev.id))
    const unsubB = tauriPlatform.onMetadataDocumentUpdated((ev) => b.push(ev.id))
    await Promise.resolve()

    expect(harness.listenCalls).toBe(1)

    harness.emit({
      id: 'doc-1',
      previousId: 'prov-1',
      path: '/ws/a.pdf',
      possiblyOutdated: false,
    })
    expect(a).toEqual(['doc-1'])
    expect(b).toEqual(['doc-1'])

    // Unsubscribing A leaves the shared listener active for B.
    unsubA()
    expect(harness.unlistenCalls).toBe(0)
    harness.emit({
      id: 'doc-2',
      previousId: 'prov-2',
      path: '/ws/b.pdf',
      possiblyOutdated: true,
    })
    expect(a).toEqual(['doc-1'])
    expect(b).toEqual(['doc-1', 'doc-2'])

    // Unsubscribing the last subscriber tears down the underlying Tauri listener.
    unsubB()
    expect(harness.unlistenCalls).toBe(1)
    expect(harness.activeHandler).toBeNull()
  })

  it('does not leak the underlying listener when unsubscribed before listen resolves', async () => {
    let resolveListen!: (unlisten: () => void) => void
    const unlistenSpy = vi.fn()
    harness.setListenImpl(
      () =>
        new Promise<() => void>((resolve) => {
          resolveListen = resolve
        }),
    )

    const cb = vi.fn()
    const unsub = tauriPlatform.onMetadataDocumentUpdated(cb)
    unsub()

    resolveListen(unlistenSpy)
    await Promise.resolve()
    await Promise.resolve()

    expect(unlistenSpy).toHaveBeenCalledTimes(1)
    expect(cb).not.toHaveBeenCalled()
  })

  it('tears down search listeners that unsubscribe before listen resolves', async () => {
    const expectNoLeak = async (subscribe: (cb: () => void) => () => void): Promise<void> => {
      let resolveListen!: (unlisten: () => void) => void
      let handler: EventHandler | null = null
      const unlistenSpy = vi.fn()
      harness.setListenImpl(
        (_event, h) =>
          new Promise<() => void>((resolve) => {
            handler = h
            resolveListen = resolve
          }),
      )

      const cb = vi.fn()
      const unsub = subscribe(cb)
      unsub()

      // An event arriving before listen() resolves must not reach the callback.
      handler!({ payload: {} as MetadataDocumentUpdatedEvent })
      expect(cb).not.toHaveBeenCalled()

      resolveListen(unlistenSpy)
      await Promise.resolve()
      await Promise.resolve()

      expect(unlistenSpy).toHaveBeenCalledTimes(1)
      expect(cb).not.toHaveBeenCalled()
    }

    await expectNoLeak((cb) => tauriPlatform.onSearchResult(cb))
    await expectNoLeak((cb) => tauriPlatform.onSearchDone(cb))
    await expectNoLeak((cb) => tauriPlatform.onSearchError(cb))
  })

  it('delivers search events until the subscription is disposed', async () => {
    const received: unknown[] = []
    const unsub = tauriPlatform.onSearchError((p) => received.push(p))
    await Promise.resolve()
    await Promise.resolve()

    harness.emit({} as MetadataDocumentUpdatedEvent)
    expect(received).toHaveLength(1)

    unsub()
    harness.emit({} as MetadataDocumentUpdatedEvent)
    expect(received).toHaveLength(1)
  })

  it('recovers and retries listener registration after a transient listen failure', async () => {
    let attempt = 0
    let registered: EventHandler | null = null
    const unlistenSpy = vi.fn()

    harness.setListenImpl(async (_event, handler) => {
      attempt++
      if (attempt === 1) throw new Error('ipc not ready')
      registered = handler
      return () => {
        unlistenSpy()
        registered = null
      }
    })

    const received: string[] = []
    const unsub = tauriPlatform.onMetadataDocumentUpdated((ev) => received.push(ev.id))
    await Promise.resolve()
    await Promise.resolve()

    // Second attempt via metadataResolveDocument succeeds and wires the hub.
    await tauriPlatform.metadataResolveDocument('/ws/retry.pdf', 'pdf')
    expect(attempt).toBe(2)
    expect(registered).not.toBeNull()
    registered!({
      payload: {
        id: 'doc-ok',
        previousId: 'prov-1',
        path: '/ws/retry.pdf',
        possiblyOutdated: false,
      },
    })
    expect(received).toEqual(['doc-ok'])

    unsub()
    expect(unlistenSpy).toHaveBeenCalledTimes(1)
  })

  it('forwards setMenu checked items and setMenuItemChecked to Rust IPC commands', async () => {
    const spec = {
      submenus: [
        {
          title: 'View',
          items: [
            {
              kind: 'command' as const,
              id: 'view.focusMode',
              title: 'Focus Mode',
              accelerator: 'CmdOrCtrl+.',
              checked: true,
            },
          ],
        },
      ],
    }
    await tauriPlatform.setMenu(spec)
    expect(harness.invokeMock).toHaveBeenCalledWith('set_menu', { spec })

    await tauriPlatform.setMenuItemChecked('view.focusMode', false)
    expect(harness.invokeMock).toHaveBeenCalledWith('set_menu_item_checked', {
      id: 'view.focusMode',
      checked: false,
    })
  })
})

describe('detectPlatformOS & tauriPlatform.os', () => {
  it('detects mac, windows, and linux from user-agent strings', () => {
    // macOS WKWebView and Darwin user agents
    expect(
      detectPlatformOS(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      ),
    ).toBe('mac')
    expect(detectPlatformOS('Darwin/24.0.0')).toBe('mac')

    // Windows WebView2 / Win32 / WOW64 user agents
    expect(
      detectPlatformOS(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0',
      ),
    ).toBe('windows')
    expect(detectPlatformOS('Mozilla/5.0 (Windows NT 6.1; WOW64)')).toBe('windows')

    // Linux WebKitGTK / Firefox user agents
    expect(
      detectPlatformOS('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)'),
    ).toBe('linux')
    expect(
      detectPlatformOS(
        'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0',
      ),
    ).toBe('linux')
  })

  it('exposes the detected host OS on tauriPlatform instead of hardcoding mac', async () => {
    const cases: Array<[string, 'mac' | 'windows' | 'linux']> = [
      [
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Edg/120.0.0.0',
        'windows',
      ],
      ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)', 'linux'],
      [
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
        'mac',
      ],
    ]
    try {
      for (const [ua, expected] of cases) {
        vi.stubGlobal('navigator', { userAgent: ua })
        vi.resetModules()
        const mod = await import('./tauri')
        expect(mod.tauriPlatform.os).toBe(expected)
      }
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })
})

describe('tauriPlatform EPUB bridge (ADR 0016)', () => {
  beforeEach(() => {
    harness.reset()
    harness.invokeMock.mockClear()
  })

  it('invokes epub_open and epub_read_chapter with exact parameters', async () => {
    harness.setInvokeImpl(async (cmd) => {
      if (cmd === 'epub_open') {
        return {
          path: '/books/test.epub',
          title: 'Test',
          authors: [],
          language: null,
          identifier: null,
          coverHref: null,
          spine: [],
          toc: [],
        }
      }
      return {
        spineIndex: 0,
        href: 'OEBPS/ch1.xhtml',
        mediaType: 'application/xhtml+xml',
        xhtml: '',
      }
    })

    const meta = await tauriPlatform.epubOpen('/books/test.epub')
    expect(meta.title).toBe('Test')
    expect(harness.invokeMock).toHaveBeenCalledWith('epub_open', { path: '/books/test.epub' })

    const ch = await tauriPlatform.epubReadChapter('/books/test.epub', 0)
    expect(ch.href).toBe('OEBPS/ch1.xhtml')
    expect(harness.invokeMock).toHaveBeenCalledWith('epub_read_chapter', {
      path: '/books/test.epub',
      spineIndex: 0,
    })
  })

  it('builds percent-encoded wbepub asset URLs for macOS/Linux and Windows', async () => {
    try {
      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      })
      expect(tauriPlatform.epubAssetUrl('/books/my book.epub', 'OEBPS/images/fig 1.png')).toBe(
        'wbepub://localhost/%2Fbooks%2Fmy%20book.epub/OEBPS%2Fimages%2Ffig%201.png',
      )

      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/120.0.0.0',
      })
      expect(tauriPlatform.epubAssetUrl('C:\\Books\\a.epub', 'OEBPS/img.png')).toBe(
        'http://wbepub.localhost/C%3A%5CBooks%5Ca.epub/OEBPS%2Fimg.png',
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('tauriPlatform terminal PTY bridge (ADR 0010)', () => {
  beforeEach(() => {
    harness.reset()
    harness.invokeMock.mockClear()
  })

  it('wires all 7 terminal commands and decodes Channel/snapshot base64 payloads', async () => {
    let spawnChannel: { onmessage: ((msg: unknown) => void) | null } | null = null
    let attachChannel: { onmessage: ((msg: unknown) => void) | null } | null = null

    harness.setInvokeImpl(async (cmd, args) => {
      switch (cmd) {
        case 'terminal_spawn':
          spawnChannel = (args?.onOutput ?? null) as {
            onmessage: ((msg: unknown) => void) | null
          } | null
          return {
            sessionId: 'term-1',
            title: 'zsh',
            cwd: '/tmp',
            shell: '/bin/zsh',
            running: true,
            exitCode: null,
            cols: 80,
            rows: 24,
          }
        case 'terminal_attach':
          attachChannel = (args?.onOutput ?? null) as {
            onmessage: ((msg: unknown) => void) | null
          } | null
          return {
            sessionId: 'term-1',
            // "hello" in base64
            snapshotBase64: 'aGVsbG8=',
            running: true,
            exitCode: null,
            cols: 120,
            rows: 40,
          }
        case 'terminal_has_foreground_process':
          return { hasForegroundProcess: true, processName: 'vim' }
        case 'terminal_list':
          return [
            {
              sessionId: 'term-1',
              title: 'zsh',
              cwd: '/tmp',
              shell: '/bin/zsh',
              running: true,
              exitCode: null,
              cols: 120,
              rows: 40,
            },
          ]
        default:
          return undefined
      }
    })

    const events1: Array<{ kind: string; text?: string; exitCode?: number | null }> = []
    const decoder = new TextDecoder()
    const spawned = await tauriPlatform.terminalSpawn(
      { cwd: '/tmp', cols: 80, rows: 24, colorScheme: 'light' },
      (ev) => {
        if (ev.kind === 'data') {
          events1.push({ kind: 'data', text: decoder.decode(ev.data) })
        } else {
          events1.push({ kind: 'exit', exitCode: ev.exitCode })
        }
      },
    )
    expect(spawned.sessionId).toBe('term-1')
    expect(spawnChannel).not.toBeNull()
    expect(harness.invokeMock).toHaveBeenCalledWith(
      'terminal_spawn',
      expect.objectContaining({
        opts: { cwd: '/tmp', cols: 80, rows: 24, colorScheme: 'light' },
      }),
    )

    // Simulate Rust pushing a UTF-8 batch ("hi!") and an exit event over the Tauri Channel.
    spawnChannel!.onmessage?.({ kind: 'data', dataBase64: 'aGkh' })
    spawnChannel!.onmessage?.({ kind: 'exit', exitCode: 0 })
    expect(events1).toEqual([
      { kind: 'data', text: 'hi!' },
      { kind: 'exit', exitCode: 0 },
    ])

    await tauriPlatform.terminalWrite('term-1', 'ls\n')
    expect(harness.invokeMock).toHaveBeenCalledWith('terminal_write', {
      sessionId: 'term-1',
      data: 'ls\n',
    })

    await tauriPlatform.terminalResize('term-1', 120, 40)
    expect(harness.invokeMock).toHaveBeenCalledWith('terminal_resize', {
      sessionId: 'term-1',
      cols: 120,
      rows: 40,
    })

    const events2: string[] = []
    const attached = await tauriPlatform.terminalAttach('term-1', (ev) => {
      if (ev.kind === 'data') events2.push(decoder.decode(ev.data))
    })
    expect(decoder.decode(attached.snapshot)).toBe('hello')
    expect(attachChannel).not.toBeNull()
    attachChannel!.onmessage?.({ kind: 'data', dataBase64: 'b2s=' })
    expect(events2).toEqual(['ok'])

    const fg = await tauriPlatform.terminalHasForegroundProcess('term-1')
    expect(fg).toEqual({ hasForegroundProcess: true, processName: 'vim' })

    const list = await tauriPlatform.terminalList()
    expect(list).toHaveLength(1)
    expect(list[0].sessionId).toBe('term-1')

    await tauriPlatform.terminalKill('term-1')
    expect(harness.invokeMock).toHaveBeenCalledWith('terminal_kill', { sessionId: 'term-1' })
  })

  it('forwards v0.8 derived Markdown index & toggle_markdown_task commands to Rust IPC', async () => {
    harness.invokeMock.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'md_index_sync_workspace':
          return {
            workspaceRoot: '/ws',
            totalFiles: 3,
            indexedFiles: 3,
            skippedFiles: 0,
            removedFiles: 0,
            durationMs: 4,
          }
        case 'md_index_refresh_file':
          return true
        case 'md_index_files':
          return [{ path: '/ws/a.md', relPath: 'a.md', title: 'A', headings: ['A'] }]
        case 'md_index_backlinks':
          return []
        case 'md_index_tasks':
          return { tasks: [], countsByDate: {} }
        case 'toggle_markdown_task':
          return { updated: true, conflict: false, checked: true, newLineHash: 'new-hash' }
        default:
          return undefined
      }
    })

    const sync = await tauriPlatform.mdIndexSyncWorkspace('/ws')
    expect(sync.indexedFiles).toBe(3)
    expect(harness.invokeMock).toHaveBeenCalledWith('md_index_sync_workspace', {
      workspaceRoot: '/ws',
    })

    expect(await tauriPlatform.mdIndexRefreshFile('/ws', '/ws/a.md')).toBe(true)
    expect(harness.invokeMock).toHaveBeenCalledWith('md_index_refresh_file', {
      workspaceRoot: '/ws',
      path: '/ws/a.md',
    })

    expect(await tauriPlatform.mdIndexFiles('/ws')).toHaveLength(1)
    expect(await tauriPlatform.mdIndexBacklinks('/ws', '/ws/a.md')).toEqual([])
    expect(await tauriPlatform.mdIndexTasks('/ws', { checked: false })).toEqual({
      tasks: [],
      countsByDate: {},
    })
    expect(harness.invokeMock).toHaveBeenCalledWith('md_index_tasks', {
      workspaceRoot: '/ws',
      filter: { checked: false },
    })

    const toggle = await tauriPlatform.toggleMarkdownTask('/ws/a.md', 5, false, 'old-hash')
    expect(toggle.updated).toBe(true)
    expect(harness.invokeMock).toHaveBeenCalledWith('toggle_markdown_task', {
      path: '/ws/a.md',
      line: 5,
      expectedChecked: false,
      expectedLineHash: 'old-hash',
    })
  })

  it('forwards ADR 0018 SSH spawn, config host list, and saved bookmark CRUD to Rust IPC', async () => {
    let sshChannel: { onmessage: ((msg: unknown) => void) | null } | null = null
    harness.invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      switch (cmd) {
        case 'terminal_spawn_ssh':
          sshChannel = (args?.onOutput as typeof sshChannel) ?? null
          return {
            sessionId: 'term-9',
            sessionKind: 'ssh',
            sshTarget: 'prod',
            title: 'prod',
            cwd: '/Users/test',
            shell: '/usr/bin/ssh',
            running: true,
            exitCode: null,
            cols: 80,
            rows: 24,
          }
        case 'ssh_list_config_hosts':
          return [{ alias: 'prod', hostName: '10.0.0.5', user: 'deploy', port: 2222 }]
        case 'ssh_saved_hosts_list':
          return [{ id: 'ssh-1', name: 'Prod', host: '10.0.0.5', user: 'deploy', port: 2222 }]
        case 'ssh_saved_host_upsert':
          return { id: 'ssh-2', name: 'Staging', host: '10.0.0.6' }
        case 'ssh_saved_host_delete':
          return true
        default:
          return undefined
      }
    })

    const received: string[] = []
    const decoder = new TextDecoder()
    const info = await tauriPlatform.terminalSpawnSsh(
      { target: { kind: 'alias', alias: 'prod' }, cols: 80, rows: 24, colorScheme: 'dark' },
      (ev) => {
        if (ev.kind === 'data') received.push(decoder.decode(ev.data))
      },
    )
    expect(info.sessionKind).toBe('ssh')
    expect(info.sshTarget).toBe('prod')
    expect(sshChannel).not.toBeNull()
    sshChannel!.onmessage?.({ kind: 'data', dataBase64: 'b2s=' })
    expect(received).toEqual(['ok'])
    expect(harness.invokeMock).toHaveBeenCalledWith(
      'terminal_spawn_ssh',
      expect.objectContaining({
        opts: { target: { kind: 'alias', alias: 'prod' }, cols: 80, rows: 24, colorScheme: 'dark' },
      }),
    )

    expect(await tauriPlatform.sshListConfigHosts()).toEqual([
      { alias: 'prod', hostName: '10.0.0.5', user: 'deploy', port: 2222 },
    ])
    expect(await tauriPlatform.sshSavedHostsList()).toHaveLength(1)
    expect(await tauriPlatform.sshSavedHostUpsert({ name: 'Staging', host: '10.0.0.6' })).toEqual({
      id: 'ssh-2',
      name: 'Staging',
      host: '10.0.0.6',
    })
    expect(await tauriPlatform.sshSavedHostDelete('ssh-2')).toBe(true)
    expect(harness.invokeMock).toHaveBeenCalledWith('ssh_saved_host_delete', { id: 'ssh-2' })
  })

  it('forwards ADR 0019 table commands and propagates FORMULA_OVERWRITE_BLOCKED errors', async () => {
    harness.invokeMock.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'table_open':
          return {
            sessionId: 'tbl-1',
            path: '/ws/budget.xlsx',
            format: 'xlsx',
            delimiter: null,
            hasBom: false,
            readOnly: false,
            readOnlyReason: null,
            hasFormulas: true,
            formulaCount: 2,
            dirty: false,
            sheets: [
              {
                index: 0,
                name: 'Budget',
                rowCount: 4,
                colCount: 2,
                hasFormulas: true,
                formulaCount: 2,
              },
            ],
          }
        case 'table_read_window':
          return {
            sheetIndex: 0,
            rowOffset: 0,
            colOffset: 0,
            totalRows: 4,
            rawRowCount: 4,
            totalCols: 2,
            rows: [
              ['Item', 'Cost'],
              ['A', '10'],
            ],
            sourceRowIndices: [0, 1],
          }
        case 'table_query':
          return {
            sheetIndex: 0,
            matchedRows: 2,
            rawRowCount: 4,
            window: {
              sheetIndex: 0,
              rowOffset: 0,
              colOffset: 0,
              totalRows: 2,
              rawRowCount: 4,
              totalCols: 2,
              rows: [['A', '10']],
              sourceRowIndices: [1],
            },
          }
        case 'table_mutate':
          return {
            sheet: {
              index: 0,
              name: 'Budget',
              rowCount: 4,
              colCount: 2,
              hasFormulas: true,
              formulaCount: 2,
            },
            filteredRowCount: 2,
            dirty: true,
          }
        case 'table_save':
          throw new Error('FORMULA_OVERWRITE_BLOCKED: workbook contains 2 formula cell(s)')
        case 'table_save_as':
          return {
            path: '/ws/budget-values.xlsx',
            format: 'xlsx',
            bytesWritten: 5120,
            dirty: true,
          }
        case 'table_close':
          return true
        default:
          return undefined
      }
    })

    const opened = await tauriPlatform.tableOpen('/ws/budget.xlsx')
    expect(opened.sessionId).toBe('tbl-1')
    expect(opened.hasFormulas).toBe(true)
    expect(harness.invokeMock).toHaveBeenCalledWith('table_open', { path: '/ws/budget.xlsx' })

    const win = await tauriPlatform.tableReadWindow('tbl-1', 0, 0, 50, 0, 10)
    expect(win.rows).toHaveLength(2)
    expect(harness.invokeMock).toHaveBeenCalledWith('table_read_window', {
      sessionId: 'tbl-1',
      sheetIndex: 0,
      rowOffset: 0,
      rowLimit: 50,
      colOffset: 0,
      colLimit: 10,
    })

    const queried = await tauriPlatform.tableQuery('tbl-1', {
      sheetIndex: 0,
      sort: { col: 1, direction: 'desc' },
      filters: [{ col: 0, op: 'contains', value: 'A' }],
      preserveHeaderRow: true,
    })
    expect(queried.matchedRows).toBe(2)
    expect(harness.invokeMock).toHaveBeenCalledWith('table_query', {
      sessionId: 'tbl-1',
      query: {
        sheetIndex: 0,
        sort: { col: 1, direction: 'desc' },
        filters: [{ col: 0, op: 'contains', value: 'A' }],
        preserveHeaderRow: true,
      },
    })

    const mutated = await tauriPlatform.tableMutate('tbl-1', {
      kind: 'setCell',
      sheetIndex: 0,
      row: 1,
      col: 1,
      value: '25',
    })
    expect(mutated.dirty).toBe(true)
    expect(harness.invokeMock).toHaveBeenCalledWith('table_mutate', {
      sessionId: 'tbl-1',
      mutation: { kind: 'setCell', sheetIndex: 0, row: 1, col: 1, value: '25' },
    })

    await expect(tauriPlatform.tableSave('tbl-1')).rejects.toThrow(/FORMULA_OVERWRITE_BLOCKED/)

    const savedAs = await tauriPlatform.tableSaveAs('tbl-1', '/ws/budget-values.xlsx', {
      format: 'xlsx',
      scope: 'allSheets',
    })
    expect(savedAs.bytesWritten).toBe(5120)
    expect(harness.invokeMock).toHaveBeenCalledWith('table_save_as', {
      sessionId: 'tbl-1',
      destPath: '/ws/budget-values.xlsx',
      options: { format: 'xlsx', scope: 'allSheets' },
    })

    expect(await tauriPlatform.tableClose('tbl-1')).toBe(true)
    expect(harness.invokeMock).toHaveBeenCalledWith('table_close', { sessionId: 'tbl-1' })
  })

  it('invokes write_binary_file with raw Uint8Array payload and percent-encoded x-file-path header (Issue #210)', async () => {
    harness.reset()
    harness.invokeMock.mockClear()
    harness.setInvokeImpl(async () => undefined)

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    await tauriPlatform.writeBinaryFile('/ws/diagrams/系统 架构.png', bytes)
    expect(harness.invokeMock).toHaveBeenCalledWith('write_binary_file', bytes, {
      headers: { 'x-file-path': encodeURIComponent('/ws/diagrams/系统 架构.png') },
    })
  })

  it('invokes create_text_file_if_absent with path and text and returns boolean result (Issue #242)', async () => {
    harness.reset()
    harness.invokeMock.mockClear()
    harness.invokeMock.mockResolvedValueOnce(true)
    harness.invokeMock.mockResolvedValueOnce(false)

    const created = await tauriPlatform.createTextFileIfAbsent(
      '/ws/daily/2026-12-23.md',
      '# 2026-12-23\n\n',
    )
    expect(created).toBe(true)
    expect(harness.invokeMock).toHaveBeenCalledWith('create_text_file_if_absent', {
      path: '/ws/daily/2026-12-23.md',
      text: '# 2026-12-23\n\n',
    })

    const second = await tauriPlatform.createTextFileIfAbsent(
      '/ws/daily/2026-12-23.md',
      '# 2026-12-23\n\n',
    )
    expect(second).toBe(false)
  })

  it('invokes check_disk_change_detail and propagates errors fail-closed (Issue #222)', async () => {
    harness.reset()
    harness.invokeMock.mockClear()
    harness.invokeMock.mockResolvedValueOnce({ status: 'changed', fingerprint: '12:abc123' })
    const res = await tauriPlatform.checkDiskChangeDetail!('/ws/draft.md')
    expect(res).toEqual({ status: 'changed', fingerprint: '12:abc123' })
    expect(harness.invokeMock).toHaveBeenCalledWith('check_disk_change_detail', {
      path: '/ws/draft.md',
    })

    harness.invokeMock.mockRejectedValueOnce(new Error('Permission denied'))
    await expect(tauriPlatform.checkDiskChangeDetail!('/ws/unreadable.md')).rejects.toThrow(
      'Permission denied',
    )
  })

  it('invokes create_dir, rename_entry, copy_entry, trash_entry, and reveal_in_file_manager with exact args (Issue #316)', async () => {
    harness.reset()
    harness.invokeMock.mockClear()

    harness.invokeMock.mockResolvedValueOnce('/ws/notes')
    expect(await tauriPlatform.createDir('/ws/notes')).toBe('/ws/notes')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('create_dir', { path: '/ws/notes' })

    harness.invokeMock.mockResolvedValueOnce('/ws/guides')
    expect(await tauriPlatform.renameEntry('/ws/notes', '/ws/guides')).toBe('/ws/guides')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('rename_entry', {
      from: '/ws/notes',
      to: '/ws/guides',
    })

    harness.invokeMock.mockResolvedValueOnce('/ws/guides copy')
    expect(await tauriPlatform.copyEntry('/ws/guides', '/ws', null)).toBe('/ws/guides copy')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('copy_entry', {
      src: '/ws/guides',
      destDir: '/ws',
      destName: null,
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.trashEntry('/ws/guides copy')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('trash_entry', {
      path: '/ws/guides copy',
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.revealInFileManager('/ws/guides')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('reveal_in_file_manager', {
      path: '/ws/guides',
    })
  })

  it('invokes all 11 Codex app-server & installer commands and subscribes to codex-event (ADR 0024, Issue #324)', async () => {
    harness.reset()
    harness.invokeMock.mockClear()
    harness.listenMock.mockClear()

    harness.invokeMock.mockResolvedValueOnce({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.180.0',
      error: null,
      availableInstallers: ['npm', 'brew'],
    })
    const probe = await tauriPlatform.codexProbe()
    expect(probe.available).toBe(true)
    expect(probe.availableInstallers).toEqual(['npm', 'brew'])
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_probe')

    harness.invokeMock.mockResolvedValueOnce({
      method: 'npm',
      commandPreview: 'npm install -g @openai/codex',
    })
    const started = await tauriPlatform.codexInstall('npm')
    expect(started.method).toBe('npm')
    expect(started.commandPreview).toBe('npm install -g @openai/codex')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_install', { method: 'npm' })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.codexCancelInstall()
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_cancel_install')

    harness.invokeMock.mockResolvedValueOnce({
      connected: true,
      workspaceRoot: '/ws',
      binaryPath: '/opt/homebrew/bin/codex',
      serverName: 'codex-app-server',
      serverVersion: '0.180.0',
    })
    await tauriPlatform.codexConnect('/ws')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_connect', { workspaceRoot: '/ws' })

    harness.invokeMock.mockResolvedValueOnce([
      {
        id: 'gpt-5.3-codex',
        displayName: 'GPT-5.3 Codex',
        description: 'Default coding model',
        isDefault: true,
      },
    ])
    const models = await tauriPlatform.codexModelList()
    expect(models).toHaveLength(1)
    expect(models[0].id).toBe('gpt-5.3-codex')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_model_list')

    harness.invokeMock.mockResolvedValueOnce([])
    await tauriPlatform.codexThreadList('/ws')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_thread_list', {
      workspaceRoot: '/ws',
    })

    harness.invokeMock.mockResolvedValueOnce({
      id: 'thr-1',
      title: 'New thread',
      createdAt: null,
      updatedAt: null,
      cwd: '/ws',
    })
    await tauriPlatform.codexThreadStart('/ws')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_thread_start', {
      workspaceRoot: '/ws',
    })

    harness.invokeMock.mockResolvedValueOnce({
      threadId: 'thr-1',
      turnId: 'turn-1',
      status: 'in_progress',
    })
    await tauriPlatform.codexTurnStart(
      'thr-1',
      'Polish section 2',
      [{ path: 'design.md', startLine: 18, endLine: 32 }],
      'gpt-5-codex',
      'on-request',
    )
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_turn_start', {
      threadId: 'thr-1',
      input: 'Polish section 2',
      contextFiles: [{ path: 'design.md', startLine: 18, endLine: 32 }],
      model: 'gpt-5-codex',
      approvalPolicy: 'on-request',
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.codexTurnInterrupt('thr-1', 'turn-1')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_turn_interrupt', {
      threadId: 'thr-1',
      turnId: 'turn-1',
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.codexRespondApproval('approval-1', 'allow_once')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_respond_approval', {
      requestId: 'approval-1',
      decision: 'allow_once',
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.codexDisconnect()
    expect(harness.invokeMock).toHaveBeenLastCalledWith('codex_disconnect')

    const events: string[] = []
    const unsub = tauriPlatform.onCodexEvent((ev) => events.push(ev.type))
    await Promise.resolve()
    expect(harness.listenMock).toHaveBeenCalledWith('codex-event', expect.any(Function))
    unsub()
  })

  it('invokes git_ignore_append and git_undo_last_commit with exact args (Issue #330)', async () => {
    harness.reset()
    harness.invokeMock.mockClear()

    harness.invokeMock.mockResolvedValueOnce({ added: true, pattern: 'notes/drafts/' })
    expect(await tauriPlatform.gitIgnoreAppend('/ws', 'notes/drafts/')).toEqual({
      added: true,
      pattern: 'notes/drafts/',
    })
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_ignore_append', {
      workspaceRoot: '/ws',
      pattern: 'notes/drafts/',
    })

    harness.invokeMock.mockResolvedValueOnce({
      undoneSha: 'abcdef1234567890',
      undoneShortSha: 'abcdef1',
      undoneMessage: 'feat: draft',
      headShort: '1234567',
    })
    expect(await tauriPlatform.gitUndoLastCommit('/ws')).toEqual({
      undoneSha: 'abcdef1234567890',
      undoneShortSha: 'abcdef1',
      undoneMessage: 'feat: draft',
      headShort: '1234567',
    })
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_undo_last_commit', {
      workspaceRoot: '/ws',
    })
  })

  it('invokes all 10 Git Phase 2 commands with exact args (Issue #359)', async () => {
    harness.reset()
    harness.invokeMock.mockClear()

    harness.invokeMock.mockResolvedValueOnce({ commits: [], hasMore: false })
    expect(await tauriPlatform.gitLog('/ws', 10, 25)).toEqual({ commits: [], hasMore: false })
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_log', {
      workspaceRoot: '/ws',
      skip: 10,
      limit: 25,
    })

    harness.invokeMock.mockResolvedValueOnce({
      sha: 'abcdef1234567890',
      shortSha: 'abcdef1',
      title: 'feat: demo',
      body: '',
      author: 'Dev',
      timestamp: 1_700_000_000,
      files: [],
      selectedFile: null,
    })
    await tauriPlatform.gitCommitDiff('/ws', 'abcdef1', 'notes/a.md')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_commit_diff', {
      workspaceRoot: '/ws',
      sha: 'abcdef1',
      relPath: 'notes/a.md',
    })

    harness.invokeMock.mockResolvedValueOnce([])
    expect(await tauriPlatform.gitStashList('/ws')).toEqual([])
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_stash_list', {
      workspaceRoot: '/ws',
    })

    harness.invokeMock.mockResolvedValueOnce({
      index: 0,
      sha: '11111112222222',
      shortSha: '1111111',
      message: 'On main: wip',
    })
    await tauriPlatform.gitStashSave('/ws', 'wip', true)
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_stash_save', {
      workspaceRoot: '/ws',
      message: 'wip',
      includeUntracked: true,
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.gitStashApply('/ws', 1)
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_stash_apply', {
      workspaceRoot: '/ws',
      index: 1,
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.gitStashPop('/ws', 0)
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_stash_pop', {
      workspaceRoot: '/ws',
      index: 0,
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.gitStashDrop('/ws', 2)
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_stash_drop', {
      workspaceRoot: '/ws',
      index: 2,
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.gitStageHunk('/ws', 'docs/a.md', 1)
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_stage_hunk', {
      workspaceRoot: '/ws',
      relPath: 'docs/a.md',
      hunkIndex: 1,
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.gitUnstageHunk('/ws', 'docs/a.md', 0)
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_unstage_hunk', {
      workspaceRoot: '/ws',
      relPath: 'docs/a.md',
      hunkIndex: 0,
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.gitDiscardHunk('/ws', 'docs/a.md', 2)
    expect(harness.invokeMock).toHaveBeenLastCalledWith('git_discard_hunk', {
      workspaceRoot: '/ws',
      relPath: 'docs/a.md',
      hunkIndex: 2,
    })
  })

  it('wires all 8 Antigravity ACP commands and antigravity-event subscription with exact args (ADR 0025, Issue #332)', async () => {
    harness.reset()
    harness.invokeMock.mockClear()

    harness.invokeMock.mockResolvedValueOnce({
      available: true,
      binaryPath: '/Users/dev/.local/bin/agy',
      version: '1.6.1',
      authenticated: true,
      installHint: 'npm install -g @google/antigravity-cli || brew install antigravity-cli',
    })
    const probe = await tauriPlatform.antigravityProbe()
    expect(probe.available).toBe(true)
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_probe')

    harness.invokeMock.mockResolvedValueOnce({
      connected: true,
      workspaceRoot: '/ws',
      protocolVersion: 1,
      agentName: 'Antigravity ACP Server',
      agentVersion: '1.6.1',
      sandboxEnabled: true,
      sessionId: 'sess-1',
      sessions: [],
      availableModels: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: null }],
      currentModelId: 'gemini-3-pro',
    })
    const conn = await tauriPlatform.antigravityConnect('/ws')
    expect(conn.sessionId).toBe('sess-1')
    expect(conn.currentModelId).toBe('gemini-3-pro')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_connect', {
      workspaceRoot: '/ws',
    })

    harness.invokeMock.mockResolvedValueOnce({
      sessionId: 'sess-2',
      title: 'Session 2',
      cwd: '/ws',
      updatedAt: null,
    })
    await tauriPlatform.antigravitySessionNew('/ws')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_session_new', {
      workspaceRoot: '/ws',
    })

    harness.invokeMock.mockResolvedValueOnce([])
    await tauriPlatform.antigravitySessionList('/ws')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_session_list', {
      workspaceRoot: '/ws',
    })

    harness.invokeMock.mockResolvedValueOnce({
      sessionId: 'sess-old',
      title: 'Old Session',
      cwd: '/ws',
      availableModels: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: null }],
      currentModelId: 'gemini-3-pro',
      availableModes: [{ id: 'code', name: 'Code', description: null }],
      currentModeId: 'code',
      messages: [{ role: 'user', text: 'Hi' }],
    })
    const loaded = await tauriPlatform.antigravitySessionLoad('/ws', 'sess-old')
    expect(loaded.sessionId).toBe('sess-old')
    expect(loaded.currentModeId).toBe('code')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_session_load', {
      workspaceRoot: '/ws',
      sessionId: 'sess-old',
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.antigravitySetConfig('/ws', 'sess-old', {
      modelId: 'gemini-3-pro',
      modeId: 'plan',
    })
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_set_config', {
      workspaceRoot: '/ws',
      sessionId: 'sess-old',
      modelId: 'gemini-3-pro',
      modeId: 'plan',
    })

    harness.invokeMock.mockResolvedValueOnce({ turnId: 'turn-1', sessionId: 'sess-2' })
    await tauriPlatform.antigravityPromptStart('/ws', 'sess-2', 'Review doc', [
      { relPath: 'docs/a.md', startLine: 1, endLine: 5 },
    ])
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_prompt_start', {
      workspaceRoot: '/ws',
      sessionId: 'sess-2',
      prompt: 'Review doc',
      fileRefs: [{ relPath: 'docs/a.md', startLine: 1, endLine: 5 }],
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.antigravityPromptCancel('sess-2')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_prompt_cancel', {
      sessionId: 'sess-2',
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.antigravityRespondPermission('perm-1', 'allow_once')
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_respond_permission', {
      requestId: 'perm-1',
      decision: 'allow_once',
    })

    harness.invokeMock.mockResolvedValueOnce(undefined)
    await tauriPlatform.antigravityDisconnect()
    expect(harness.invokeMock).toHaveBeenLastCalledWith('antigravity_disconnect')

    const received: unknown[] = []
    const unsub = tauriPlatform.onAntigravityEvent((ev) => received.push(ev))
    await Promise.resolve()
    await Promise.resolve()
    harness.emit({
      type: 'assistantDelta',
      sessionId: 'sess-2',
      turnId: 'turn-1',
      delta: 'Hello',
    } as unknown as MetadataDocumentUpdatedEvent)
    expect(received).toHaveLength(1)
    unsub()
  })
})
