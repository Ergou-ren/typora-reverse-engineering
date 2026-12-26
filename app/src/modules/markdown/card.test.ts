// @vitest-environment jsdom
// MarkdownCard: load/clean/dirty/undo-clean lifecycle, save semantics,
// title/path events — with a fake platform.
import { describe, it, expect, vi } from 'vitest'
import { MarkdownCard } from './card'
import * as wordcount from './wordcount'
import * as outline from './outline'
import type { CardContext, CardEvent } from '../../shell/types'
import { getUi, setUi } from '../../shell/uiStore'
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
    setMenuItemChecked: async () => {},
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
  const ctx: CardContext = { platform, notify: () => {} }
  return new MarkdownCard(ctx, input as never)
}

function events(card: MarkdownCard): CardEvent[] {
  const list: CardEvent[] = []
  card.onChange((e) => list.push(e))
  return list
}

describe('MarkdownCard', () => {
  it('exposes the in-card find capability', () => {
    const platform = fakePlatform()
    const card = makeCard(platform, { path: '/docs/a.md', text: 'hello' })
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)
    expect(card.find.open()).toBe(true)
    expect(host.querySelector('.wb-search-panel')).not.toBeNull()
    card.dispose()
    host.remove()
  })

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
    const dialog = vi.spyOn(platform, 'saveMarkdownDialog')
    const card = makeCard(platform)
    card.load('content', null)
    const ok = await card.save()
    expect(ok).toBe(true)
    expect(dialog).toHaveBeenCalledWith('untitled.md', expect.any(String), null)
    expect(card.filePath).toBe('/docs/untitled.md')
    expect(platform.written.get('/docs/untitled.md')).toBe('content')
    card.dispose()
  })
  it('shows an uncreated file until the first write, and suggests the current workspace only for new files', async () => {
    const oldRoot = getUi().workspaceRoot
    const dialog = vi
      .fn<Platform['saveMarkdownDialog']>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('/docs/发布说明.md')
      .mockResolvedValueOnce('/elsewhere/发布说明.md')
      .mockResolvedValueOnce(null)
    const platform = fakePlatform({ saveMarkdownDialog: dialog })
    const card = makeCard(platform)
    const bar = document.createElement('div')
    const unmount = card.mountBottomBar(bar)
    const status = () => bar.querySelector('.wb-card-savestate')?.textContent
    try {
      expect(status()).toBe('No file yet')
      expect(card.dirtyExact()).toBe(false)
      const text = '# 发布说明\n\n正文'
      card.view.dispatch({ changes: { from: 0, insert: text } })
      expect(status()).toBe('Unsaved')
      setUi({ workspaceRoot: '/docs' })
      expect(await card.save()).toBe(false)
      expect(dialog).toHaveBeenLastCalledWith('untitled.md', expect.any(String), '/docs')
      expect(platform.written.size).toBe(0)
      expect(card.path()).toBeNull()
      expect(card.view.state.doc.toString()).toBe(text)
      expect(card.dirtyExact()).toBe(true)
      expect(status()).toBe('Unsaved')

      vi.spyOn(platform, 'writeTextFile').mockRejectedValueOnce(new Error('disk full'))
      expect(await card.save()).toBe(false)
      expect(card.path()).toBeNull()
      expect(status()).toBe('Unsaved')
      expect(platform.written.size).toBe(0)

      setUi({ workspaceRoot: '/new-workspace' })
      expect(await card.save()).toBe(true)
      expect(dialog).toHaveBeenLastCalledWith('untitled.md', expect.any(String), '/new-workspace')
      expect(status()).toBe('Saved')
      expect(card.path()).toBe('/elsewhere/发布说明.md')
      expect(platform.written.get('/elsewhere/发布说明.md')).toBe(text)
      expect(await card.save()).toBe(true)
      expect(dialog).toHaveBeenCalledTimes(3)
      expect(await card.saveAs()).toBe(false)
      expect(dialog).toHaveBeenLastCalledWith('发布说明.md', expect.any(String), null)
    } finally {
      setUi({ workspaceRoot: oldRoot })
      unmount()
      card.dispose()
    }
  })
  it('recovery restore marks dirty against the disk text', () => {
    const platform = fakePlatform()
    const card = makeCard(platform)
    card.load('snapshot text', '/docs/a.md', 'disk text')
    expect(card.dirty()).toBe(true)
    expect(card.wordCount).toBe(2)
    card.dispose()
  })

  it('tracks wordCount incrementally across edits, undo/redo, replace-all, reload, and recovery without full-doc idle recount', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const platform = fakePlatform()
    const card = makeCard(platform, { path: '/docs/wc.md', text: 'hello world\n你好世界' })
    const bar = document.createElement('div')
    const unmountBar = card.mountBottomBar(bar)
    try {
      expect(card.wordCount).toBe(6)
      expect(bar.querySelector('.wb-card-words')?.textContent).toContain('6')

      const evts = events(card)
      const fullCountSpy = vi.spyOn(wordcount, 'countWords')

      // Incremental single-char and multi-line paste updates wordCount synchronously
      // BEFORE the 300ms idle timer runs, while deferring the 'words' UI event to idle.
      card.view.dispatch({ changes: { from: 5, insert: ' brave\n新段落' } })
      expect(card.wordCount).toBe(10)
      expect(evts.filter((e) => e.type === 'words')).toHaveLength(0)

      // Multi-range replace-all in a separate history group
      const { undo, redo, isolateHistory } = await import('@codemirror/commands')
      const docStr = card.view.state.doc.toString()
      const i1 = docStr.indexOf('hello')
      const i2 = docStr.indexOf('world')
      card.view.dispatch({
        changes: [
          { from: i1, to: i1 + 5, insert: 'hi there' },
          { from: i2, to: i2 + 5, insert: 'earthlings' },
        ],
        annotations: isolateHistory.of('full'),
      })
      expect(card.wordCount).toBe(11)

      // Undo and redo stay exact across both history steps
      undo(card.view)
      expect(card.wordCount).toBe(10)
      undo(card.view)
      expect(card.wordCount).toBe(6)
      redo(card.view)
      expect(card.wordCount).toBe(10)
      redo(card.view)
      expect(card.wordCount).toBe(11)

      // Idle emits 'words' once and NEVER calls whole-document countWords.
      vi.advanceTimersByTime(350)
      expect(evts.filter((e) => e.type === 'words')).toHaveLength(1)
      expect(fullCountSpy).not.toHaveBeenCalled()
      expect(bar.querySelector('.wb-card-words')?.textContent).toContain('11')

      // Select-all delete resets wordCount to 0 and emits on idle
      card.view.dispatch({
        changes: { from: 0, to: card.view.state.doc.length, insert: '' },
      })
      expect(card.wordCount).toBe(0)
      vi.advanceTimersByTime(350)
      expect(evts.filter((e) => e.type === 'words')).toHaveLength(2)

      // External reload recomputes count accurately and notifies UI
      card.load('reloaded 文本\nsecond line', '/docs/wc.md')
      expect(card.wordCount).toBe(5)
      expect(bar.querySelector('.wb-card-words')?.textContent).toContain('5')

      // Recovery merge recomputes count accurately
      card.applyRecoveredText('orphan-1', 'recovered 恢复 内容 here', 'reloaded 文本\nsecond line')
      expect(card.wordCount).toBe(6)
      expect(bar.querySelector('.wb-card-words')?.textContent).toContain('6')

      fullCountSpy.mockRestore()
    } finally {
      unmountBar()
      card.dispose()
      vi.useRealTimers()
    }
  })

  it('computes structure() on demand without calling extractHeadings in idle work', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const extractSpy = vi.spyOn(outline, 'extractHeadings')
    const platform = fakePlatform()
    const card = makeCard(platform, {
      path: '/docs/outline.md',
      text: '# Intro\n\nBody text\n\n## Details\n',
    })
    try {
      // Opening a document does not walk the syntax tree until structure() is read.
      expect(extractSpy).toHaveBeenCalledTimes(0)
      vi.advanceTimersByTime(350)
      expect(extractSpy).toHaveBeenCalledTimes(0)

      // Initial read (e.g. switching to OutlinePanel without editing) returns headings on demand.
      const first = card.structure()
      expect(first.map((h) => [h.level, h.title, h.line])).toEqual([
        [1, 'Intro', 1],
        [2, 'Details', 5],
      ])
      expect(extractSpy).toHaveBeenCalledTimes(1)

      // Repeated read with no edits hits the cache.
      expect(card.structure()).toBe(first)
      expect(extractSpy).toHaveBeenCalledTimes(1)

      // Editing marks cache stale and idle emits a cheap 'structure' invalidation
      // without walking the syntax tree.
      const evts = events(card)
      card.view.dispatch({
        changes: { from: card.view.state.doc.length, insert: '\n### Appendix\n' },
      })
      expect(evts.filter((e) => e.type === 'structure')).toHaveLength(0)
      vi.advanceTimersByTime(350)
      expect(evts.filter((e) => e.type === 'structure')).toHaveLength(1)
      expect(extractSpy).toHaveBeenCalledTimes(1)

      // Reading structure() now recomputes on demand with the new heading.
      const afterEdit = card.structure()
      expect(afterEdit.map((h) => [h.level, h.title, h.line])).toEqual([
        [1, 'Intro', 1],
        [2, 'Details', 5],
        [3, 'Appendix', 7],
      ])
      expect(extractSpy).toHaveBeenCalledTimes(2)

      // Reload and recovery merge invalidate the cache and emit 'structure' without
      // walking the tree in idle.
      card.load('# Reloaded\n', '/docs/outline.md')
      expect(extractSpy).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(350)
      expect(extractSpy).toHaveBeenCalledTimes(2)
      expect(card.structure().map((h) => [h.level, h.title, h.line])).toEqual([[1, 'Reloaded', 1]])
      expect(extractSpy).toHaveBeenCalledTimes(3)

      card.applyRecoveredText('orphan-2', '# Recovered\n\n## Sub\n', '# Reloaded\n')
      expect(extractSpy).toHaveBeenCalledTimes(3)
      expect(card.structure().map((h) => [h.level, h.title, h.line])).toEqual([
        [1, 'Recovered', 1],
        [2, 'Sub', 3],
      ])
      expect(extractSpy).toHaveBeenCalledTimes(4)
    } finally {
      extractSpy.mockRestore()
      card.dispose()
      vi.useRealTimers()
    }
  })

  it('refreshes bottom bar on idle even when net word count delta before idle is zero', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const platform = fakePlatform()
    const card = makeCard(platform, { path: '/docs/netzero.md', text: 'one two three four five' })
    const bar = document.createElement('div')
    const unmountBar = card.mountBottomBar(bar)
    try {
      expect(card.wordCount).toBe(5)
      expect(bar.querySelector('.wb-card-words')?.textContent).toContain('5')

      const evts = events(card)
      // First edit changes 5 -> 6 and triggers clean->dirty transition, so bottom bar paints 6.
      card.view.dispatch({ changes: { from: card.view.state.doc.length, insert: ' six' } })
      expect(card.wordCount).toBe(6)
      expect(bar.querySelector('.wb-card-words')?.textContent).toContain('6')

      // Second edit before idle brings count back to 5 while staying dirty (no 'dirty' event).
      card.view.dispatch({ changes: { from: 0, to: 4, insert: '' } })
      expect(card.wordCount).toBe(5)
      expect(bar.querySelector('.wb-card-words')?.textContent).toContain('6')

      // Idle must still emit 'words' so the bottom bar updates from stale 6 back to 5.
      vi.advanceTimersByTime(350)
      expect(evts.filter((e) => e.type === 'words')).toHaveLength(1)
      expect(bar.querySelector('.wb-card-words')?.textContent).toContain('5')
    } finally {
      unmountBar()
      card.dispose()
      vi.useRealTimers()
    }
  })

  it('invalidates outline via structure event when background syntax parsing advances without docChanged', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { forceParsing, syntaxTree } = await import('@codemirror/language')
    const extractSpy = vi.spyOn(outline, 'extractHeadings')
    const platform = fakePlatform()
    // Build a document larger than CM6's initial parse slice so the trailing heading
    // is not yet in the syntax tree right after open.
    const filler = 'Paragraph line with some words for background parsing.\n\n'.repeat(4500)
    const docText = `# Top Heading\n\n${filler}## Tail Heading\n`
    const card = makeCard(platform, { path: '/docs/large-outline.md', text: docText })
    try {
      const initialTreeLen = syntaxTree(card.view.state).length
      expect(initialTreeLen).toBeLessThan(card.view.state.doc.length)

      // Initial outline read sees only the partial tree (missing Tail Heading).
      const before = card.structure()
      expect(before.some((h) => h.title === 'Top Heading')).toBe(true)
      expect(before.some((h) => h.title === 'Tail Heading')).toBe(false)
      expect(extractSpy).toHaveBeenCalledTimes(1)

      const evts = events(card)
      const docBefore = card.view.state.doc

      // Advance CM6's syntax tree without modifying the document.
      const parsed = forceParsing(card.view, card.view.state.doc.length, 5000)
      expect(parsed).toBe(true)
      expect(card.view.state.doc).toBe(docBefore)
      expect(syntaxTree(card.view.state).length).toBe(card.view.state.doc.length)

      // Idle emits a cheap 'structure' invalidation without walking the tree in idle.
      vi.advanceTimersByTime(350)
      expect(evts.filter((e) => e.type === 'structure').length).toBeGreaterThanOrEqual(1)
      expect(extractSpy).toHaveBeenCalledTimes(1)

      // Re-reading structure() on demand now includes the newly parsed Tail Heading.
      const after = card.structure()
      expect(after.some((h) => h.title === 'Tail Heading')).toBe(true)
      expect(extractSpy).toHaveBeenCalledTimes(2)
    } finally {
      extractSpy.mockRestore()
      card.dispose()
      vi.useRealTimers()
    }
  })

  it('does not let repeated syntax-tree updates postpone an existing idle/words timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { forceParsing, syntaxTree } = await import('@codemirror/language')
    const platform = fakePlatform()
    const filler = 'Paragraph line with some words for incremental parsing.\n\n'.repeat(6000)
    const docText = `# Top Heading\n\n${filler}## Tail Heading\n`
    const card = makeCard(platform, { path: '/docs/no-starve.md', text: docText })
    try {
      // Flush initial load idle timer.
      vi.advanceTimersByTime(350)
      const startTreeLen = syntaxTree(card.view.state).length
      expect(startTreeLen).toBeLessThan(card.view.state.doc.length)

      const evts = events(card)
      // Edit schedules the 300ms idle timer for words/structure.
      card.view.dispatch({ changes: { from: 0, insert: 'extra ' } })
      expect(evts.filter((e) => e.type === 'words')).toHaveLength(0)

      // Advance time and trigger two separate non-docChanged syntax-tree advancements
      // before the original 300ms idle deadline.
      vi.advanceTimersByTime(150)
      const step1Target = Math.min(card.view.state.doc.length, startTreeLen + 60_000)
      expect(forceParsing(card.view, step1Target, 5000)).toBe(true)
      expect(syntaxTree(card.view.state).length).toBeGreaterThan(startTreeLen)

      vi.advanceTimersByTime(100)
      expect(forceParsing(card.view, card.view.state.doc.length, 5000)).toBe(true)
      expect(syntaxTree(card.view.state).length).toBe(card.view.state.doc.length)

      // Only 60ms after the last syntax-tree update (310ms since the edit),
      // the original idle timer must have fired without being postponed.
      vi.advanceTimersByTime(60)
      expect(evts.filter((e) => e.type === 'words')).toHaveLength(1)
      expect(evts.filter((e) => e.type === 'structure')).toHaveLength(1)
    } finally {
      card.dispose()
      vi.useRealTimers()
    }
  })

  it('guards save() on unresolved external conflict: cancel writes nothing, confirm overwrites and clears conflict (Issue #222)', async () => {
    const writes: Array<{ path: string; text: string }> = []
    const platform = fakePlatform({
      writeTextFile: async (p, text) => {
        writes.push({ path: p, text })
      },
    })
    let nextConfirm = false
    const confirmSpy = vi.fn(async () => nextConfirm)
    const card = new MarkdownCard(
      { platform, notify: () => {} },
      { path: '/docs/draft.md', text: 'initial' },
      { confirmDialog: confirmSpy },
    )
    const evts = events(card)
    card.view.dispatch({ changes: { from: 7, insert: ' (local edit)' } })
    card.setExternalConflict('changed')
    expect(card.dirtyExact()).toBe(true)
    expect(card.externalConflictState()).toBe('changed')

    // 1. Direct save + Cancel -> 0 disk writes, dirty & conflict preserved.
    nextConfirm = false
    const cancelled = await card.save()
    expect(cancelled).toBe(false)
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(writes).toHaveLength(0)
    expect(card.dirtyExact()).toBe(true)
    expect(card.externalConflictState()).toBe('changed')

    // 2. Direct save + Confirm overwrite -> writes once, clears dirty & conflict.
    nextConfirm = true
    const saved = await card.save()
    expect(saved).toBe(true)
    expect(confirmSpy).toHaveBeenCalledTimes(2)
    expect(writes).toEqual([{ path: '/docs/draft.md', text: 'initial (local edit)' }])
    expect(card.dirtyExact()).toBe(false)
    expect(card.externalConflictState()).toBe('none')
    expect(evts.some((e) => e.type === 'conflict')).toBe(true)

    card.dispose()
  })

  it('allows direct save after explicit Keep Mine, catches pre-watcher disk change, and isolates Save As new vs same path (Issue #222)', async () => {
    const writes: Array<{ path: string; text: string }> = []
    let diskState: 'unchanged' | 'changed' | 'deleted' = 'unchanged'
    let nextSaveAsPath: string | null = '/docs/draft-copy.md'
    const platform = fakePlatform({
      writeTextFile: async (p, text) => {
        writes.push({ path: p, text })
      },
      checkDiskChange: async () => diskState,
      canonicalizePath: async (p) => p.replace(/^\/tmp\//, '/private/tmp/'),
      saveMarkdownDialog: async () => nextSaveAsPath,
    })
    let nextConfirm = false
    const confirmSpy = vi.fn(async () => nextConfirm)
    const card = new MarkdownCard(
      { platform, notify: () => {} },
      { path: '/tmp/draft.md', text: 'base' },
      { confirmDialog: confirmSpy },
    )

    // 1. Pre-watcher live disk change caught even before externalConflict is armed.
    card.view.dispatch({ changes: { from: 4, insert: ' v1' } })
    diskState = 'changed'
    nextConfirm = false
    expect(await card.save()).toBe(false)
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(writes).toHaveLength(0)
    expect(card.externalConflictState()).toBe('changed')

    // 2. Save As to the SAME conflicted path (via symlink alias) still requires confirmation.
    nextSaveAsPath = '/private/tmp/draft.md'
    nextConfirm = false
    expect(await card.saveAs()).toBe(false)
    expect(confirmSpy).toHaveBeenCalledTimes(2)
    expect(writes).toHaveLength(0)
    expect(card.path()).toBe('/tmp/draft.md')

    // 3. Save As to a DIFFERENT path writes only the new file, never touches original, and clears conflict.
    nextSaveAsPath = '/tmp/draft-copy.md'
    expect(await card.saveAs()).toBe(true)
    expect(confirmSpy).toHaveBeenCalledTimes(2)
    expect(writes).toEqual([{ path: '/tmp/draft-copy.md', text: 'base v1' }])
    expect(card.path()).toBe('/tmp/draft-copy.md')
    expect(card.externalConflictState()).toBe('none')
    expect(card.dirtyExact()).toBe(false)

    // 4. Explicit Keep Mine allows save without redundant confirmation; deleted file recreates freely.
    card.view.dispatch({ changes: { from: 7, insert: ' v2' } })
    card.setExternalConflict('changed')
    card.acceptKeepMine()
    expect(card.externalConflictState()).toBe('keep-mine')
    expect(await card.save()).toBe(true)
    expect(confirmSpy).toHaveBeenCalledTimes(2)
    expect(writes).toHaveLength(2)
    expect(card.externalConflictState()).toBe('none')

    card.view.dispatch({ changes: { from: 10, insert: ' v3' } })
    card.setExternalConflict('deleted')
    // If file reappeared on disk while state was `deleted`, save MUST confirm!
    diskState = 'changed'
    nextConfirm = false
    expect(await card.save()).toBe(false)
    expect(confirmSpy).toHaveBeenCalledTimes(3)
    expect(writes).toHaveLength(2)
    expect(card.externalConflictState()).toBe('changed')

    // When file is genuinely still deleted on disk, save recreates without prompting.
    card.setExternalConflict('deleted')
    diskState = 'deleted'
    expect(await card.save()).toBe(true)
    expect(confirmSpy).toHaveBeenCalledTimes(3)
    expect(writes).toHaveLength(3)
    expect(card.externalConflictState()).toBe('none')

    card.dispose()
  })

  it('P1 #1: queues overlapping saves during slow write and preserves dirty + recovery if edit2 is not saved again (Issue #222)', async () => {
    const writes: Array<{ path: string; text: string }> = []
    let releaseFirstWrite!: () => void
    let firstWriteStarted!: () => void
    const firstWriteStartedP = new Promise<void>((r) => {
      firstWriteStarted = r
    })
    let writeCall = 0

    const platform = fakePlatform({
      writeTextFile: async (p, text) => {
        writeCall++
        if (writeCall === 1) {
          firstWriteStarted()
          await new Promise<void>((r) => {
            releaseFirstWrite = r
          })
        }
        writes.push({ path: p, text })
      },
      checkDiskChangeDetail: async () => ({ status: 'unchanged', fingerprint: '10:same' }),
    })

    // Case A: slow write #1 + edit2 + second save() -> both return true, 2 writes, disk has edit2, clean at end.
    const card = makeCard(platform, { path: '/docs/slow.md', text: 'initial' })
    card.view.dispatch({ changes: { from: 7, insert: ' / edit1' } })
    const save1 = card.save()
    await firstWriteStartedP
    card.view.dispatch({ changes: { from: card.view.state.doc.length, insert: ' / edit2' } })
    const save2 = card.save()
    releaseFirstWrite()

    const [r1, r2] = await Promise.all([save1, save2])
    expect(r1).toBe(true)
    expect(r2).toBe(true)
    expect(writes).toEqual([
      { path: '/docs/slow.md', text: 'initial / edit1' },
      { path: '/docs/slow.md', text: 'initial / edit1 / edit2' },
    ])
    expect(card.dirtyExact()).toBe(false)
    expect(card.dirty()).toBe(false)
    card.dispose()

    // Case B: slow write #1 + edit2 WITHOUT second save -> dirty stays true & recovery is NOT deleted.
    writes.length = 0
    writeCall = 0
    const deletesBefore = platform.recoveryDeletes.length
    let releaseWriteB!: () => void
    let startedWriteB!: () => void
    const startedWriteBP = new Promise<void>((r) => {
      startedWriteB = r
    })
    platform.writeTextFile = async (p, text) => {
      writeCall++
      if (writeCall === 1) {
        startedWriteB()
        await new Promise<void>((r) => {
          releaseWriteB = r
        })
      }
      writes.push({ path: p, text })
    }

    const cardB = makeCard(platform, { path: '/docs/slow-b.md', text: 'base' })
    cardB.view.dispatch({ changes: { from: 4, insert: ' / edit1' } })
    const saveB1 = cardB.save()
    await startedWriteBP
    cardB.view.dispatch({ changes: { from: cardB.view.state.doc.length, insert: ' / edit2' } })
    releaseWriteB()
    expect(await saveB1).toBe(true)
    // Drain microtasks for any enqueued recovery work
    for (let i = 0; i < 6; i++) await Promise.resolve()

    expect(writes).toEqual([{ path: '/docs/slow-b.md', text: 'base / edit1' }])
    expect(cardB.dirtyExact()).toBe(true)
    expect(cardB.dirty()).toBe(true)
    expect(platform.recoveryDeletes.length).toBe(deletesBefore)
    cardB.dispose()
  })

  it('P1 #2 & #3: binds Keep Mine to v1 fingerprint (blocking v2) and fails closed when disk check throws (Issue #222)', async () => {
    const writes: Array<{ path: string; text: string }> = []
    const notices: Array<[string, string]> = []
    let liveDetail:
      { status: 'unchanged' | 'changed' | 'deleted'; fingerprint: string | null } | Error = {
      status: 'changed',
      fingerprint: '10:fp-v1',
    }
    const platform = fakePlatform({
      writeTextFile: async (p, text) => {
        writes.push({ path: p, text })
      },
      checkDiskChangeDetail: async () => {
        if (liveDetail instanceof Error) throw liveDetail
        return liveDetail
      },
    })
    let nextConfirm = false
    const confirmSpy = vi.fn(async () => nextConfirm)
    const card = new MarkdownCard(
      {
        platform,
        notify: (lvl, msg) => notices.push([lvl, msg]),
      },
      { path: '/docs/fp.md', text: 'orig' },
      { confirmDialog: confirmSpy },
    )

    // 1. User receives conflict for v1, chooses Keep Mine -> still v1 on disk -> saves with 0 extra prompts.
    card.view.dispatch({ changes: { from: 4, insert: ' local1' } })
    card.setExternalConflict('changed', '10:fp-v1')
    card.acceptKeepMine()
    liveDetail = { status: 'changed', fingerprint: '10:fp-v1' }
    expect(await card.save()).toBe(true)
    expect(confirmSpy).toHaveBeenCalledTimes(0)
    expect(writes).toHaveLength(1)

    // 2. External v1 -> Keep Mine -> external writes v2 BEFORE watcher fires -> save MUST prompt!
    card.view.dispatch({ changes: { from: card.view.state.doc.length, insert: ' local2' } })
    card.setExternalConflict('changed', '10:fp-v1')
    card.acceptKeepMine()
    liveDetail = { status: 'changed', fingerprint: '14:fp-v2' }
    nextConfirm = false
    expect(await card.save()).toBe(false)
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(writes).toHaveLength(1)
    expect(card.externalConflictState()).toBe('changed')
    expect(card.dirtyExact()).toBe(true)

    // 3. P1 #3: disk check fails (e.g. chmod 0200 Permission denied) while writeTextFile would succeed ->
    // MUST abort save with 0 writes, notify error, and keep dirty!
    liveDetail = new Error('Permission denied (os error 13)')
    expect(await card.save()).toBe(false)
    expect(writes).toHaveLength(1)
    expect(card.dirtyExact()).toBe(true)
    expect(notices.some(([lvl, msg]) => lvl === 'error' && msg.includes('Permission denied'))).toBe(
      true,
    )

    card.dispose()
  })
})
