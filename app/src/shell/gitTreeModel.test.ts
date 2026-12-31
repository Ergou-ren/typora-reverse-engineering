import { describe, expect, it } from 'vitest'
import {
  buildGitBadgeMaps,
  buildGitFileTree,
  formatRelativeCommitTime,
  splitGitRelPath,
} from './gitTreeModel'
import { buildSplitDiffRows, computeInlineWordDiff } from '../modules/git/diffModel'
import type { GitDiffHunk, GitFileStatus, GitStatusResult } from '../platform/types'

describe('gitTreeModel & diffModel (Issue #318)', () => {
  it('builds sorted folder tree with compact single-child folder merging (notes / 2026)', () => {
    const files: GitFileStatus[] = [
      { path: 'notes/2026/周报草稿.md', code: 'U' },
      { path: 'notes/2026/产品脑图.mindmap', code: 'M' },
      { path: 'legacy-todo.md', code: 'D' },
      { path: 'docs/adr/0023-git.md', code: 'A' },
      { path: 'docs/架构设计.md', code: 'M' },
    ]
    const tree = buildGitFileTree(files)
    expect(tree.map((n) => (n.kind === 'folder' ? n.label : n.name))).toEqual([
      'docs',
      'notes / 2026',
      'legacy-todo.md',
    ])

    const notesFolder = tree[1]
    expect(notesFolder.kind).toBe('folder')
    if (notesFolder.kind === 'folder') {
      expect(notesFolder.path).toBe('notes/2026')
      expect(notesFolder.children).toHaveLength(2)
    }

    const docsFolder = tree[0]
    expect(docsFolder.kind).toBe('folder')
    if (docsFolder.kind === 'folder') {
      // docs has direct file + child folder adr -> does NOT collapse docs/adr
      expect(docsFolder.children.map((c) => (c.kind === 'folder' ? c.label : c.name))).toEqual([
        'adr',
        '架构设计.md',
      ])
    }
  })

  it('computes file badges with priority, dirty ancestor folders, and unique total changes', () => {
    const status: GitStatusResult = {
      isRepo: true,
      branch: 'main',
      detached: false,
      headShort: '395745d',
      upstream: 'origin/main',
      ahead: 1,
      behind: 0,
      staged: [
        { path: 'docs/a.md', code: 'A' },
        { path: 'docs/shared.md', code: 'A' },
      ],
      unstaged: [{ path: 'docs/shared.md', code: 'M' }],
      untracked: [{ path: 'notes/2026/draft.md', code: 'U' }],
      recentCommits: [],
    }

    const maps = buildGitBadgeMaps('/ws', status)
    expect(maps.totalChanges).toBe(3) // shared.md counted once
    expect(maps.fileBadges.get('/ws/docs/a.md')).toBe('A')
    expect(maps.fileBadges.get('/ws/docs/shared.md')).toBe('M') // M beats A
    expect(maps.fileBadges.get('/ws/notes/2026/draft.md')).toBe('U')
    expect(maps.dirtyFolders.has('/ws/docs')).toBe(true)
    expect(maps.dirtyFolders.has('/ws/notes')).toBe(true)
    expect(maps.dirtyFolders.has('/ws/notes/2026')).toBe(true)
  })

  it('splits relative paths and formats relative commit timestamps', () => {
    expect(splitGitRelPath('notes/2026/draft.md')).toEqual({
      name: 'draft.md',
      dirHint: 'notes/2026/',
    })
    expect(splitGitRelPath('README.md')).toEqual({ name: 'README.md', dirHint: '' })

    const nowMs = 1_700_000_000_000
    const nowSec = Math.floor(nowMs / 1000)
    expect(formatRelativeCommitTime(nowSec - 10, nowMs)).toBe('now')
    expect(formatRelativeCommitTime(nowSec - 600, nowMs)).toBe('10m')
    expect(formatRelativeCommitTime(nowSec - 7200, nowMs)).toBe('2h')
    expect(formatRelativeCommitTime(nowSec - 86400 * 3, nowMs)).toBe('3d')
  })

  it('pairs Split Diff rows and highlights word-level inline changes', () => {
    const hunk: GitDiffHunk = {
      header: '@@ -18,3 +18,4 @@',
      oldStart: 18,
      oldLines: 3,
      newStart: 18,
      newLines: 4,
      lines: [
        { kind: 'context', oldLine: 18, newLine: 18, content: 'CodeMirror 6 model' },
        { kind: 'del', oldLine: 19, newLine: null, content: '- plain text only' },
        { kind: 'add', oldLine: null, newLine: 19, content: '- visual bidirectional editing' },
        { kind: 'add', oldLine: null, newLine: 20, content: '- embedded git2' },
      ],
    }

    const rows = buildSplitDiffRows(hunk)
    expect(rows).toHaveLength(3)
    expect(rows[0].left.kind).toBe('context')
    expect(rows[0].right.kind).toBe('context')
    expect(rows[1].left.kind).toBe('del')
    expect(rows[1].right.kind).toBe('add')
    expect(rows[1].left.segments?.some((s) => !s.changed && s.text.includes('- '))).toBe(true)
    expect(rows[1].left.segments?.some((s) => s.changed)).toBe(true)
    expect(rows[1].right.segments?.some((s) => s.changed)).toBe(true)
    // Extra added line pairs with empty cell on left
    expect(rows[2].left.kind).toBe('empty')
    expect(rows[2].right.kind).toBe('add')

    const inline = computeInlineWordDiff('hello old world', 'hello new world')
    expect(inline.oldSegments).toEqual([
      { text: 'hello ', changed: false },
      { text: 'old', changed: true },
      { text: ' world', changed: false },
    ])
    expect(inline.newSegments).toEqual([
      { text: 'hello ', changed: false },
      { text: 'new', changed: true },
      { text: ' world', changed: false },
    ])
  })
})
