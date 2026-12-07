// @vitest-environment jsdom
// Card manager: open/dedupe/close decisions, dirty-open prompt flow, quit
// iteration, orphan recovery — all with injected fakes.
import { describe, it, expect, beforeEach } from 'vitest'
import { CardManager, normalizePath } from './cardManager'
import { isMarkdownCard } from './markdownGuard'
import { registerModule, resetModulesForTests, cardKindForPath, loadModuleForPath } from './modules'
import type { CardInstance } from './types'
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
  function dirty(card: CardInstance) {
    if (!isMarkdownCard(card)) throw new Error('expected markdown card')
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
