// @vitest-environment jsdom
// MarkdownCard: load/clean/dirty/undo-clean lifecycle, save semantics,
// title/path events — with a fake platform.
import { describe, it, expect, vi } from 'vitest'
import { MarkdownCard } from './card'
import type { CardContext, CardEvent } from '../../shell/types'
import type { Platform } from '../../platform/types'

function fakePlatform(overrides: Partial<Platform> = {}): Platform & {
  written: Map<string, string>
  recoveryWrites: string[]
  recoveryDeletes: string[]
  sessionsEnded: string[]
} {
  const written = new Map<string, string>()
  const recoveryWrites: string[] = []
  const recoveryDeletes: string[] = []
  const sessionsEnded: string[] = []
  const base = {
    kind: 'browser' as const,
    os: 'mac' as const,
    written,
    recoveryWrites,
    recoveryDeletes,
    sessionsEnded,
    readTextFile: async () => '',
    writeTextFile: async (p: string, t: string) => {
      written.set(p, t)
    },
    openMarkdownDialog: async () => null,
    saveMarkdownDialog: async (name: string) => '/docs/' + name,
    saveExportDialog: async () => null,
    startupElapsedMs: async () => 0,
    devConfig: async () => ({}),
    readKeybindings: async () => ({ path: '/kb.json', text: null }),
    openKeybindingsFile: async () => '/kb.json',
    setMenu: async () => {},
    onMenuCommand: () => () => {},
    localImageUrl: () => null,
    setDocumentState: async () => {},
    confirmUnsaved: async () => 'cancel' as const,
    finishLeave: async () => {},
    onCloseRequested: () => () => {},
    beginRecoverySession: async () => 'sess-test',
    endRecoverySession: async (id: string) => {
      sessionsEnded.push(id)
    },
    writeRecovery: async (id: string) => {
      recoveryWrites.push(id)
    },
    importImage: async () => 'assets/x.png',
    deleteRecovery: async (id: string) => {
      recoveryDeletes.push(id)
    },
    listOrphanedRecovery: async () => [],
    readRecovery: async () => ({ text: '', path: null }),
    confirmRecovery: async () => 'later' as const,
    onWindowBlur: () => () => {},
  }
  return Object.assign(base, overrides) as never
}

function makeCard(
  platform: Platform,
  input: { path: string | null; text: string } = { path: null, text: '' },
) {
  const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
  return new MarkdownCard(ctx, input as never)
}

function events(card: MarkdownCard): CardEvent[] {
  const list: CardEvent[] = []
  card.onChange((e) => list.push(e))
  return list
}

describe('MarkdownCard', () => {
  it('load ⇒ clean and history empty', () => {
    const platform = fakePlatform()
    const card = makeCard(platform, { path: '/docs/a.md', text: 'hello' })
    expect(card.dirty()).toBe(false)
    expect(card.dirtyCached).toBe(false)
    expect(card.view.state.doc.toString()).toBe('hello')
    card.dispose()
  })
  it('edit ⇒ dirty; undo back to saved ⇒ clean', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const platform = fakePlatform()
    const card = makeCard(platform, { path: '/docs/a.md', text: 'hello' })
    try {
      const evts = events(card)
      card.view.dispatch({ changes: { from: 5, insert: '!' } })
      expect(card.dirty()).toBe(true)
      expect(card.dirtyExact()).toBe(true)
      expect(card.dirtyCached).toBe(true)
      expect(evts.some((e) => e.type === 'dirty')).toBe(true)
      // undo back to the loaded state: exact check flips immediately, cached
      // dirty() converges after the idle recompute.
      const { undo } = await import('@codemirror/commands')
      undo(card.view)
      expect(card.dirtyExact()).toBe(false)
      vi.advanceTimersByTime(350)
      expect(card.dirty()).toBe(false)
    } finally {
      card.dispose()
      vi.useRealTimers()
    }
  })
  it('load history is not undoable — undo after load does not blank', async () => {
    const platform = fakePlatform()
    const card = makeCard(platform, { path: '/docs/a.md', text: 'hello' })
    const { undo, undoDepth } = await import('@codemirror/commands')
    expect(undoDepth(card.view.state)).toBe(0)
    undo(card.view)
    expect(card.view.state.doc.toString()).toBe('hello')
    card.dispose()
  })
  it('save writes the file, updates savedDoc, deletes the recovery snapshot', async () => {
    const platform = fakePlatform()
    const card = makeCard(platform, { path: '/docs/a.md', text: 'hello' })
    card.view.dispatch({ changes: { from: 5, insert: ' world' } })
    const ok = await card.save()
    expect(ok).toBe(true)
    expect(platform.written.get('/docs/a.md')).toBe('hello world')
    expect(card.dirty()).toBe(false)
    // the delete is serialized in the chain — wait for it
    await card.recEndSessionForLeave()
    expect(platform.recoveryDeletes).toContain('sess-test')
    card.dispose()
  })
  it('title and path events', async () => {
    const platform = fakePlatform()
    const card = makeCard(platform)
    expect(card.title()).toBe('Untitled')
    const evts = events(card)
    card.load('x', '/docs/note.md')
    expect(card.title()).toBe('note.md')
    expect(evts.some((e) => e.type === 'path')).toBe(true)
    expect(evts.some((e) => e.type === 'title')).toBe(true)
    card.dispose()
  })
  it('untitled save goes through saveAs dialog', async () => {
    const platform = fakePlatform()
    const card = makeCard(platform)
    card.load('content', null)
    const ok = await card.save()
    expect(ok).toBe(true)
    expect(card.filePath).toBe('/docs/untitled.md')
    expect(platform.written.get('/docs/untitled.md')).toBe('content')
    card.dispose()
  })
  it('recovery restore marks dirty against the disk text', () => {
    const platform = fakePlatform()
    const card = makeCard(platform)
    card.load('snapshot text', '/docs/a.md', 'disk text')
    expect(card.dirty()).toBe(true)
    card.dispose()
  })
})
