// @vitest-environment jsdom
// Generic card shell tests using a test-only FakeCard (`.fake`):
// verifies split-open, focus, shelf collapse/swap, close, dirty+save prompt,
// session capture/restore (including lazy modules & legacy sessions without
// `kind`), file-tree extension discovery, and optional bottom-bar rendering.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { CardManager } from './cardManager'
import {
  registerModule,
  resetModulesForTests,
  listSupportedExtensions,
  cardKindForPath,
} from './modules'
import { WorkspaceController } from './workspaceController'
import { Stage } from './stage/Stage'
import { captureSession } from './session/save'
import { parseSession, treeRefs } from './session/model'
import { isMarkdownCard } from './markdownGuard'
import { markdownModuleDefinition } from '../modules/markdown/module'
import { setFocusedCardScope, activeScopes } from '../commands'
import type { CardEvent, CardInput, CardInstance } from './types'
import type { Platform } from '../platform/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function baseName(path: string): string {
  return path.split('/').pop() ?? path
}

class FakeCard implements CardInstance {
  readonly kind = 'fake'
  readonly filePath: string | null
  private isDirty = false
  private listeners = new Set<(e: CardEvent) => void>()
  readonly el: HTMLDivElement
  focusCount = 0
  saveCount = 0
  saveResult = true
  mounted = false
  disposed = false
  mountBottomBar?: (el: HTMLElement) => () => void

  constructor(input: CardInput, opts: { withBottomBar?: boolean } = {}) {
    this.filePath = input.path
    this.el = document.createElement('div')
    this.el.className = 'fake-card-body'
    this.el.textContent = input.path ?? 'untitled-fake'
    if (opts.withBottomBar) {
      this.mountBottomBar = (bar) => {
        const span = document.createElement('span')
        span.className = 'fake-bottom-label'
        span.textContent = 'fake-bar'
        bar.replaceChildren(span)
        return () => {
          bar.replaceChildren()
        }
      }
    }
  }

  mount(container: HTMLElement): void {
    this.mounted = true
    container.appendChild(this.el)
  }

  unmount(): void {
    this.mounted = false
    this.el.remove()
  }

  focus(): void {
    this.focusCount++
  }

  path(): string | null {
    return this.filePath
  }

  title(): string {
    return this.filePath ? baseName(this.filePath) : 'Untitled Fake'
  }

  dirty(): boolean {
    return this.isDirty
  }

  setDirty(next: boolean): void {
    if (this.isDirty === next) return
    this.isDirty = next
    for (const l of this.listeners) l({ type: 'dirty' })
  }

  async save(): Promise<boolean> {
    this.saveCount++
    if (!this.saveResult) return false
    this.setDirty(false)
    return true
  }

  dispose(): void {
    this.disposed = true
    this.listeners.clear()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

function fakePlatform(overrides: Partial<Platform> = {}): Platform & {
  files: Map<string, string>
  unsavedChoices: ('save' | 'discard' | 'cancel')[]
  finished: string[]
  listedExtensions: string[][]
} {
  const files = new Map<string, string>([
    ['/docs/a.md', '# Hello\n\nworld'],
    ['/docs/b.md', '# Second\n\ndocument'],
  ])
  const unsavedChoices: ('save' | 'discard' | 'cancel')[] = []
  const finished: string[] = []
  const listedExtensions: string[][] = []
  const base = {
    kind: 'browser' as const,
    os: 'mac' as const,
    files,
    unsavedChoices,
    finished,
    listedExtensions,
    canonicalizePath: async (p: string) => p,
    snapshotRect: async () => {
      throw new Error('no snapshots in tests')
    },
    listDir: async (_path: string, extensions: string[]) => {
      listedExtensions.push([...extensions])
      return []
    },
    listWorkspaceFiles: async () => [],
    watchWorkspace: async () => {},
    watchFile: async () => {},
    unwatchFile: async () => {},
    checkDiskChange: async () => 'unchanged' as const,
    openFolderDialog: async () => null,
    onFsChanged: () => () => {},
    readTextFile: async (p: string) => {
      const t = files.get(p)
      if (t === undefined) throw new Error(`not found: ${p}`)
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
    onAppEvent: () => () => {},
    sessionLoad: async () => null,
    sessionSave: async () => {},
    windowGeometry: async () => ({ x: 0, y: 0, w: 1200, h: 800 }),
    restoreWindowGeometry: async () => {},
  }
  return Object.assign(base, overrides) as never
}

function makeManager(platform: Platform): CardManager {
  return new CardManager({
    platform,
    notify: () => {},
  })
}

function registerFakeModule(opts: { lazy?: boolean; existingPaths?: Set<string> } = {}) {
  let loadCount = 0
  const def = {
    id: 'fake',
    cardKinds: [
      {
        kind: 'fake',
        category: 'tool' as const,
        fileExtensions: ['fake'],
        create: async (_ctx: unknown, input: CardInput) => {
          if (opts.existingPaths && input.path && !opts.existingPaths.has(input.path)) {
            throw new Error(`missing fake file: ${input.path}`)
          }
          return new FakeCard(input)
        },
      },
    ],
  }
  if (opts.lazy) {
    registerModule({
      id: 'fake',
      fileExtensions: ['fake'],
      load: async () => {
        loadCount++
        return def
      },
    })
  } else {
    registerModule({
      id: 'fake',
      fileExtensions: ['fake'],
      definition: def,
    })
  }
  return { getLoadCount: () => loadCount }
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

describe('FakeCard generic shell lifecycle', () => {
  it('keeps newly dirty cards when another card flushes, then respects discard', async () => {
    registerFakeModule()
    const p = fakePlatform({ endRecoverySession: vi.fn(async () => {}) })
    const m = makeManager(p)
    const md = (await m.open('/docs/a.md'))!
    const other = (await m.open('/docs/one.fake')) as FakeCard
    const flushing = (await m.open('/docs/two.fake'))!
    flushing.flush = async () => {
      other.setDirty(true)
    }
    await m.confirmLeave('quit')
    expect(p.finished).toEqual([])
    expect(p.endRecoverySession).not.toHaveBeenCalled()
    p.unsavedChoices.push('discard')
    await m.confirmLeave('quit')
    expect(p.finished).toEqual(['quit'])
    expect(other.saveCount).toBe(0)
    md.dispose()
  })

  it('opens a lazy .fake card as a split, focuses, collapses to shelf, swaps in, and closes', async () => {
    const { getLoadCount } = registerFakeModule({ lazy: true })
    const p = fakePlatform()
    const m = makeManager(p)

    // Not loaded before first open, yet listed in supported extensions.
    expect(cardKindForPath('/docs/one.fake')).toBeNull()
    expect(listSupportedExtensions()).toContain('fake')

    const md = (await m.open('/docs/a.md'))!
    expect(md.kind).toBe('markdown')

    // Open .fake — triggers lazy load once and splits stage.
    const fake = (await m.open('/docs/one.fake')) as FakeCard
    expect(fake).toBeInstanceOf(FakeCard)
    expect(fake.kind).toBe('fake')
    expect(fake.path()).toBe('/docs/one.fake')
    expect(isMarkdownCard(fake)).toBe(false)
    expect(getLoadCount()).toBe(1)
    expect(m.stageTree?.type).toBe('split')
    expect(m.focused).toBe(fake)
    expect(fake.focusCount).toBeGreaterThanOrEqual(1)

    // Focus switching works across Markdown and FakeCard.
    m.focusCard(md)
    expect(m.focused).toBe(md)
    const prevFocus = fake.focusCount
    m.focusCard(fake)
    expect(m.focused).toBe(fake)
    expect(fake.focusCount).toBe(prevFocus + 1)

    // Dedupe: opening the same .fake path focuses existing card without reloading.
    const again = await m.open('/docs/one.fake')
    expect(again).toBe(fake)
    expect(m.cards.length).toBe(2)
    expect(getLoadCount()).toBe(1)

    // Collapse FakeCard to shelf → neighbor md gets focus.
    await m.collapse(fake)
    expect(m.isStashed(fake)).toBe(true)
    expect(m.shelf).toEqual([m.cardId(fake)])
    expect(m.focused).toBe(md)
    expect(m.stageTree).toEqual({ type: 'leaf', cardId: m.cardId(md) })

    // Swap FakeCard back onto stage → md moves to shelf in its slot.
    await m.swapIn(m.cardId(fake))
    expect(m.focused).toBe(fake)
    expect(m.isStashed(fake)).toBe(false)
    expect(m.shelf).toEqual([m.cardId(md)])

    // Close clean FakeCard → disposed and removed.
    const closed = await m.close(fake)
    expect(closed).toBe(true)
    expect(fake.disposed).toBe(true)
    expect(fake.mounted).toBe(false)
    expect(m.cards).toEqual([md])
  })

  it('prompts on closing a dirty FakeCard: cancel keeps it, save calls save(), discard closes', async () => {
    registerFakeModule()
    const p = fakePlatform()
    const m = makeManager(p)
    const fake = (await m.open('/docs/dirty.fake')) as FakeCard

    expect(m.anyDirty()).toBe(false)
    fake.setDirty(true)
    expect(m.anyDirty()).toBe(true)

    // Cancel keeps the card open.
    p.unsavedChoices.push('cancel')
    expect(await m.close(fake)).toBe(false)
    expect(m.cards).toContain(fake)
    expect(fake.saveCount).toBe(0)

    // Save failure keeps the card open.
    fake.saveResult = false
    p.unsavedChoices.push('save')
    expect(await m.close(fake)).toBe(false)
    expect(fake.saveCount).toBe(1)
    expect(m.cards).toContain(fake)

    // Save success clears dirty and closes the card.
    fake.saveResult = true
    p.unsavedChoices.push('save')
    expect(await m.close(fake)).toBe(true)
    expect(fake.saveCount).toBe(2)
    expect(fake.disposed).toBe(true)
    expect(m.cards).toEqual([])
    expect(m.anyDirty()).toBe(false)

    // Discard skips save() and closes.
    const fake2 = (await m.open('/docs/discard.fake')) as FakeCard
    fake2.setDirty(true)
    p.unsavedChoices.push('discard')
    expect(await m.close(fake2)).toBe(true)
    expect(fake2.saveCount).toBe(0)
    expect(fake2.disposed).toBe(true)
  })

  it('captures mixed Markdown + FakeCard layout to session and restores it via lazy module', async () => {
    const existingFakePaths = new Set(['/docs/one.fake', '/docs/stashed.fake'])
    registerFakeModule({ existingPaths: existingFakePaths })
    const p = fakePlatform()
    const m1 = makeManager(p)

    const md = (await m1.open('/docs/a.md'))!
    const fakeStage = (await m1.open('/docs/one.fake'))!
    const fakeShelf = (await m1.open('/docs/stashed.fake'))!
    await m1.collapse(fakeShelf)
    m1.focusCard(fakeStage)

    const captured = captureSession(m1, { x: 10, y: 20, w: 1200, h: 800 })
    const serialized = JSON.stringify(captured)
    const parsed = parseSession(serialized)
    expect(parsed).not.toBeNull()
    expect(parsed!.cards[m1.cardId(md)].kind).toBe('markdown')
    expect(parsed!.cards[m1.cardId(fakeStage)]).toEqual({ kind: 'fake', path: '/docs/one.fake' })
    expect(parsed!.cards[m1.cardId(fakeShelf)]).toEqual({
      kind: 'fake',
      path: '/docs/stashed.fake',
    })

    // Restore into a fresh manager where the fake module is registered lazily.
    resetModulesForTests()
    registerModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })
    const { getLoadCount } = registerFakeModule({ lazy: true, existingPaths: existingFakePaths })

    const m2 = makeManager(p)
    const missing = await m2.restoreSession(parsed!)
    expect(missing).toBe(0)
    expect(getLoadCount()).toBe(1)

    // Focused card (/docs/one.fake) is available immediately on first paint.
    expect(m2.focused?.kind).toBe('fake')
    expect(m2.focused?.path()).toBe('/docs/one.fake')

    // Remaining stage & shelf cards stream in asynchronously.
    await vi.waitFor(() => {
      expect(m2.cards.length).toBe(3)
      expect(m2.shelf.length).toBe(1)
    })
    expect(m2.stageTree?.type).toBe('split')
    expect(treeRefs(m2.stageTree)).toHaveLength(2)
    const shelfCard = m2.byId(m2.shelf[0])
    expect(shelfCard?.kind).toBe('fake')
    expect(shelfCard?.path()).toBe('/docs/stashed.fake')
    expect(m2.cards.some((c) => c.kind === 'markdown' && c.path() === '/docs/a.md')).toBe(true)
  })

  it('restores a legacy session file (no kind field) as Markdown cards', async () => {
    const legacyJson = JSON.stringify({
      version: 1,
      workspaceRoot: '/docs',
      sidebar: { open: true, panel: 'home', homeTab: 'files' },
      stage: {
        type: 'split',
        id: 's1',
        dir: 'row',
        ratio: 0.5,
        a: { type: 'leaf', cardId: 'old-1' },
        b: { type: 'leaf', cardId: 'old-2' },
      },
      shelf: [],
      focused: 'old-2',
      cards: {
        'old-1': { path: '/docs/a.md', mode: 'hybrid', scrollTopLine: 1, selectionHead: 2 },
        'old-2': { path: '/docs/b.md', mode: 'source', scrollTopLine: 1, selectionHead: 4 },
      },
    })
    const parsed = parseSession(legacyJson)
    expect(parsed).not.toBeNull()
    expect(parsed!.cards['old-1'].kind).toBe('markdown')
    expect(parsed!.cards['old-2'].kind).toBe('markdown')

    const p = fakePlatform()
    const m = makeManager(p)
    const missing = await m.restoreSession(parsed!)
    expect(missing).toBe(0)

    await vi.waitFor(() => {
      expect(m.cards.length).toBe(2)
    })
    expect(m.stageTree?.type).toBe('split')
    expect(m.focused?.kind).toBe('markdown')
    expect(m.focused?.path()).toBe('/docs/b.md')
    if (!isMarkdownCard(m.focused)) throw new Error('expected markdown card')
    expect(m.focused.mode).toBe('source')
    expect(m.focused.view.state.selection.main.head).toBe(4)
  })

  it('WorkspaceController lists files using all registered module extensions', async () => {
    registerFakeModule({ lazy: true })
    const p = fakePlatform()
    const m = makeManager(p)
    const ctrl = new WorkspaceController({
      platform: p,
      manager: m,
      notify: () => {},
      fileExtensions: listSupportedExtensions,
    })

    await ctrl.setRoot('/docs')
    expect(p.listedExtensions.length).toBeGreaterThanOrEqual(1)
    expect(p.listedExtensions[0]).toEqual(expect.arrayContaining(['md', 'markdown', 'fake']))
    ctrl.dispose()
  })

  it('Stage renders no bottom bar for FakeCard without mountBottomBar, and mounts Markdown bottom bar', async () => {
    registerFakeModule()
    const p = fakePlatform()
    const m = makeManager(p)

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    const fake = (await m.open('/docs/plain.fake')) as FakeCard
    await act(async () => {
      root.render(createElement(Stage, { manager: m }))
    })
    expect(container.querySelector('.fake-card-body')).not.toBeNull()
    expect(container.querySelector('.wb-card-bottombar')).toBeNull()

    // Swap/replace with MarkdownCard → bottom bar mounts via MarkdownCard.mountBottomBar.
    const md = (await m.open('/docs/a.md', { mode: 'replace' }))!
    await act(async () => {
      await Promise.resolve()
    })
    const bottomBar = container.querySelector('.wb-card-bottombar')
    expect(bottomBar).not.toBeNull()
    expect(bottomBar!.querySelectorAll('.wb-modebtn').length).toBe(3)
    expect(bottomBar!.querySelector('.wb-card-words')).not.toBeNull()
    expect(bottomBar!.querySelector('.wb-card-savestate')).not.toBeNull()

    // Clicking source button inside bottom bar toggles MarkdownCard mode.
    if (!isMarkdownCard(md)) throw new Error('expected markdown card')
    expect(md.mode).toBe('hybrid')
    const sourceBtn = bottomBar!.querySelectorAll<HTMLButtonElement>('.wb-modebtn')[1]
    await act(async () => {
      sourceBtn.click()
    })
    expect(md.mode).toBe('source')
    expect(sourceBtn.classList.contains('active')).toBe(true)

    // Swapping back to FakeCard removes the bottom bar cleanly.
    await act(async () => {
      await m.swapIn(m.cardId(fake))
    })
    expect(container.querySelector('.wb-card-bottombar')).toBeNull()
    expect(container.querySelector('.fake-card-body')).not.toBeNull()

    // A non-Markdown card that implements mountBottomBar renders its own bar.
    let barCleanedUp = false
    registerModule({
      id: 'fake-bar',
      fileExtensions: ['fbar'],
      definition: {
        id: 'fake-bar',
        cardKinds: [
          {
            kind: 'fake-bar',
            category: 'tool',
            fileExtensions: ['fbar'],
            create: async (_ctx, input) => {
              const card = new FakeCard(input, { withBottomBar: true })
              const orig = card.mountBottomBar!
              card.mountBottomBar = (el) => {
                const cleanup = orig(el)
                return () => {
                  barCleanedUp = true
                  cleanup()
                }
              }
              return card
            },
          },
        ],
      },
    })
    await act(async () => {
      await m.open('/docs/withbar.fbar', { mode: 'replace' })
    })
    expect(container.querySelector('.wb-card-bottombar .fake-bottom-label')?.textContent).toBe(
      'fake-bar',
    )

    await act(async () => {
      root.unmount()
    })
    expect(barCleanedUp).toBe(true)
  })

  it('activeScopes tracks the focused card kind scope', () => {
    setFocusedCardScope('card:fake')
    expect(activeScopes()).toEqual(['card:fake', 'module:fake', 'global'])
    setFocusedCardScope('card:markdown')
    expect(activeScopes()).toEqual(['card:markdown', 'module:markdown', 'global'])
    setFocusedCardScope(null)
    expect(activeScopes()).toEqual(['global'])
  })

  it('dirtyExact is never called on words/dirty events or Stage repaints, only on save prompts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const p = fakePlatform()
    const m = makeManager(p)
    const a = (await m.open('/docs/a.md'))!
    const b = (await m.open('/docs/b.md'))!
    if (!isMarkdownCard(a) || !isMarkdownCard(b)) throw new Error('expected markdown cards')

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const unsubs: (() => void)[] = []
    try {
      await act(async () => {
        root.render(createElement(Stage, { manager: m }))
      })

      // Mirror App.tsx's pushCardState fan-out on both channels.
      let fanoutCount = 0
      unsubs.push(
        m.onChange(() => {
          fanoutCount++
          m.anyDirty()
          m.focused?.dirty()
        }),
        m.onCardEvent(() => {
          fanoutCount++
          m.anyDirty()
          m.focused?.dirty()
        }),
      )

      const observed: string[] = []
      unsubs.push(
        a.onChange((e) => observed.push(`a:${e.type}`)),
        b.onChange((e) => observed.push(`b:${e.type}`)),
      )

      const spyA = vi.spyOn(a, 'dirtyExact')
      const spyB = vi.spyOn(b, 'dirtyExact')

      // Edit both cards and flush idle debounce to emit `words` events,
      // plus focus changes and a second word-count change.
      await act(async () => {
        a.view.dispatch({ changes: { from: a.view.state.doc.length, insert: ' alpha' } })
        b.view.dispatch({ changes: { from: b.view.state.doc.length, insert: ' beta' } })
        vi.advanceTimersByTime(350)
      })
      expect(observed).toContain('a:dirty')
      expect(observed).toContain('b:dirty')
      expect(observed).toContain('a:words')
      expect(observed).toContain('b:words')

      const prevWordsCount = observed.filter((x) => x === 'a:words').length
      await act(async () => {
        m.focusCard(a)
        a.view.dispatch({ changes: { from: a.view.state.doc.length, insert: ' gamma' } })
        vi.advanceTimersByTime(350)
      })
      expect(observed.filter((x) => x === 'a:words').length).toBeGreaterThan(prevWordsCount)
      expect(fanoutCount).toBeGreaterThan(0)
      expect(m.anyDirty()).toBe(true)

      // Neither card's exact whole-document comparison ran during UI/event fan-out.
      expect(spyA).not.toHaveBeenCalled()
      expect(spyB).not.toHaveBeenCalled()

      // Closing `a` triggers promptIfDirty → only `a.dirtyExact()` is consulted.
      p.unsavedChoices.push('cancel')
      await act(async () => {
        expect(await m.close(a)).toBe(false)
      })
      expect(spyA).toHaveBeenCalledTimes(1)
      expect(spyB).not.toHaveBeenCalled()

      // Leaving checks each open card via promptIfDirty.
      p.unsavedChoices.push('discard', 'discard')
      await act(async () => {
        await m.confirmLeave('quit')
      })
      expect(spyA).toHaveBeenCalledTimes(2)
      expect(spyB).toHaveBeenCalledTimes(1)
    } finally {
      for (const u of unsubs) u()
      await act(async () => {
        root.unmount()
      })
      vi.useRealTimers()
    }
  })
})
