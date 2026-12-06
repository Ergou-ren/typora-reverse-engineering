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

describe('open', () => {
  it('clean card: opening another file replaces without prompting', async () => {
    const platform = fakePlatform()
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.openUntitled('untitled')
    await m.open('/docs/a.md')
    expect(m.focused).toBe(card) // same card instance — replaced
    expect(card!.filePath).toBe('/docs/a.md')
    expect(card!.view.state.doc.toString()).toBe('aaa')
    expect(platform.unsavedChoices.length).toBe(0)
    card!.dispose()
  })
  it('opening the same file again just focuses — no reload', async () => {
    const platform = fakePlatform()
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.open('/docs/a.md')
    card!.view.dispatch({ changes: { from: 0, insert: 'edited ' } })
    const again = await m.open('/docs//a.md') // normalize-dedupe
    expect(again).toBe(card)
    expect(card!.view.state.doc.toString()).toBe('edited aaa') // not reloaded
    card!.dispose()
  })
  it('dirty + cancel aborts the open', async () => {
    const platform = fakePlatform({ confirmUnsaved: async () => 'cancel' })
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.open('/docs/a.md')
    card!.view.dispatch({ changes: { from: 0, insert: 'x' } })
    const result = await m.open('/docs/b.md')
    expect(result).toBeNull()
    expect(card!.view.state.doc.toString()).toBe('xaaa')
    card!.dispose()
  })
  it('dirty + discard replaces the document', async () => {
    const platform = fakePlatform({ confirmUnsaved: async () => 'discard' })
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.open('/docs/a.md')
    card!.view.dispatch({ changes: { from: 0, insert: 'x' } })
    const result = await m.open('/docs/b.md')
    expect(result).toBe(card)
    expect(card!.view.state.doc.toString()).toBe('bbb')
    card!.dispose()
  })
  it('dirty + save saves first, then replaces', async () => {
    const platform = fakePlatform({
      confirmUnsaved: async () => 'save',
    })
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.open('/docs/a.md')
    card!.view.dispatch({ changes: { from: 0, insert: 'x' } })
    await m.open('/docs/b.md')
    expect(platform.files.get('/docs/a.md')).toBe('xaaa') // save wrote the edits
    expect(card!.view.state.doc.toString()).toBe('bbb')
    card!.dispose()
  })
  it('dirty + save failing aborts the open', async () => {
    const platform = fakePlatform({
      confirmUnsaved: async () => 'save',
    })
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.open('/docs/a.md')
    card!.view.dispatch({ changes: { from: 0, insert: 'x' } })
    // Save now fails — the open must abort and the document stay.
    platform.writeTextFile = async () => {
      throw new Error('disk full')
    }
    const result = await m.open('/docs/b.md')
    expect(result).toBeNull()
    expect(card!.view.state.doc.toString()).toBe('xaaa')
    card!.dispose()
  })
})

describe('confirmLeave', () => {
  it('clean cards: no prompt, finishes immediately', async () => {
    const platform = fakePlatform()
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.openUntitled('')
    await m.confirmLeave('quit')
    expect(platform.finished).toEqual(['quit'])
    card!.dispose()
  })
  it('dirty + cancel aborts: finishLeave never called', async () => {
    const platform = fakePlatform({ confirmUnsaved: async () => 'cancel' })
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.openUntitled('')
    card!.view.dispatch({ changes: { from: 0, insert: 'x' } })
    await m.confirmLeave('close')
    expect(platform.finished).toEqual([])
    card!.dispose()
  })
  it('dirty + discard finishes the leave', async () => {
    const platform = fakePlatform({ confirmUnsaved: async () => 'discard' })
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.openUntitled('')
    card!.view.dispatch({ changes: { from: 0, insert: 'x' } })
    await m.confirmLeave('close')
    expect(platform.finished).toEqual(['close'])
    card!.dispose()
  })
})

describe('orphan recovery', () => {
  it('recover loads the snapshot into the focused card with disk text as saved', async () => {
    const platform = fakePlatform({
      listOrphanedRecovery: async () => [
        {
          id: 'orphan-1',
          path: '/docs/a.md',
          title: 'a.md',
          savedAt: 1000,
          diskChanged: false,
          diskMissing: false,
        },
      ],
      confirmRecovery: async () => 'recover',
      readRecovery: async () => ({ text: 'recovered text', path: '/docs/a.md' }),
    })
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.openUntitled('')
    await m.recoverOrphans()
    expect(card!.view.state.doc.toString()).toBe('recovered text')
    expect(card!.filePath).toBe('/docs/a.md')
    // saved version is the disk text — the recovered text is dirty
    expect(card!.dirty()).toBe(true)
    card!.dispose()
  })
  it('discard retires the orphan without touching the document', async () => {
    const platform = fakePlatform({
      listOrphanedRecovery: async () => [
        {
          id: 'orphan-1',
          path: '/docs/a.md',
          title: 'a.md',
          savedAt: 1000,
          diskChanged: false,
          diskMissing: false,
        },
      ],
      confirmRecovery: async () => 'discard',
    })
    const m = makeManager(platform)
    m.attachHost(document.createElement('div'))
    const card = await m.openUntitled('original')
    await m.recoverOrphans()
    expect(card!.view.state.doc.toString()).toBe('original')
    card!.dispose()
  })
})
