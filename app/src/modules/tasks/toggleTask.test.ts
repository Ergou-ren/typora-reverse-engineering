// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undo } from '@codemirror/commands'
import { browserPlatform } from '../../platform/browser'
import type { MdTaskItem, Platform } from '../../platform/types'
import { __setSettingsForTest } from '../../settings/store'
import { quickAddWorkspaceTask, toggleTaskInEditorView, toggleWorkspaceTask } from './toggleTask'

function createView(doc: string): EditorView {
  const host = document.createElement('div')
  return new EditorView({
    state: EditorState.create({
      doc,
      extensions: [history()],
    }),
    parent: host,
  })
}

function makeTask(overrides: Partial<MdTaskItem> = {}): MdTaskItem {
  return {
    sourcePath: '/ws/notes.md',
    sourceTitle: 'notes',
    line: 2,
    checked: false,
    text: 'Draft spec 📅 2026-12-22',
    dueDate: '2026-12-22',
    rawLineHash: 'hash-abc',
    ...overrides,
  }
}

describe('toggleTask — dual-path safe write-back (ADR 0017 §2.3, Issue #179)', () => {
  beforeEach(() => {
    __setSettingsForTest({
      'dailyNotes.folder': 'daily',
      'dailyNotes.format': 'YYYY-MM-DD',
    })
  })

  it('Path 1: toggles open MarkdownCard via exact single-char CM6 tx and supports single-step undo (⌘Z)', async () => {
    const view = createView('# Title\n- [ ] Draft spec 📅 2026-12-22\n- [ ] Other\n')
    const toggleMarkdownTask = vi.fn()
    const notify = vi.fn()
    const onOpenCardMutated = vi.fn()
    const plat: Platform = { ...browserPlatform, toggleMarkdownTask }
    const openCard = { path: () => '/ws/notes.md', view }

    const res = await toggleWorkspaceTask(makeTask(), {
      platform: plat,
      findOpenCard: (p) => (p === '/ws/notes.md' ? openCard : null),
      workspaceRoot: '/ws',
      notify,
      onOpenCardMutated,
    })

    expect(res).toEqual({ ok: true, path: 'editor', checked: true })
    expect(toggleMarkdownTask).not.toHaveBeenCalled()
    expect(onOpenCardMutated).toHaveBeenCalledWith(openCard)
    expect(view.state.doc.toString()).toBe('# Title\n- [x] Draft spec 📅 2026-12-22\n- [ ] Other\n')

    // Single-step ⌘Z undo reverts cleanly to original unchecked state
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('# Title\n- [ ] Draft spec 📅 2026-12-22\n- [ ] Other\n')
    view.destroy()
  })

  it('Path 1: refuses blind mutation if the open editor line no longer matches expected state', () => {
    const view = createView('# Title\n- [x] Already checked\n')
    const res = toggleTaskInEditorView(view, 2, false)
    expect(res).toEqual({ ok: false, conflict: true, reason: 'checked_state_mismatch' })
    expect(view.state.doc.toString()).toBe('# Title\n- [x] Already checked\n')
    view.destroy()
  })

  it('Path 2: toggles closed file via platform.toggleMarkdownTask with SHA-256 line hash', async () => {
    const toggleMarkdownTask = vi.fn(async () => ({
      updated: true,
      conflict: false,
      checked: true,
      newLineHash: 'hash-new',
    }))
    const notify = vi.fn()
    const onIndexMutated = vi.fn()
    const plat: Platform = { ...browserPlatform, toggleMarkdownTask }

    const res = await toggleWorkspaceTask(makeTask(), {
      platform: plat,
      findOpenCard: () => null,
      workspaceRoot: '/ws',
      notify,
      onIndexMutated,
    })

    expect(toggleMarkdownTask).toHaveBeenCalledWith('/ws/notes.md', 2, false, 'hash-abc')
    expect(res).toEqual({ ok: true, path: 'disk', checked: true, newLineHash: 'hash-new' })
    expect(notify).not.toHaveBeenCalled()
    expect(onIndexMutated).toHaveBeenCalledTimes(1)
  })

  it('Path 2: rejects blind overwrite on hash conflict, warns user, and refreshes file index', async () => {
    const toggleMarkdownTask = vi.fn(async () => ({
      updated: false,
      conflict: true,
      conflictReason: 'line_hash_mismatch',
      checked: false,
      newLineHash: 'hash-changed',
    }))
    const mdIndexRefreshFile = vi.fn(async () => true)
    const notify = vi.fn()
    const onIndexMutated = vi.fn()
    const plat: Platform = { ...browserPlatform, toggleMarkdownTask, mdIndexRefreshFile }

    const res = await toggleWorkspaceTask(makeTask(), {
      platform: plat,
      findOpenCard: () => null,
      workspaceRoot: '/ws',
      notify,
      onIndexMutated,
    })

    expect(res).toEqual({ ok: false, conflict: true, reason: 'line_hash_mismatch' })
    expect(notify).toHaveBeenCalledWith('warning', expect.any(String))
    expect(mdIndexRefreshFile).toHaveBeenCalledWith('/ws', '/ws/notes.md')
    expect(onIndexMutated).toHaveBeenCalledTimes(1)
  })

  it('quickAddWorkspaceTask appends 📅 YYYY-MM-DD to open daily note via undoable CM6 tx', async () => {
    const view = createView('# 2026-12-22\n\n- [ ] Morning standup 📅 2026-12-22\n')
    const writeTextFile = vi.fn()
    const notify = vi.fn()
    const onOpenCardMutated = vi.fn()
    const plat: Platform = { ...browserPlatform, writeTextFile }
    const openCard = { path: () => '/ws/daily/2026-12-22.md', view }

    const res = await quickAddWorkspaceTask('Finish tests @2026-12-25', {
      platform: plat,
      findOpenCard: (p) => (p === '/ws/daily/2026-12-22.md' ? openCard : null),
      workspaceRoot: '/ws',
      today: '2026-12-22',
      notify,
      onOpenCardMutated,
    })

    expect(res).toEqual({ ok: true, path: '/ws/daily/2026-12-22.md', line: 4 })
    expect(writeTextFile).not.toHaveBeenCalled()
    expect(view.state.doc.toString()).toBe(
      '# 2026-12-22\n\n- [ ] Morning standup 📅 2026-12-22\n- [ ] Finish tests 📅 2026-12-25\n',
    )
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('# 2026-12-22\n\n- [ ] Morning standup 📅 2026-12-22\n')
    view.destroy()
  })

  it('quickAddWorkspaceTask falls back cleanly to workspace Tasks.md if daily/ dir does not exist', async () => {
    const written = new Map<string, string>()
    const mdIndexRefreshFile = vi.fn(async () => true)
    const plat: Platform = {
      ...browserPlatform,
      isPathGranted: async () => true,
      readTextFile: async (p) => {
        const hit = written.get(p)
        if (hit === undefined) throw new Error('ENOENT')
        return hit
      },
      writeTextFile: async (p, text) => {
        if (p.includes('/daily/')) throw new Error('No such file or directory')
        written.set(p, text)
      },
      mdIndexRefreshFile,
    }
    const notify = vi.fn()

    const res = await quickAddWorkspaceTask('Buy groceries', {
      platform: plat,
      findOpenCard: () => null,
      workspaceRoot: '/ws',
      today: '2026-12-22',
      notify,
    })

    expect(res.ok).toBe(true)
    expect(res.path).toBe('/ws/Tasks.md')
    expect(written.get('/ws/Tasks.md')).toBe('# Tasks\n\n- [ ] Buy groceries 📅 2026-12-22\n')
    expect(mdIndexRefreshFile).toHaveBeenCalledWith('/ws', '/ws/Tasks.md')
    expect(notify).not.toHaveBeenCalled()
  })
})
