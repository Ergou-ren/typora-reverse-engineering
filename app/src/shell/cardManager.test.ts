// @vitest-environment jsdom
// Card manager: open/dedupe/close decisions, dirty-open prompt flow, quit
// iteration, orphan recovery — all with injected fakes.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { registerShellCommands } from './shellCommands'
import { dispatchMenuCommand } from '../menu'
import { undo } from '@codemirror/commands'
import { CardManager, normalizePath } from './cardManager'
import { restoreWorkbenchSession } from './session/restore'
import { captureSession } from './session/save'
import { leaves } from './stage/splitTree'
import { isMarkdownCard } from './markdownGuard'
import { registerModule, resetModulesForTests, cardKindForPath, loadModuleForPath } from './modules'
import type { CardInstance } from './types'
import { markdownModuleDefinition } from '../modules/markdown/module'
import type { MarkdownCard } from '../modules/markdown/card'
import { WorkspaceController } from './workspaceController'
import { getCardNotice, getUi, resolveConfirmDialog, setUi } from './uiStore'
import type { Platform } from '../platform/types'

function fakePlatform(overrides: Partial<Platform> = {}): Platform & {
  files: Map<string, string>
  unsavedChoices: ('save' | 'discard' | 'cancel')[]
  finished: string[]
} {
  const files = new Map<string, string>([
    ['/docs/a.md', 'aaa'],
    ['/docs/b.md', 'bbb'],
  ])
  const unsavedChoices: ('save' | 'discard' | 'cancel')[] = []
  const finished: string[] = []
  const base = {
    kind: 'browser' as const,
    os: 'mac' as const,
    files,
    unsavedChoices,
    finished,
    canonicalizePath: async (p: string) => p,
    isPathGranted: async () => true,
    openExternalUrl: async () => {},
    snapshotRect: async () => {
      throw new Error('no snapshots in tests')
    },
    listDir: async () => [],
    watchWorkspace: async () => {},
    watchFile: async () => {},
    unwatchFile: async () => {},
    checkDiskChange: async () => 'unchanged' as const,
    openFolderDialog: async () => null,
    onFsChanged: () => () => {},
    readTextFile: async (p: string) => {
      const t = files.get(p)
      if (t === undefined) throw new Error('not found')
      return t
    },
    writeTextFile: async (p: string, t: string) => {
      files.set(p, t)
    },
    openMarkdownDialog: async () => null,
    saveMarkdownDialog: async () => null,
    saveExportDialog: async () => null,
    startupElapsedMs: async () => 0,
    devConfig: async () => ({}),
    readKeybindings: async () => ({ path: '/kb.json', text: null }),
    openKeybindingsFile: async () => '/kb.json',
    setMenu: async () => {},
    setMenuItemChecked: async () => {},
    onMenuCommand: () => () => {},
    localImageUrl: () => null,
    setDocumentState: async () => {},
    confirmUnsaved: async () => unsavedChoices.shift() ?? 'cancel',
    finishLeave: async (kind: 'close' | 'quit') => {
      finished.push(kind)
    },
    onCloseRequested: () => () => {},
    beginRecoverySession: async () => 'sess-1',
    endRecoverySession: async () => {},
    writeRecovery: async () => {},
    importImage: async () => 'assets/x.png',
    deleteRecovery: async () => {},
    listOrphanedRecovery: async () => [],
    readRecovery: async () => ({ text: '', path: null }),
    confirmRecovery: async () => 'later' as const,
    onWindowBlur: () => () => {},
  }
  return Object.assign(base, overrides) as never
}

function makeManager(platform: Platform): CardManager {
  return new CardManager({
    platform,
    notify: () => {},
  })
}

beforeEach(() => {
  resetModulesForTests()
  registerModule({
    id: 'markdown',
    fileExtensions: ['md', 'markdown'],
    definition: markdownModuleDefinition(),
  })
  document.body.innerHTML = ''
})

describe('startup session', () => {
  it('makes the focused document editable while the workspace listing is pending', async () => {
    let finishListing!: () => void
    const listing = new Promise<void>((resolve) => {
      finishListing = resolve
    })
    const listDir = vi.fn(async () => {
      await listing
      return []
    })
    const platform = fakePlatform({
      sessionLoad: async () =>
        JSON.stringify({
          version: 1,
          workspaceRoot: '/docs',
          cards: { a: { path: '/docs/a.md' } },
          stage: { type: 'leaf', cardId: 'a' },
          focused: 'a',
        }),
      listDir,
    })
    const manager = makeManager(platform)
    const controller = new WorkspaceController({
      platform,
      manager,
      notify: vi.fn(),
      fileExtensions: () => ['md'],
    })
    const before = getUi()
    const restoring = restoreWorkbenchSession(platform, controller, manager)
    try {
      await vi.waitFor(() => {
        expect(listDir).toHaveBeenCalledOnce()
        expect(manager.focused?.path()).toBe('/docs/a.md')
      })
      expect(getUi().workspaceRoot).toBe('/docs')
      const card = manager.focused as MarkdownCard
      card.view.dispatch({ changes: { from: 0, insert: 'new ' } })
      expect(card.view.state.doc.toString()).toBe('new aaa')
    } finally {
      finishListing()
      await restoring
      controller.dispose()
      manager.cards.forEach((c) => c.dispose())
      setUi(before)
    }
  })

  it('distinguishes first launch from two consecutive empty workspace restores', async () => {
    let saved: string | null = null
    const platform = fakePlatform({
      sessionLoad: async () => saved,
      restoreWindowGeometry: async () => {},
    })
    const controller = {
      setRoot: async (root: string | null) => {
        setUi({ workspaceRoot: root })
      },
    }
    expect(await restoreWorkbenchSession(platform, controller, makeManager(platform))).toBe(false)
    saved = JSON.stringify({
      version: 1,
      cards: {},
      workspaceRoot: '/docs',
      sidebar: { open: false, panel: 'search' },
    })
    const before = getUi()
    try {
      for (let i = 0; i < 2; i++) {
        const manager = makeManager(platform)
        setUi({ workspaceRoot: null, sidebarOpen: true })
        expect(await restoreWorkbenchSession(platform, controller, manager)).toBe(true)
        expect(manager.cards).toHaveLength(0)
        expect(getUi()).toMatchObject({
          workspaceRoot: '/docs',
          sidebarOpen: false,
          sidebarPanel: 'search',
        })
        saved = JSON.stringify(captureSession(manager, { x: 0, y: 0, w: 960, h: 620 }))
        const doc = await manager.openUntitled()
        expect(manager.focused).toBe(doc)
        doc!.dispose()
      }
    } finally {
      setUi(before)
    }
  })
  it.each([true, false])(
    'restores a persisted card (on shelf: %s) without a welcome card',
    async (shelf) => {
      const platform = fakePlatform({
        sessionLoad: async () =>
          JSON.stringify({
            version: 1,
            cards: { a: { path: '/docs/a.md' } },
            stage: shelf ? null : { type: 'leaf', cardId: 'a' },
            shelf: shelf ? ['a'] : [],
          }),
      })
      const manager = makeManager(platform)
      const before = getUi()
      try {
        expect(await restoreWorkbenchSession(platform, { setRoot: vi.fn() }, manager)).toBe(true)
        expect(manager.cards.map((c) => c.path())).toEqual(['/docs/a.md'])
        expect(manager.focused === null).toBe(shelf)
      } finally {
        manager.cards.forEach((c) => c.dispose())
        setUi(before)
      }
    },
  )
})

describe('normalizePath', () => {
  it('collapses duplicate slashes and dot segments with OS-aware separators and UNC roots', () => {
    // POSIX: literal backslash in filename is preserved, never rewritten to `/`.
    expect(normalizePath('/a//b/./c.md', 'mac')).toBe('/a/b/c.md')
    expect(normalizePath('/a/b/../c.md', 'linux')).toBe('/a/c.md')
    expect(normalizePath('/tmp/a\\b.pdf', 'mac')).toBe('/tmp/a\\b.pdf')
    expect(normalizePath('/tmp/a\\b.pdf', 'linux')).toBe('/tmp/a\\b.pdf')

    // Windows: backslashes normalize to `/`, drive roots and UNC share roots never pop on `..`.
    expect(normalizePath('C:\\Users\\Alice\\notes\\..\\papers\\a.pdf', 'windows')).toBe(
      'C:/Users/Alice/papers/a.pdf',
    )
    expect(normalizePath('C:\\a\\..\\..\\b.pdf', 'windows')).toBe('C:/b.pdf')
    expect(normalizePath('\\\\server\\share\\dir\\..\\a.pdf', 'windows')).toBe(
      '//server/share/a.pdf',
    )
    expect(normalizePath('//server/share/../x.pdf', 'windows')).toBe('//server/share/x.pdf')
    expect(normalizePath('//server/share/dir/../../x.pdf', 'windows')).toBe('//server/share/x.pdf')

    // Rust canonicalize() on Windows can return verbatim drive/UNC paths.
    expect(normalizePath('\\\\?\\C:\\Users\\Alice\\papers\\a.pdf', 'windows')).toBe(
      'C:/Users/Alice/papers/a.pdf',
    )
    expect(normalizePath('\\\\?\\UNC\\server\\share\\dir\\a.pdf', 'windows')).toBe(
      '//server/share/dir/a.pdf',
    )
  })
})

describe('shell module registry', () => {
  it('cardKindForPath resolves statically registered kinds', () => {
    expect(cardKindForPath('/x/note.md')?.kind).toBe('markdown')
    expect(cardKindForPath('/x/note.txt')).toBeNull()
  })
  it('lazy modules load on first use', async () => {
    resetModulesForTests()
    let loaded = false
    registerModule({
      id: 'lazy-test',
      fileExtensions: ['zz'],
      load: async () => {
        loaded = true
        return {
          id: 'lazy-test',
          cardKinds: [
            {
              kind: 'zz',
              category: 'tool' as const,
              fileExtensions: ['zz'],
              create: async () => {
                throw new Error('not needed')
              },
            },
          ],
        }
      },
    })
    expect(cardKindForPath('/x/a.zz')).toBeNull() // not yet loaded
    const kind = await loadModuleForPath('/x/a.zz')
    expect(loaded).toBe(true)
    expect(kind?.kind).toBe('zz')
  })
})

describe('cardManager multi-card flows', () => {
  function dirty(card: CardInstance) {
    if (!isMarkdownCard(card)) throw new Error('expected markdown card')
    card.view.dispatch({
      changes: { from: card.view.state.doc.length, insert: 'x' },
    })
  }

  it('file.new creates one blank card per command without disturbing an unsaved selection or undo', async () => {
    const m = makeManager(fakePlatform())
    registerShellCommands({ manager: () => m, notify: vi.fn() })
    const create = () =>
      dispatchMenuCommand('file.new', { editor: null, card: m.focused, scopes: ['global'] })
    expect(await create()).toBe(true)
    expect(m.cards.length).toBe(1)
    const first = m.focused as MarkdownCard
    first.view.dispatch({ changes: { from: 0, insert: '草稿' }, selection: { anchor: 2, head: 0 } })
    expect(await create()).toBe(true)
    expect(m.cards.length).toBe(2)
    expect(m.focused).not.toBe(first)
    expect((m.focused as MarkdownCard).view.state.doc.length).toBe(0)
    expect(first.dirtyExact()).toBe(true)
    expect(first.view.state.doc.toString()).toBe('草稿')
    expect(first.view.state.selection.main).toMatchObject({ anchor: 2, head: 0 })
    expect(undo(first.view)).toBe(true)
    expect(first.view.state.doc.length).toBe(0)
    m.cards.forEach((c) => c.dispose())
  })

  it('opening a second file splits the stage and focuses the new card', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    await m.open('/docs/a.md')
    const b = (await m.open('/docs/b.md'))!
    expect(m.cards.length).toBe(2)
    expect(m.focused).toBe(b)
    expect(m.stageTree!.type).toBe('split')
  })

  it('dedupe: opening an already-open file focuses the existing card', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    await m.open('/docs/b.md')
    const again = await m.open('/docs/a.md')
    expect(again).toBe(a)
    expect(m.cards.length).toBe(2)
    expect(m.focused).toBe(a)
  })

  it('replace mode swaps the focused card in place and shelves it', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    await m.open('/docs/a.md')
    const u = (await m.openUntitled('untitled'))!
    m.focusCard(u)
    p.files.set('/docs/c.md', 'ccc')
    const cc = (await m.open('/docs/c.md', { mode: 'replace' }))!
    expect(m.cards.includes(u)).toBe(true) // shelved, not destroyed
    expect(m.focused).toBe(cc)
    expect(m.shelf).toEqual([m.cardId(u)])
  })

  it('replace sends the replaced card to the shelf front, no prompt (§4.2)', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    dirty(a)
    // dirty state survives in the shelf — nothing is lost, so no prompt
    const b = (await m.open('/docs/b.md', { mode: 'replace' }))!
    expect(m.cards).toContain(a)
    expect(m.focused).toBe(b)
    expect(m.shelf[0]).toBe(m.cardId(a))
    expect(m.isStashed(a)).toBe(true)
    // the replaced card keeps its dirty state in the shelf
    expect(a.dirty()).toBe(true)
    expect(m.anyDirty()).toBe(true)
  })

  it('closing the focused card collapses the sibling into the space', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    expect(m.stageTree!.type).toBe('split')
    await m.close(b)
    expect(m.cards.length).toBe(1)
    expect(m.stageTree).toEqual({ type: 'leaf', cardId: m.cardId(a) })
    expect(m.focused).toBe(a)
  })

  it('closing a dirty card prompts; cancel keeps it', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    dirty(b)
    p.unsavedChoices.push('cancel')
    expect(await m.close(b)).toBe(false)
    expect(m.cards).toContain(b)
    p.unsavedChoices.push('discard')
    expect(await m.close(b)).toBe(true)
    expect(m.cards).toEqual([a])
  })

  it('closeFocusedOrWindow: no cards left closes the window', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    await m.close(a)
    expect(m.cards.length).toBe(0)
    await m.closeFocusedOrWindow()
    expect(p.finished).toEqual(['close'])
  })

  it('quit iterates dirty cards one prompt at a time; cancel stops', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    dirty(a)
    dirty(b)
    p.unsavedChoices.push('discard', 'cancel')
    await m.confirmLeave('quit')
    expect(p.finished).toEqual([])
    p.unsavedChoices.push('discard', 'discard')
    await m.confirmLeave('quit')
    expect(p.finished).toEqual(['quit'])
  })

  describe('edits made while saving before leaving (Issue #249)', () => {
    function pauseOperation() {
      let release!: () => void
      let started!: () => void
      const pending = new Promise<void>((resolve) => {
        release = resolve
      })
      const entered = new Promise<void>((resolve) => {
        started = resolve
      })
      const pause = async () => {
        started()
        await pending
      }
      return { pause, entered, release }
    }

    function pauseWrite(p: Platform, path: string) {
      const { pause, release, entered: writing } = pauseOperation()
      const write = p.writeTextFile
      const writes = vi.spyOn(p, 'writeTextFile').mockImplementation(async (target, text) => {
        if (target === path) await pause()
        await write(target, text)
      })
      return { writing, release, writes }
    }

    it.each([
      { action: 'close', conflict: false },
      { action: 'close', conflict: true },
      { action: 'quit', conflict: false },
      { action: 'quit', conflict: true },
      { action: 'restart', conflict: false },
      { action: 'save', conflict: false },
    ])(
      'keeps newer edits and recovery on $action, conflict=$conflict',
      async ({ action, conflict }) => {
        const p = fakePlatform({
          checkDiskChange: async () => (conflict ? 'changed' : 'unchanged'),
          writeRecovery: vi.fn(async () => {}),
          endRecoverySession: vi.fn(async () => {}),
          finishLeave: vi.fn(async () => {}),
        })
        const path = '/docs/a.md'
        const { writing, release, writes } = pauseWrite(p, path)
        const notify = vi.fn()
        const m = new CardManager({ platform: p, notify })
        const card = (await m.open(path)) as MarkdownCard
        try {
          card.view.dispatch({ changes: { from: 3, insert: ' / local' } })
          p.unsavedChoices.push('save')
          const leaving =
            action === 'close'
              ? m.close(card)
              : action === 'quit'
                ? m.confirmLeave('quit')
                : action === 'restart'
                  ? m.prepareForRestart()
                  : card.save()
          if (conflict) {
            await vi.waitFor(() => expect(getUi().confirmDialog?.tone).toBe('danger'))
            resolveConfirmDialog(true)
          }
          await writing
          card.view.dispatch({ changes: { from: card.view.state.doc.length, insert: ' / edit2' } })
          release()
          const result = await leaving
          if (action === 'close' || action === 'restart') expect(result).toBe(false)
          if (action === 'save') expect(result).toBe(true)
          expect(writes).toHaveBeenCalledTimes(1)
          expect(p.files.get(path)).toBe('aaa / local')
          expect(m.cards).toContain(card)
          expect(card.view.state.doc.toString()).toBe('aaa / local / edit2')
          expect(card.dirtyExact()).toBe(true)
          if (action === 'save') card.flushRecoveryNow()
          else expect(notify).toHaveBeenCalledWith('warning', expect.stringContaining('a.md'))
          await vi.waitFor(() =>
            expect(p.writeRecovery).toHaveBeenCalledWith('sess-1', 'aaa / local / edit2', path),
          )
          expect(p.endRecoverySession).not.toHaveBeenCalled()
          expect(p.finishLeave).not.toHaveBeenCalled()
        } finally {
          release()
          card.dispose()
        }
      },
    )

    it('closes after a single write if the document stays unchanged', async () => {
      const p = fakePlatform({ endRecoverySession: vi.fn(async () => {}) })
      const { writing, release, writes } = pauseWrite(p, '/docs/a.md')
      const m = makeManager(p)
      const card = (await m.open('/docs/a.md')) as MarkdownCard
      dirty(card)
      p.unsavedChoices.push('save')
      const closing = m.close(card)
      await writing
      release()
      expect(await closing).toBe(true)
      expect(writes).toHaveBeenCalledTimes(1)
      expect(p.files.get('/docs/a.md')).toBe('aaax')
      expect(m.cards).toHaveLength(0)
      await vi.waitFor(() => expect(p.endRecoverySession).toHaveBeenCalledTimes(1))
    })

    it.each([
      { action: 'quit', target: 'same' },
      { action: 'quit', target: 'other' },
      { action: 'restart', target: 'same' },
      { action: 'restart', target: 'other' },
    ])(
      'keeps the $target card edited while recovery is draining before $action',
      async ({ action, target }) => {
        const { pause, entered, release } = pauseOperation()
        const p = fakePlatform({
          deleteRecovery: pause,
          writeRecovery: vi.fn(async () => {}),
          beginRecoverySession: vi.fn(async () => 'live'),
          endRecoverySession: vi.fn(async () => {}),
        })
        const m = makeManager(p)
        const a = (await m.open('/docs/a.md')) as MarkdownCard
        const b = target === 'same' ? a : ((await m.open('/docs/b.md')) as MarkdownCard)
        try {
          dirty(a)
          p.unsavedChoices.push('save')
          const leaving = action === 'quit' ? m.confirmLeave('quit') : m.prepareForRestart()
          await entered
          // Finish the save and prompt continuations while deleteRecovery is still waiting.
          await new Promise((resolve) => setTimeout(resolve, 0))
          dirty(b)
          release()
          const result = await leaving
          if (action === 'restart') expect(result).toBe(false)
          expect(p.finished).toEqual([])
          expect(p.endRecoverySession).not.toHaveBeenCalled()
          expect(p.beginRecoverySession).toHaveBeenCalledTimes(m.cards.length)
          expect(p.files.get('/docs/a.md')).toBe('aaax')
          expect(b.dirtyExact()).toBe(true)
          await vi.waitFor(() =>
            expect(p.writeRecovery).toHaveBeenCalledWith(
              'live',
              target === 'same' ? 'aaaxx' : 'bbbx',
              b.path(),
            ),
          )
        } finally {
          release()
          for (const card of m.cards) card.dispose()
        }
      },
    )

    it('restores recovery when a draft changes after ending sessions has already started', async () => {
      const { pause, entered, release } = pauseOperation()
      let nextId = 0
      const p = fakePlatform({
        beginRecoverySession: async () => 'session-' + ++nextId,
        endRecoverySession: pause,
        writeRecovery: vi.fn(async () => {}),
      })
      const m = makeManager(p)
      const a = (await m.open('/docs/a.md')) as MarkdownCard
      const b = (await m.open('/docs/b.md')) as MarkdownCard
      try {
        dirty(a)
        p.unsavedChoices.push('discard')
        const leaving = m.confirmLeave('quit')
        await entered
        dirty(b)
        release()
        await leaving
        expect(p.finished).toEqual([])
        expect(p.files.get('/docs/a.md')).toBe('aaa')
        expect(p.files.get('/docs/b.md')).toBe('bbb')
        await vi.waitFor(() => {
          expect(p.writeRecovery).toHaveBeenCalledWith('session-3', 'aaax', a.path())
          expect(p.writeRecovery).toHaveBeenCalledWith('session-4', 'bbbx', b.path())
        })
        dirty(b)
        b.flushRecoveryNow()
        await vi.waitFor(() =>
          expect(p.writeRecovery).toHaveBeenCalledWith('session-4', 'bbbxx', b.path()),
        )
      } finally {
        release()
        a.dispose()
        b.dispose()
      }
    })

    it('allows an approved discard and edits undone back to the saved text', async () => {
      const { pause, entered, release } = pauseOperation()
      const p = fakePlatform({
        deleteRecovery: pause,
        beginRecoverySession: vi.fn(async () => 'live'),
        endRecoverySession: vi.fn(async () => {}),
      })
      const m = makeManager(p)
      const a = (await m.open('/docs/a.md')) as MarkdownCard
      const b = (await m.open('/docs/b.md')) as MarkdownCard
      p.files.set('/docs/c.md', 'ccc')
      const c = (await m.open('/docs/c.md')) as MarkdownCard
      dirty(a)
      dirty(b)
      p.unsavedChoices.push('discard', 'save')
      const leaving = m.confirmLeave('quit')
      await entered
      await new Promise((resolve) => setTimeout(resolve, 0))
      dirty(c)
      c.undo()
      release()
      await leaving
      expect(p.files.get('/docs/a.md')).toBe('aaa')
      expect(p.files.get('/docs/b.md')).toBe('bbbx')
      expect(c.dirtyExact()).toBe(false)
      expect(p.finished).toEqual(['quit'])
      expect(p.beginRecoverySession).toHaveBeenCalledTimes(3)
      expect(p.endRecoverySession).toHaveBeenCalledTimes(3)
      for (const card of m.cards) card.dispose()
    })

    it.each(['clean', 'save', 'discard'] as const)(
      'rechecks a previously %s card before ending any sessions',
      async (first) => {
        const p = fakePlatform({ endRecoverySession: vi.fn(async () => {}) })
        const { writing, release } = pauseWrite(p, '/docs/b.md')
        const m = makeManager(p)
        const a = (await m.open('/docs/a.md')) as MarkdownCard
        const b = (await m.open('/docs/b.md')) as MarkdownCard
        if (first !== 'clean') {
          dirty(a)
          p.unsavedChoices.push(first)
        }
        dirty(b)
        p.unsavedChoices.push('save')
        const leaving = m.confirmLeave('quit')
        await writing
        dirty(a)
        release()
        await leaving
        expect(a.dirtyExact()).toBe(true)
        expect(p.files.get('/docs/a.md')).toBe(first === 'save' ? 'aaax' : 'aaa')
        expect(p.files.get('/docs/b.md')).toBe('bbbx')
        expect(p.endRecoverySession).not.toHaveBeenCalled()
        expect(p.finished).toEqual([])
        a.dispose()
        b.dispose()
      },
    )
  })

  it('anyDirty reflects any dirty card', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    await m.open('/docs/b.md')
    expect(m.anyDirty()).toBe(false)
    dirty(a)
    expect(m.anyDirty()).toBe(true)
  })

  it('closes blank drafts without prompting and shows the first saved file on workspace refresh', async () => {
    const previousRoot = getUi().workspaceRoot
    const path = '/ws/发布说明.md'
    let changed!: (paths: string[], kinds: string[]) => void
    const platform = fakePlatform({
      confirmUnsaved: vi.fn(async () => 'cancel' as const),
      saveMarkdownDialog: vi.fn(async () => path),
      onFsChanged(cb) {
        changed = cb
        return () => {}
      },
    })
    platform.listDir = async () =>
      platform.files.has(path) ? [{ path, name: '发布说明.md', isDir: false }] : []
    const m = makeManager(platform)
    const ctrl = new WorkspaceController({
      platform,
      manager: m,
      notify: () => {},
      fileExtensions: () => ['md'],
    })
    try {
      await ctrl.setRoot('/ws')
      const empty = (await m.openUntitled())!
      expect(await m.close(empty)).toBe(true)
      expect(platform.confirmUnsaved).not.toHaveBeenCalled()
      expect(platform.saveMarkdownDialog).not.toHaveBeenCalled()
      expect(ctrl.tree.rows()).toEqual([])

      const draft = (await m.openUntitled()) as MarkdownCard
      const text = '# 发布说明\n\n正文'
      draft.view.dispatch({ changes: { from: 0, insert: text } })
      expect(await draft.save()).toBe(true)
      expect(platform.saveMarkdownDialog).toHaveBeenCalledWith(
        'untitled.md',
        expect.any(String),
        '/ws',
      )
      expect(platform.files.get(path)).toBe(text)
      changed([path], ['create'])
      await vi.waitFor(() => expect(ctrl.tree.rows().map((row) => row.path)).toEqual([path]))
    } finally {
      ctrl.dispose()
      for (const card of m.cards) card.dispose()
      setUi({ workspaceRoot: previousRoot })
    }
  })

  it('recovering orphans opens one new card per orphan', async () => {
    const p = fakePlatform({
      listOrphanedRecovery: async () => [
        {
          id: 'o1',
          title: 'one.md',
          savedAt: 1,
          path: null,
          diskChanged: false,
          diskMissing: false,
        },
        {
          id: 'o2',
          title: 'two.md',
          savedAt: 2,
          path: null,
          diskChanged: false,
          diskMissing: false,
        },
      ],
      confirmRecovery: async () => 'recover' as const,
      readRecovery: async (id: string) => ({ text: `recovered-${id}`, path: null }),
    })
    const m = makeManager(p)
    await m.openUntitled('start')
    const before = m.cards.length
    await m.recoverOrphans()
    expect(m.cards.length).toBe(before + 2)
    const texts = m.cards.filter(isMarkdownCard).map((c) => c.view.state.doc.toString())
    expect(texts).toContain('recovered-o1')
    expect(texts).toContain('recovered-o2')
  })

  it('new documents split rather than replace', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    await m.open('/docs/a.md')
    await m.openUntitled('new')
    expect(m.cards.length).toBe(2)
    expect(m.stageTree!.type).toBe('split')
  })
})

describe('shelf integration', () => {
  function dirty(card: CardInstance) {
    if (!isMarkdownCard(card)) throw new Error('expected markdown card')
    card.view.dispatch({
      changes: { from: card.view.state.doc.length, insert: 'x' },
    })
  }

  it('collapse moves the focused card to the shelf front and focuses the neighbor', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    expect(m.focused).toBe(b)
    await m.collapse(b)
    expect(m.shelf).toEqual([m.cardId(b)])
    expect(m.focused).toBe(a)
    expect(m.cards).toContain(b) // stashed, not destroyed
    expect(m.stageTree).toEqual({ type: 'leaf', cardId: m.cardId(a) })
    // collapse again puts the next one in front
    await m.collapse(a)
    expect(m.shelf).toEqual([m.cardId(a), m.cardId(b)])
    expect(m.focused).toBeNull()
  })

  it('collapse focuses the adjacent leaf, not the first leaf', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    p.files.set('/docs/c.md', 'ccc')
    const c = (await m.open('/docs/c.md'))!
    expect(m.focused).toBe(c)
    // visual order is [a, b, c]; collapsing c must hand focus to b
    // (adjacent), not a (the first leaf).
    await m.collapse(c)
    expect(m.focused).toBe(b)
    expect(m.focused).not.toBe(a)
    void a
  })

  it('destroying the focused card focuses the adjacent leaf', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    p.files.set('/docs/c.md', 'ccc')
    const c = (await m.open('/docs/c.md'))!
    void a
    await m.close(c)
    expect(m.focused).toBe(b)
  })

  it('swapIn exchanges stage and shelf positions, shelf order stable', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    await m.collapse(b) // shelf: [b], stage: a
    p.files.set('/docs/c.md', 'ccc')
    const c = (await m.open('/docs/c.md', { mode: 'replace' }))!
    // shelf: [a, b] (a went to front), stage: c
    expect(m.shelf).toEqual([m.cardId(a), m.cardId(b)])
    await m.swapIn(m.cardId(b))
    // b is on stage focused; c took b's slot (index 1)
    expect(m.focused).toBe(b)
    expect(m.shelf).toEqual([m.cardId(a), m.cardId(c)])
    expect(m.isStashed(b)).toBe(false)
  })

  it('opening a file whose card is in the shelf swaps it in (§4.1)', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    await m.collapse(b)
    expect(m.focused).toBe(a)
    await m.open('/docs/b.md')
    expect(m.focused).toBe(b)
    expect(m.isStashed(b)).toBe(false)
    expect(m.shelf).toEqual([m.cardId(a)])
  })

  it('close from the shelf uses the per-card prompt and removes it', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    await m.open('/docs/a.md')
    const b = (await m.open('/docs/b.md'))!
    await m.collapse(b)
    dirty(b)
    p.unsavedChoices.push('cancel')
    expect(await m.closeShelfCard(m.cardId(b))).toBe(false)
    expect(m.shelf).toContain(m.cardId(b))
    p.unsavedChoices.push('discard')
    expect(await m.closeShelfCard(m.cardId(b))).toBe(true)
    expect(m.shelf).not.toContain(m.cardId(b))
    expect(m.cards).not.toContain(b)
  })

  it('confirmLeave covers shelf cards', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    await m.open('/docs/a.md')
    const b = (await m.open('/docs/b.md'))!
    await m.collapse(b)
    dirty(b) // dirty in the shelf
    p.unsavedChoices.push('cancel')
    await m.confirmLeave('quit')
    expect(p.finished).toEqual([])
    p.unsavedChoices.push('discard')
    await m.confirmLeave('quit')
    expect(p.finished).toEqual(['quit'])
  })

  it('collapsing the last card leaves the empty stage', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    await m.collapse(a)
    expect(m.stageTree).toBeNull()
    expect(m.shelf).toEqual([m.cardId(a)])
    // swapping back onto the empty stage just places it
    await m.swapIn(m.cardId(a))
    expect(m.focused).toBe(a)
    expect(m.shelf).toEqual([])
  })
})

describe('shell excerpt and link services (ADR 0004 §2.3, ADR 0009 §2.5)', () => {
  function registerFakePdfModule(locatedCalls: Array<{ path: string; page?: number }>) {
    registerModule({
      id: 'pdf',
      fileExtensions: ['pdf'],
      definition: {
        id: 'pdf',
        cardKinds: [
          {
            kind: 'pdf',
            category: 'reader',
            fileExtensions: ['pdf'],
            create: async (_ctx, input): Promise<CardInstance> => {
              const p = input.path ?? '/docs/paper.pdf'
              return {
                kind: 'pdf',
                mount() {},
                unmount() {},
                focus() {},
                path: () => p,
                title: () => p.split('/').pop() ?? p,
                dirty: () => false,
                locate(loc) {
                  locatedCalls.push({ path: p, page: loc.page })
                },
                dispose() {},
                onChange: () => () => {},
              }
            },
          },
        ],
      },
    })
  }

  it('tracks the most recently focused Markdown card, clears it on close, and inserts as one undoable edit', async () => {
    const p = fakePlatform()
    const located: Array<{ path: string; page?: number }> = []
    registerFakePdfModule(located)
    const m = makeManager(p)

    // No Markdown card open yet.
    expect(m.lastMarkdownCard).toBeNull()
    expect(m.insertIntoLastMarkdownCard('> excerpt')).toBe(false)

    const mdA = (await m.open('/docs/a.md'))!
    const mdB = (await m.open('/docs/b.md'))!
    expect(m.lastMarkdownCard).toBe(mdB)

    // Focusing mdA updates MRU; focusing a PDF keeps mdA as last Markdown card.
    m.focusCard(mdA)
    expect(m.lastMarkdownCard).toBe(mdA)
    const pdf = (await m.open('/docs/paper.pdf'))!
    expect(m.focused).toBe(pdf)
    expect(m.lastMarkdownCard).toBe(mdA)

    // Position caret in mdA at offset 2 ("aa|a") and insert excerpt.
    expect(isMarkdownCard(mdA)).toBe(true)
    if (!isMarkdownCard(mdA)) return
    mdA.view.dispatch({ selection: { anchor: 2 } })

    const snippet = '> quote\n>\n> —— [paper.pdf, p. 12](paper.pdf#page=12)'
    expect(m.insertIntoLastMarkdownCard(snippet)).toBe(true)
    expect(m.focused).toBe(mdA)
    expect(mdA.view.state.doc.toString()).toBe(`aa${snippet}a`)

    // Single Cmd/Ctrl+Z undoes the entire excerpt insertion.
    expect(undo(mdA.view)).toBe(true)
    expect(mdA.view.state.doc.toString()).toBe('aaa')

    // Closing mdA falls back to mdB; closing mdB clears lastMarkdownCard completely.
    await m.close(mdA)
    expect(m.lastMarkdownCard).toBe(mdB)
    await m.close(mdB)
    expect(m.lastMarkdownCard).toBeNull()
    expect(m.insertIntoLastMarkdownCard('> nope')).toBe(false)
  })

  it('restores a stashed Markdown card from the shelf when inserting an excerpt', async () => {
    const p = fakePlatform()
    registerFakePdfModule([])
    const m = makeManager(p)

    const md = (await m.open('/docs/a.md'))!
    const pdf = (await m.open('/docs/paper.pdf'))!
    await m.collapse(md)
    expect(m.isStashed(md)).toBe(true)
    expect(m.focused).toBe(pdf)
    expect(m.lastMarkdownCard).toBe(md)

    expect(m.insertIntoLastMarkdownCard(' EXCERPT')).toBe(true)
    // Wait for async swapIn (snapshot fallback) microtasks to complete.
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(m.isStashed(md)).toBe(false)
    expect(m.focused).toBe(md)
    if (isMarkdownCard(md)) {
      expect(md.view.state.doc.toString()).toBe(' EXCERPTaaa')
    }
    for (const c of [...m.cards]) c.dispose()
  })

  it('openLink blocks unauthorized paths without opening a card, and opens authorized PDF/MD with page jump', async () => {
    const errors: string[] = []
    const granted = new Set(['/docs/paper.pdf', '/docs/b.md'])
    const p = fakePlatform({
      isPathGranted: async (path) => granted.has(path),
    })
    const located: Array<{ path: string; page?: number }> = []
    registerFakePdfModule(located)
    const m = new CardManager({
      platform: p,
      notify: (level, msg) => {
        if (level === 'error') errors.push(msg)
      },
    })

    // Unauthorized path is rejected cleanly without creating a card.
    await m.openLink({ path: '/secret/private.pdf', page: 5 })
    expect(m.cards).toHaveLength(0)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('/secret/private.pdf')

    // Authorized PDF opens and jumps to requested page.
    await m.openLink({ path: '/docs/paper.pdf', page: 12 })
    expect(m.cards).toHaveLength(1)
    expect(m.focused?.path()).toBe('/docs/paper.pdf')
    expect(located).toEqual([{ path: '/docs/paper.pdf', page: 12 }])

    // Authorized Markdown opens as a Markdown card.
    await m.openLink({ path: '/docs/b.md' })
    expect(m.cards).toHaveLength(2)
    expect(m.focused?.path()).toBe('/docs/b.md')
  })

  it('deduplicates Windows cards when canonicalizePath returns verbatim backslash paths', async () => {
    const p = fakePlatform({
      os: 'windows',
      canonicalizePath: async (input) => `\\\\?\\${input.replace(/\//g, '\\')}`,
      readTextFile: async () => 'win content',
    })
    const m = makeManager(p)
    const first = await m.open('C:\\Users\\Alice\\notes\\a.md')
    expect(first).not.toBeNull()
    expect(m.cards).toHaveLength(1)

    // Opening the same file via a forward-slash link path must dedupe to the existing card.
    const second = await m.open('C:/Users/Alice/notes/a.md')
    expect(second).toBe(first)
    expect(m.cards).toHaveLength(1)
  })

  it('prepareForRestart prompts dirty cards, aborts on cancel, and flushes session on proceed', async () => {
    let flushed = 0
    const ended: string[] = []
    const p = fakePlatform({
      endRecoverySession: async (id) => {
        ended.push(id)
      },
    })
    const m = new CardManager({
      platform: p,
      notify: () => {},
      beforeFinishLeave: () => {
        flushed++
      },
    })
    const card = await m.open('/docs/a.md')
    expect(card).not.toBeNull()
    if (card && isMarkdownCard(card)) {
      card.view.dispatch({ changes: { from: 0, insert: 'edited ' } })
    }
    expect(card?.dirty()).toBe(true)

    // Cancel aborts restart without ending recovery sessions or flushing.
    p.unsavedChoices.push('cancel')
    expect(await m.prepareForRestart()).toBe(false)
    expect(ended).toEqual([])
    expect(flushed).toBe(0)
    expect(p.files.get('/docs/a.md')).toBe('aaa')

    // Save writes the dirty card, ends recovery session, flushes session, and proceeds.
    p.unsavedChoices.push('save')
    expect(await m.prepareForRestart()).toBe(true)
    expect(p.files.get('/docs/a.md')).toBe('edited aaa')
    expect(ended).toHaveLength(1)
    expect(flushed).toBe(1)
  })

  it('hides floating shelf overlays via html.wb-snapshotting during captureSnapshot and cleans up on success or error (Issue #79)', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])
    const seenSnapshotting: boolean[] = []
    let shouldFail = false
    const p = fakePlatform({
      snapshotRect: async () => {
        seenSnapshotting.push(document.documentElement.classList.contains('wb-snapshotting'))
        if (shouldFail) throw new Error('snapshot error')
        return pngBytes
      },
    })
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!

    // Mount stage + card frames with non-zero rects so captureSnapshot hits snapshotRect.
    const stage = document.createElement('div')
    stage.className = 'wb-stage-inner'
    stage.getBoundingClientRect = () => new DOMRect(200, 40, 800, 600)
    document.body.appendChild(stage)
    const frames = new Map<CardInstance, HTMLDivElement>()
    for (const [card, left] of [
      [a, 200],
      [b, 600],
    ] as const) {
      const frame = document.createElement('div')
      frame.dataset.cardId = m.cardId(card)
      frame.getBoundingClientRect = () => new DOMRect(left, 40, 400, 600)
      frame.appendChild(m.hostFor(card)!)
      stage.appendChild(frame)
      frames.set(card, frame)
    }

    const origCreate = URL.createObjectURL
    const origRevoke = URL.revokeObjectURL
    let urlSeq = 0
    URL.createObjectURL = () => `blob:test-${++urlSeq}`
    URL.revokeObjectURL = () => {}
    try {
      // Collapse card a -> captures with wb-snapshotting active, then cleans up.
      await m.collapse(a)
      expect(seenSnapshotting).toEqual([true])
      expect(document.documentElement.classList.contains('wb-snapshotting')).toBe(false)
      expect(m.snapshots.get(m.cardId(a))?.url).toBe('blob:test-1')

      // swapIn with skipOutgoingSnapshot: true must NOT recapture outgoing card b.
      await m.swapIn(m.cardId(a), { skipOutgoingSnapshot: true })
      expect(seenSnapshotting).toEqual([true])
      // Simulate <Stage> re-adopting swapped-in card a's host into its stage frame.
      frames.get(a)!.appendChild(m.hostFor(a)!)

      // Default swapIn (without skipOutgoingSnapshot) captures outgoing card a cleanly.
      await m.swapIn(m.cardId(b))
      expect(seenSnapshotting).toEqual([true, true])
      expect(document.documentElement.classList.contains('wb-snapshotting')).toBe(false)

      // Snapshot failure still removes wb-snapshotting in finally.
      frames.get(b)!.appendChild(m.hostFor(b)!)
      shouldFail = true
      await m.captureSnapshot(b)
      expect(seenSnapshotting).toEqual([true, true, true])
      expect(document.documentElement.classList.contains('wb-snapshotting')).toBe(false)
    } finally {
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
    }
  })

  it('keeps html.wb-snapshotting active across overlapping captureSnapshot calls until the last finishes (Issue #79)', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])
    const resolvers: (() => void)[] = []
    const p = fakePlatform({
      snapshotRect: () =>
        new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
          resolvers.push(() => resolve(pngBytes))
        }),
    })
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    const stage = document.createElement('div')
    stage.className = 'wb-stage-inner'
    stage.getBoundingClientRect = () => new DOMRect(200, 40, 800, 600)
    document.body.appendChild(stage)
    for (const card of [a, b]) {
      const frame = document.createElement('div')
      frame.dataset.cardId = m.cardId(card)
      frame.getBoundingClientRect = () => new DOMRect(200, 40, 400, 600)
      frame.appendChild(m.hostFor(card)!)
      stage.appendChild(frame)
    }

    const origCreate = URL.createObjectURL
    const origRevoke = URL.revokeObjectURL
    URL.createObjectURL = () => 'blob:overlap'
    URL.revokeObjectURL = () => {}
    try {
      const p1 = m.captureSnapshot(a)
      const p2 = m.captureSnapshot(b)
      // Wait for both calls to pass the two rAF frames into snapshotRect.
      await vi.waitFor(
        () => {
          expect(resolvers).toHaveLength(2)
        },
        { timeout: 2000, interval: 10 },
      )
      expect(document.documentElement.classList.contains('wb-snapshotting')).toBe(true)

      resolvers[0]()
      await p1
      // Still active while p2 is in flight!
      expect(document.documentElement.classList.contains('wb-snapshotting')).toBe(true)

      resolvers[1]()
      await p2
      expect(document.documentElement.classList.contains('wb-snapshotting')).toBe(false)
    } finally {
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
    }
  })

  it('createAndOpenLink confirms via dialog before creating a missing WikiLink note and rejects ungranted paths (Issue #177)', async () => {
    const writes: [string, string][] = []
    const notices: [string, string][] = []
    let granted = true
    const m = new CardManager({
      platform: fakePlatform({
        isPathGranted: async () => granted,
        writeTextFile: async (p: string, txt: string) => {
          writes.push([p, txt])
        },
        readTextFile: async (p: string) => writes.find(([wp]) => wp === p)?.[1] ?? '',
      }),
      notify: (level, msg) => notices.push([level, msg]),
    })

    // 1. Cancel performs zero disk writes.
    const cancelled = await m.createAndOpenLink(
      { path: '/ws/New Note.md', displayName: 'New Note.md', initialTitle: 'New Note' },
      { confirmDialog: async () => false },
    )
    expect(cancelled).toBe(false)
    expect(writes).toEqual([])
    expect(m.cards).toHaveLength(0)

    // 2. Confirm writes `# <Title>\n\n` and opens the created card.
    const confirmed = await m.createAndOpenLink(
      { path: '/ws/New Note.md', displayName: 'New Note.md', initialTitle: 'New Note' },
      { confirmDialog: async () => true },
    )
    expect(confirmed).toBe(true)
    expect(writes).toEqual([['/ws/New Note.md', '# New Note\n\n']])
    expect(m.cards).toHaveLength(1)
    expect(m.cards[0].path()).toBe('/ws/New Note.md')

    // 3. Ungranted path warns and skips dialog & disk writes.
    granted = false
    const confirmSpy = vi.fn(async () => true)
    const denied = await m.createAndOpenLink(
      { path: '/outside/Secret.md', displayName: 'Secret.md', initialTitle: 'Secret' },
      { confirmDialog: confirmSpy },
    )
    expect(denied).toBe(false)
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(notices.some(([lvl]) => lvl === 'warning')).toBe(true)
  })

  it('swapStageCards swaps stage slots while preserving live instances, hosts, ratios, and session order (Issue #198)', async () => {
    const m = new CardManager({
      platform: fakePlatform({
        readTextFile: async (p: string) => `# ${p}`,
      }),
      notify: () => {},
    })

    const c1 = (await m.open('/ws/a.md'))!
    const c2 = (await m.open('/ws/b.md'))!
    const c3 = (await m.open('/ws/c.md'))!
    const id1 = m.cardId(c1)
    const id2 = m.cardId(c2)
    const id3 = m.cardId(c3)

    // Collapse c3 to the shelf so we can verify shelf cards are rejected.
    await m.collapse(c3)
    expect(leaves(m.stageTree)).toEqual([id1, id2])

    const host1 = m.hostFor(c1)
    const host2 = m.hostFor(c2)
    const dispose1 = vi.spyOn(c1, 'dispose')
    const unmount1 = vi.spyOn(c1, 'unmount')
    const dispose2 = vi.spyOn(c2, 'dispose')
    const unmount2 = vi.spyOn(c2, 'unmount')

    // Adjust split ratio and confirm it survives the swap.
    const rootSplitId = (m.stageTree as { id: string }).id
    m.setSplitRatio(rootSplitId, 0.35)

    let changeCount = 0
    const off = m.onChange(() => {
      changeCount++
    })

    // Reject same id, unknown id, and stashed shelf card.
    expect(m.swapStageCards(id1, id1)).toBe(false)
    expect(m.swapStageCards(id1, 'missing')).toBe(false)
    expect(m.swapStageCards(id1, id3)).toBe(false)
    expect(changeCount).toBe(0)

    // Valid Stage <-> Stage swap.
    expect(m.swapStageCards(id1, id2)).toBe(true)
    expect(changeCount).toBe(1)
    expect(leaves(m.stageTree)).toEqual([id2, id1])
    expect((m.stageTree as { id: string; ratio: number }).id).toBe(rootSplitId)
    expect((m.stageTree as { id: string; ratio: number }).ratio).toBe(0.35)
    expect(m.focused).toBe(c1)

    // Live instances and DOM hosts remain identical with zero unmount/dispose.
    expect(m.byId(id1)).toBe(c1)
    expect(m.byId(id2)).toBe(c2)
    expect(m.hostFor(c1)).toBe(host1)
    expect(m.hostFor(c2)).toBe(host2)
    expect(dispose1).not.toHaveBeenCalled()
    expect(unmount1).not.toHaveBeenCalled()
    expect(dispose2).not.toHaveBeenCalled()
    expect(unmount2).not.toHaveBeenCalled()

    // Session capture reflects the swapped stage tree order.
    const session = captureSession(m, { x: 0, y: 0, w: 1200, h: 800 })
    const stageLeafPaths = (node: unknown): string[] => {
      if (!node || typeof node !== 'object') return []
      const n = node as { type: string; cardId?: string; a?: unknown; b?: unknown }
      if (n.type === 'leaf') {
        const ref = n.cardId ? session.cards[n.cardId] : undefined
        return ref?.path ? [ref.path] : []
      }
      return [...stageLeafPaths(n.a), ...stageLeafPaths(n.b)]
    }
    expect(stageLeafPaths(session.stage)).toEqual(['/ws/b.md', '/ws/a.md'])

    off()
    c1.dispose()
    c2.dispose()
    c3.dispose()
  })

  it('dockStageCard moves cards to new edge splits and root edges while keeping hosts live, focus on dragged card, and no-oping equivalent layouts (Issue #290)', async () => {
    const m = new CardManager({
      platform: fakePlatform({
        readTextFile: async (p: string) => `# ${p}`,
      }),
      notify: () => {},
    })

    const c1 = (await m.open('/ws/a.md'))!
    const c2 = (await m.open('/ws/b.md'))!
    const c3 = (await m.open('/ws/c.md'))!
    const id1 = m.cardId(c1)
    const id2 = m.cardId(c2)
    const id3 = m.cardId(c3)
    const host1 = m.hostFor(c1)
    const host2 = m.hostFor(c2)
    const host3 = m.hostFor(c3)
    const dispose1 = vi.spyOn(c1, 'dispose')
    const unmount1 = vi.spyOn(c1, 'unmount')

    let changeCount = 0
    const off = m.onChange(() => {
      changeCount++
    })

    // 1. Dock c3 to full-width bottom root edge across existing split
    expect(m.dockStageCard(id3, { kind: 'rootEdge', side: 'bottom' })).toBe(true)
    expect(changeCount).toBe(1)
    expect(m.focused).toBe(c3)
    expect(m.stageTree).toMatchObject({
      type: 'split',
      dir: 'column',
      b: { type: 'leaf', cardId: id3 },
    })

    // Equivalent root edge dock is a no-op
    expect(m.dockStageCard(id3, { kind: 'rootEdge', side: 'bottom' })).toBe(false)
    expect(changeCount).toBe(1)

    // 2. Dock c1 to top of c2 -> collapses old top row, splits c2 vertically [c1, c2]
    expect(m.dockStageCard(id1, { kind: 'split', targetCardId: id2, side: 'top' })).toBe(true)
    expect(changeCount).toBe(2)
    expect(m.focused).toBe(c1)
    expect(leaves(m.stageTree)).toEqual([id1, id2, id3])
    expect(m.stageTree).toMatchObject({
      type: 'split',
      dir: 'column',
      a: {
        type: 'split',
        dir: 'column',
        a: { type: 'leaf', cardId: id1 },
        b: { type: 'leaf', cardId: id2 },
      },
      b: { type: 'leaf', cardId: id3 },
    })

    // 3. Equivalent split dock is a no-op; self/missing targets are rejected
    expect(m.dockStageCard(id1, { kind: 'split', targetCardId: id2, side: 'top' })).toBe(false)
    expect(m.dockStageCard(id1, { kind: 'split', targetCardId: id1, side: 'bottom' })).toBe(false)
    expect(m.dockStageCard(id1, { kind: 'split', targetCardId: 'missing', side: 'left' })).toBe(
      false,
    )
    expect(changeCount).toBe(2)

    // 4. Live hosts and instances survive completely intact
    expect(m.hostFor(c1)).toBe(host1)
    expect(m.hostFor(c2)).toBe(host2)
    expect(m.hostFor(c3)).toBe(host3)
    expect(dispose1).not.toHaveBeenCalled()
    expect(unmount1).not.toHaveBeenCalled()

    off()
    c1.dispose()
    c2.dispose()
    c3.dispose()
  })

  it('guards external conflict saves across ⌘S, close-card, app-quit, reload, keep-mine, Save As, and two-card isolation (Issue #222)', async () => {
    const disk = new Map<string, string>([
      ['/ws/DraftA.md', 'A initial'],
      ['/ws/DraftB.md', 'B initial'],
    ])
    const diskChangeState = new Map<string, 'unchanged' | 'changed' | 'deleted'>([
      ['/ws/DraftA.md', 'unchanged'],
      ['/ws/DraftB.md', 'unchanged'],
    ])
    const writeLog: Array<{ path: string; text: string }> = []
    let fsListener: ((paths: string[], kinds: string[]) => void) | null = null
    let nextUnsavedChoice: 'save' | 'discard' | 'cancel' = 'save'
    let nextSaveAsPath: string | null = '/ws/DraftA-copy.md'
    const finishLeave = vi.fn(async () => {})

    const platform = fakePlatform({
      readTextFile: async (p: string) => disk.get(p) ?? '',
      writeTextFile: async (p: string, text: string) => {
        writeLog.push({ path: p, text })
        disk.set(p, text)
        diskChangeState.set(p, 'unchanged')
      },
      checkDiskChange: async (p: string) => diskChangeState.get(p) ?? 'unchanged',
      canonicalizePath: async (p: string) => p,
      saveMarkdownDialog: async () => nextSaveAsPath,
      confirmUnsaved: async () => nextUnsavedChoice,
      finishLeave,
      onFsChanged: (cb: (paths: string[], kinds: string[]) => void) => {
        fsListener = cb
        return () => {
          fsListener = null
        }
      },
      watchFile: async () => {},
      unwatchFile: async () => {},
      watchWorkspace: async () => {},
      listDir: async () => [],
    })

    const m = new CardManager({ platform, notify: () => {} })
    const ctrl = new WorkspaceController({
      platform,
      manager: m,
      notify: () => {},
      fileExtensions: () => ['md'],
    })
    m.controller = {
      noticeReload: (cardId) => ctrl.noticeReload(cardId),
      noticeKeepMine: (cardId) => ctrl.noticeKeepMine(cardId),
    }

    const waitMicrotasks = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve()
    }

    try {
      const cardA = (await m.open('/ws/DraftA.md')) as MarkdownCard
      const cardB = (await m.open('/ws/DraftB.md')) as MarkdownCard
      const idA = m.cardId(cardA)
      const idB = m.cardId(cardB)

      // Make both drafts dirty locally.
      cardA.view.dispatch({ changes: { from: cardA.view.state.doc.length, insert: ' (local A)' } })
      cardB.view.dispatch({ changes: { from: cardB.view.state.doc.length, insert: ' (local B)' } })

      // Simulate sequential external disk modifications on DraftA then DraftB.
      disk.set('/ws/DraftA.md', 'A initial\nExternal proofread A.')
      diskChangeState.set('/ws/DraftA.md', 'changed')
      fsListener!(['/ws/DraftA.md'], ['modify'])
      await waitMicrotasks()

      disk.set('/ws/DraftB.md', 'B initial\nExternal proofread B.')
      diskChangeState.set('/ws/DraftB.md', 'changed')
      fsListener!(['/ws/DraftB.md'], ['modify'])
      await waitMicrotasks()

      // Both cards must retain independent active conflict notices & states.
      expect(getCardNotice(idA)).toBe('changed')
      expect(getCardNotice(idB)).toBe('changed')
      expect(cardA.externalConflictState()).toBe('changed')
      expect(cardB.externalConflictState()).toBe('changed')

      // 1. Unhandled conflict + ⌘S (save) + Cancel -> 0 writes, dirty & notice preserved.
      const saveCancel = cardA.save()
      await waitMicrotasks()
      expect(getUi().confirmDialog?.tone).toBe('danger')
      resolveConfirmDialog(false)
      expect(await saveCancel).toBe(false)
      expect(writeLog).toHaveLength(0)
      expect(cardA.dirtyExact()).toBe(true)
      expect(getCardNotice(idA)).toBe('changed')
      expect(disk.get('/ws/DraftA.md')).toBe('A initial\nExternal proofread A.')

      // 2. Unhandled conflict + Close card choosing "Save" + Cancel -> 0 writes, close aborted.
      nextUnsavedChoice = 'save'
      const closeCancel = m.close(cardA)
      await waitMicrotasks()
      expect(getUi().confirmDialog?.tone).toBe('danger')
      resolveConfirmDialog(false)
      expect(await closeCancel).toBe(false)
      expect(m.cards).toContain(cardA)
      expect(writeLog).toHaveLength(0)
      expect(cardA.dirtyExact()).toBe(true)

      // 3. Unhandled conflict + App quit choosing "Save" + Cancel -> quit aborted, 0 writes.
      const quitCancel = m.confirmLeave('quit')
      await waitMicrotasks()
      expect(getUi().confirmDialog?.tone).toBe('danger')
      resolveConfirmDialog(false)
      await quitCancel
      expect(finishLeave).not.toHaveBeenCalled()
      expect(writeLog).toHaveLength(0)
      expect(m.cards).toContain(cardA)

      // 4. Save As DraftA to a new file writes only the new copy, leaves original intact,
      // clears DraftA's banner, and keeps DraftB's conflict protection intact!
      nextSaveAsPath = '/ws/DraftA-copy.md'
      expect(await cardA.saveAs()).toBe(true)
      expect(writeLog).toEqual([{ path: '/ws/DraftA-copy.md', text: 'A initial (local A)' }])
      expect(disk.get('/ws/DraftA.md')).toBe('A initial\nExternal proofread A.')
      expect(getCardNotice(idA)).toBeNull()
      expect(cardA.externalConflictState()).toBe('none')
      expect(getCardNotice(idB)).toBe('changed')
      expect(cardB.externalConflictState()).toBe('changed')

      // 5. DraftB is STILL protected after DraftA was resolved: Cancel writes nothing.
      const saveBCancel = cardB.save()
      await waitMicrotasks()
      expect(getUi().confirmDialog?.tone).toBe('danger')
      resolveConfirmDialog(false)
      expect(await saveBCancel).toBe(false)
      expect(writeLog).toHaveLength(1)
      expect(disk.get('/ws/DraftB.md')).toBe('B initial\nExternal proofread B.')

      // 6. Explicit Keep Mine on DraftB clears its banner and allows direct save.
      ctrl.noticeKeepMine(idB)
      expect(getCardNotice(idB)).toBeNull()
      expect(cardB.externalConflictState()).toBe('keep-mine')
      expect(await cardB.save()).toBe(true)
      expect(writeLog).toHaveLength(2)
      expect(writeLog[1]).toEqual({ path: '/ws/DraftB.md', text: 'B initial (local B)' })
      expect(cardB.dirtyExact()).toBe(false)
      expect(cardB.externalConflictState()).toBe('none')
      expect(getCardNotice(idB)).toBeNull()

      // 7. Subsequent external edit on dirty DraftB re-arms conflict; Reload replaces content & clears banner.
      cardB.view.dispatch({ changes: { from: cardB.view.state.doc.length, insert: ' (local B2)' } })
      disk.set('/ws/DraftB.md', 'B external round 2')
      diskChangeState.set('/ws/DraftB.md', 'changed')
      fsListener!(['/ws/DraftB.md'], ['modify'])
      await waitMicrotasks()
      expect(getCardNotice(idB)).toBe('changed')
      expect(cardB.externalConflictState()).toBe('changed')

      const reloadFlow = ctrl.noticeReload(idB)
      await waitMicrotasks()
      expect(getUi().confirmDialog?.tone).toBe('danger')
      resolveConfirmDialog(true)
      await reloadFlow
      expect(cardB.view.state.doc.toString()).toBe('B external round 2')
      expect(cardB.dirtyExact()).toBe(false)
      expect(cardB.externalConflictState()).toBe('none')
      expect(getCardNotice(idB)).toBeNull()

      // 8. Clean doc external edit still auto-reloads with zero banner & zero dialog.
      disk.set('/ws/DraftB.md', 'B clean auto-reloaded')
      diskChangeState.set('/ws/DraftB.md', 'changed')
      fsListener!(['/ws/DraftB.md'], ['modify'])
      await waitMicrotasks()
      expect(cardB.view.state.doc.toString()).toBe('B clean auto-reloaded')
      expect(getCardNotice(idB)).toBeNull()
      expect(getUi().confirmDialog).toBeNull()

      // 9. Deleted file shows deleted notice and saving recreates it without overwrite prompt, clearing banner.
      diskChangeState.set('/ws/DraftB.md', 'deleted')
      fsListener!(['/ws/DraftB.md'], ['remove'])
      await waitMicrotasks()
      expect(getCardNotice(idB)).toBe('deleted')
      expect(cardB.externalConflictState()).toBe('deleted')
      expect(await cardB.save()).toBe(true)
      expect(getUi().confirmDialog).toBeNull()
      expect(writeLog).toHaveLength(3)
      expect(writeLog[2]).toEqual({ path: '/ws/DraftB.md', text: 'B clean auto-reloaded' })
      expect(getCardNotice(idB)).toBeNull()
      expect(cardB.externalConflictState()).toBe('none')

      // 10. Close-card "Save" + explicit confirm overwrite writes once, closes card, and clears notice.
      cardB.view.dispatch({ changes: { from: cardB.view.state.doc.length, insert: ' (final)' } })
      disk.set('/ws/DraftB.md', 'B external before close')
      diskChangeState.set('/ws/DraftB.md', 'changed')
      fsListener!(['/ws/DraftB.md'], ['modify'])
      await waitMicrotasks()
      expect(getCardNotice(idB)).toBe('changed')

      nextUnsavedChoice = 'save'
      const closeConfirm = m.close(cardB)
      await waitMicrotasks()
      expect(getUi().confirmDialog?.tone).toBe('danger')
      resolveConfirmDialog(true)
      expect(await closeConfirm).toBe(true)
      expect(m.cards).not.toContain(cardB)
      expect(writeLog).toHaveLength(4)
      expect(writeLog[3]).toEqual({ path: '/ws/DraftB.md', text: 'B clean auto-reloaded (final)' })
      expect(getCardNotice(idB)).toBeNull()
    } finally {
      setUi({ notice: null })
      ctrl.dispose()
      for (const c of [...m.cards]) c.dispose()
    }
  })

  it('P1 #1/#2/#3 integration: queued slow saves, stale keep-mine v1->v2 & deleted->recreated (both notification orders), and fail-closed disk check on close/quit (Issue #222)', async () => {
    const disk = new Map<string, string>([['/ws/Race.md', 'base']])
    const diskFp = new Map<string, string>([['/ws/Race.md', 'fp-base']])
    const diskStatus = new Map<string, 'unchanged' | 'changed' | 'deleted'>([
      ['/ws/Race.md', 'unchanged'],
    ])
    let diskCheckError: Error | null = null
    const writeLog: Array<{ path: string; text: string }> = []
    const notices: Array<[string, string]> = []
    let fsListener: ((paths: string[], kinds: string[]) => void) | null = null
    let nextUnsavedChoice: 'save' | 'discard' | 'cancel' = 'save'
    const finishLeave = vi.fn(async () => {})
    let pauseNextWrite = false
    let releaseWrite: (() => void) | null = null
    let writeStarted: (() => void) | null = null

    const platform = fakePlatform({
      readTextFile: async (p: string) => disk.get(p) ?? '',
      writeTextFile: async (p: string, text: string) => {
        if (pauseNextWrite) {
          pauseNextWrite = false
          writeStarted?.()
          await new Promise<void>((r) => {
            releaseWrite = r
          })
        }
        writeLog.push({ path: p, text })
        disk.set(p, text)
        diskFp.set(p, `fp-written-${writeLog.length}`)
        diskStatus.set(p, 'unchanged')
      },
      checkDiskChange: async (p: string) => {
        if (diskCheckError) throw diskCheckError
        return diskStatus.get(p) ?? 'unchanged'
      },
      checkDiskChangeDetail: async (p: string) => {
        if (diskCheckError) throw diskCheckError
        const status = diskStatus.get(p) ?? 'unchanged'
        return {
          status,
          fingerprint: status === 'deleted' ? null : (diskFp.get(p) ?? null),
        }
      },
      canonicalizePath: async (p: string) => p,
      confirmUnsaved: async () => nextUnsavedChoice,
      finishLeave,
      onFsChanged: (cb: (paths: string[], kinds: string[]) => void) => {
        fsListener = cb
        return () => {
          fsListener = null
        }
      },
      watchFile: async () => {},
      unwatchFile: async () => {},
      watchWorkspace: async () => {},
      listDir: async () => [],
    })

    const m = new CardManager({
      platform,
      notify: (lvl, msg) => notices.push([lvl, msg]),
    })
    const ctrl = new WorkspaceController({
      platform,
      manager: m,
      notify: (lvl, msg) => notices.push([lvl, msg]),
      fileExtensions: () => ['md'],
    })
    m.controller = {
      noticeReload: (cardId) => ctrl.noticeReload(cardId),
      noticeKeepMine: (cardId) => ctrl.noticeKeepMine(cardId),
    }

    const waitMicrotasks = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve()
    }

    try {
      const card = (await m.open('/ws/Race.md')) as MarkdownCard
      const id = m.cardId(card)

      // --- P1 #1a: Slow write + edit2 + second save -> true/true, 2 writes, disk has edit2, clean close ---
      card.view.dispatch({ changes: { from: 4, insert: ' / edit1' } })
      pauseNextWrite = true
      const started1 = new Promise<void>((r) => {
        writeStarted = r
      })
      const pSave1 = card.save()
      await started1
      card.view.dispatch({ changes: { from: card.view.state.doc.length, insert: ' / edit2' } })
      const pSave2 = card.save()
      releaseWrite!()
      expect(await pSave1).toBe(true)
      expect(await pSave2).toBe(true)
      expect(writeLog).toHaveLength(2)
      expect(disk.get('/ws/Race.md')).toBe('base / edit1 / edit2')
      expect(card.dirtyExact()).toBe(false)

      // --- P1 #1b: Slow write + edit3 WITHOUT second save -> close() still prompts & cancel preserves card ---
      card.view.dispatch({ changes: { from: card.view.state.doc.length, insert: ' / edit3' } })
      pauseNextWrite = true
      const started2 = new Promise<void>((r) => {
        writeStarted = r
      })
      const pSave3 = card.save()
      await started2
      card.view.dispatch({ changes: { from: card.view.state.doc.length, insert: ' / edit4' } })
      releaseWrite!()
      expect(await pSave3).toBe(true)
      expect(card.dirtyExact()).toBe(true)
      nextUnsavedChoice = 'cancel'
      expect(await m.close(card)).toBe(false)
      expect(m.cards).toContain(card)

      // --- P1 #2a: Keep Mine on v1, then external writes v2 BEFORE watcher notification ---
      disk.set('/ws/Race.md', 'external v1')
      diskFp.set('/ws/Race.md', 'fp-v1')
      diskStatus.set('/ws/Race.md', 'changed')
      fsListener!(['/ws/Race.md'], ['modify'])
      await waitMicrotasks()
      expect(getCardNotice(id)).toBe('changed')

      ctrl.noticeKeepMine(id)
      expect(getCardNotice(id)).toBeNull()
      expect(card.externalConflictState()).toBe('keep-mine')

      // External writes v2 before the 150ms watcher event arrives:
      disk.set('/ws/Race.md', 'external v2')
      diskFp.set('/ws/Race.md', 'fp-v2')
      diskStatus.set('/ws/Race.md', 'changed')
      const saveBlockedV2 = card.save()
      await waitMicrotasks()
      expect(getUi().confirmDialog?.tone).toBe('danger')
      resolveConfirmDialog(false)
      expect(await saveBlockedV2).toBe(false)
      expect(disk.get('/ws/Race.md')).toBe('external v2')
      expect(getCardNotice(id)).toBe('changed')

      // When watcher event for v2 arrives first, Keep Mine on v2 lets save proceed with 0 re-prompts:
      fsListener!(['/ws/Race.md'], ['modify'])
      await waitMicrotasks()
      ctrl.noticeKeepMine(id)
      expect(await card.save()).toBe(true)
      expect(disk.get('/ws/Race.md')).toContain('edit4')

      // --- P1 #2b: Deleted notice, then file recreated BEFORE watcher notification -> MUST block! ---
      card.view.dispatch({ changes: { from: card.view.state.doc.length, insert: ' / edit5' } })
      diskStatus.set('/ws/Race.md', 'deleted')
      fsListener!(['/ws/Race.md'], ['remove'])
      await waitMicrotasks()
      expect(getCardNotice(id)).toBe('deleted')

      // Another process recreates file with new content before next watcher event:
      disk.set('/ws/Race.md', 'recreated by external tool')
      diskFp.set('/ws/Race.md', 'fp-recreated')
      diskStatus.set('/ws/Race.md', 'changed')
      const saveBlockedRecreated = card.save()
      await waitMicrotasks()
      expect(getUi().confirmDialog?.tone).toBe('danger')
      resolveConfirmDialog(false)
      expect(await saveBlockedRecreated).toBe(false)
      expect(disk.get('/ws/Race.md')).toBe('recreated by external tool')
      expect(getCardNotice(id)).toBe('changed')

      // If watcher delivers the recreated notification first, save also blocks:
      fsListener!(['/ws/Race.md'], ['create'])
      await waitMicrotasks()
      expect(getCardNotice(id)).toBe('changed')

      // If file is genuinely still deleted on disk, save recreates cleanly with 0 prompts:
      diskStatus.set('/ws/Race.md', 'deleted')
      fsListener!(['/ws/Race.md'], ['remove'])
      await waitMicrotasks()
      expect(getCardNotice(id)).toBe('deleted')
      expect(await card.save()).toBe(true)
      expect(getCardNotice(id)).toBeNull()

      // --- P1 #3: Disk check throws Permission denied while writeTextFile would succeed ->
      // close("save") and quit("save") MUST abort with 0 writes, keeping card open & dirty! ---
      card.view.dispatch({ changes: { from: card.view.state.doc.length, insert: ' / edit6' } })
      const writesBeforeErr = writeLog.length
      diskCheckError = new Error('Permission denied (os error 13)')
      nextUnsavedChoice = 'save'

      expect(await m.close(card)).toBe(false)
      expect(writeLog).toHaveLength(writesBeforeErr)
      expect(m.cards).toContain(card)
      expect(card.dirtyExact()).toBe(true)

      await m.confirmLeave('quit')
      expect(finishLeave).not.toHaveBeenCalled()
      expect(writeLog).toHaveLength(writesBeforeErr)
      expect(m.cards).toContain(card)
      expect(card.dirtyExact()).toBe(true)
      expect(
        notices.some(([lvl, msg]) => lvl === 'error' && msg.includes('Permission denied')),
      ).toBe(true)
    } finally {
      diskCheckError = null
      setUi({ notice: null })
      ctrl.dispose()
      for (const c of [...m.cards]) c.dispose()
    }
  })

  it('reorderShelf updates shelf order, notifies subscribers for persistence, and ignores no-op/out-of-bounds indices (Issue #326)', async () => {
    const plat = fakePlatform()
    plat.files.set('/docs/c.md', 'ccc')
    plat.files.set('/docs/d.md', 'ddd')
    const m = new CardManager({ platform: plat, notify: () => {} })
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    const c = (await m.open('/docs/c.md'))!
    const d = (await m.open('/docs/d.md'))!
    await m.collapse(a)
    await m.collapse(b)
    await m.collapse(c)
    const idA = m.cardId(a)
    const idB = m.cardId(b)
    const idC = m.cardId(c)
    expect(m.shelf).toEqual([idC, idB, idA])

    let notifications = 0
    const unsub = m.onChange(() => {
      notifications++
    })

    // Valid reorder moves front item (idC) to end
    expect(m.reorderShelf(0, 2)).toBe(true)
    expect(m.shelf).toEqual([idB, idA, idC])
    expect(notifications).toBe(1)

    // Captured session reflects the new shelf order
    const captured = captureSession(m, { x: 0, y: 0, w: 1200, h: 800 })
    expect(captured.shelf).toEqual([idB, idA, idC])

    // Out-of-bounds target clamps cleanly
    expect(m.reorderShelf(2, -10)).toBe(true)
    expect(m.shelf).toEqual([idC, idB, idA])
    expect(notifications).toBe(2)

    // No-op & invalid indices do not notify
    expect(m.reorderShelf(1, 1)).toBe(false)
    expect(m.reorderShelf(-1, 2)).toBe(false)
    expect(m.reorderShelf(9, 0)).toBe(false)
    expect(m.reorderShelf(Number.NaN, 1)).toBe(false)
    expect(notifications).toBe(2)

    unsub()
    for (const card of [a, b, c, d]) card.dispose()
  })
})
