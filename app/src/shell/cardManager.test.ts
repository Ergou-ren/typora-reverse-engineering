// @vitest-environment jsdom
// Card manager: open/dedupe/close decisions, dirty-open prompt flow, quit
// iteration, orphan recovery — all with injected fakes.
import { describe, it, expect, beforeEach } from 'vitest'
import { CardManager, normalizePath } from './cardManager'
import { registerModule, resetModulesForTests, cardKindForPath, loadModuleForPath } from './modules'
import { markdownModuleDefinition } from '../modules/markdown/module'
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
    showError: () => {},
    showStatus: () => {},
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

describe('normalizePath', () => {
  it('collapses duplicate slashes and dot segments', () => {
    expect(normalizePath('/a//b/./c.md')).toBe('/a/b/c.md')
    expect(normalizePath('/a/b/../c.md')).toBe('/a/c.md')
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
  function dirty(card: {
    view: { dispatch: (t: object) => void; state: { doc: { length: number } } }
  }) {
    card.view.dispatch({
      changes: { from: card.view.state.doc.length, insert: 'x' },
    })
  }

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

  it('replace mode swaps the focused card in place', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    await m.open('/docs/a.md')
    const u = (await m.openUntitled('untitled'))!
    m.focusCard(u)
    p.files.set('/docs/c.md', 'ccc')
    const cc = (await m.open('/docs/c.md', { mode: 'replace' }))!
    expect(m.cards.includes(u)).toBe(false)
    expect(m.focused).toBe(cc)
  })

  it('replace of a dirty card prompts; cancel aborts the open', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    dirty(a)
    p.unsavedChoices.push('cancel')
    const r = await m.open('/docs/b.md', { mode: 'replace' })
    expect(r).toBeNull()
    expect(m.cards).toContain(a)
    p.unsavedChoices.push('discard')
    const b = (await m.open('/docs/b.md', { mode: 'replace' }))!
    expect(m.cards).not.toContain(a)
    expect(m.focused).toBe(b)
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

  it('anyDirty reflects any dirty card', async () => {
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    await m.open('/docs/b.md')
    expect(m.anyDirty()).toBe(false)
    dirty(a)
    expect(m.anyDirty()).toBe(true)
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
    const texts = m.cards.map((c) => c.view.state.doc.toString())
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
