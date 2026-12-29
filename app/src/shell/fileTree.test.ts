import { describe, it, expect } from 'vitest'
import { createTreeModel, computeRelativePath, clampContextMenuPosition } from './fileTree'
import type { FsDirEntry } from '../platform/types'

function fakeLister(map: Record<string, FsDirEntry[]>) {
  return async (path: string): Promise<FsDirEntry[]> => {
    const rows = map[path]
    if (!rows) throw new Error(`no such dir: ${path}`)
    return rows
  }
}

const TREE: Record<string, FsDirEntry[]> = {
  '/ws': [
    { name: 'docs', path: '/ws/docs', isDir: true },
    { name: 'a.md', path: '/ws/a.md', isDir: false },
  ],
  '/ws/docs': [
    { name: 'deep', path: '/ws/docs/deep', isDir: true },
    { name: 'g.md', path: '/ws/docs/g.md', isDir: false },
  ],
  '/ws/docs/deep': [{ name: 'x.md', path: '/ws/docs/deep/x.md', isDir: false }],
}

describe('file tree model', () => {
  it('shows only the root children until expanded (lazy)', async () => {
    const model = createTreeModel(fakeLister(TREE), '/ws')
    await model.refreshDir('/ws')
    expect(model.rows().map((r) => r.path)).toEqual(['/ws/docs', '/ws/a.md'])
    expect(model.rows()[0].depth).toBe(0)
  })

  it('expand loads children lazily; collapse hides them', async () => {
    const model = createTreeModel(fakeLister(TREE), '/ws')
    await model.refreshDir('/ws')
    await model.expand('/ws/docs')
    expect(model.rows().map((r) => r.path)).toEqual([
      '/ws/docs',
      '/ws/docs/deep',
      '/ws/docs/g.md',
      '/ws/a.md',
    ])
    expect(model.rows()[1].depth).toBe(1)
    model.collapse('/ws/docs')
    expect(model.rows().map((r) => r.path)).toEqual(['/ws/docs', '/ws/a.md'])
    // expansion state is remembered per-folder, and expanding again does
    // not need a reload (children cached)
    await model.expand('/ws/docs')
    expect(model.rows().length).toBe(4)
  })

  it('nested expansion indents by depth', async () => {
    const model = createTreeModel(fakeLister(TREE), '/ws')
    await model.refreshDir('/ws')
    await model.expand('/ws/docs')
    await model.expand('/ws/docs/deep')
    const rows = model.rows()
    expect(rows.map((r) => [r.path, r.depth])).toEqual([
      ['/ws/docs', 0],
      ['/ws/docs/deep', 1],
      ['/ws/docs/deep/x.md', 2],
      ['/ws/docs/g.md', 1],
      ['/ws/a.md', 0],
    ])
  })

  it('refresh merges: expanded state survives a reload', async () => {
    const mutable: Record<string, FsDirEntry[]> = JSON.parse(JSON.stringify(TREE))
    const model = createTreeModel(fakeLister(mutable), '/ws')
    await model.refreshDir('/ws')
    await model.expand('/ws/docs')
    // external change: a new file appears in docs/
    mutable['/ws/docs'].push({ name: 'new.md', path: '/ws/docs/new.md', isDir: false })
    await model.refreshForChangedPaths(['/ws/docs/new.md'])
    const paths = model.rows().map((r) => r.path)
    expect(paths).toContain('/ws/docs/new.md')
    expect(model.isExpanded('/ws/docs')).toBe(true)
  })

  it('refreshForChangedPaths touches only affected loaded dirs', async () => {
    const calls: string[] = []
    const model = createTreeModel(async (p) => {
      calls.push(p)
      return TREE[p] ?? []
    }, '/ws')
    await model.refreshDir('/ws')
    await model.expand('/ws/docs')
    calls.length = 0
    await model.refreshForChangedPaths(['/ws/docs/g.md'])
    expect(calls).toEqual(['/ws/docs'])
    // a change in an unloaded dir refreshes nothing
    calls.length = 0
    await model.refreshForChangedPaths(['/ws/unloaded/x.md'])
    expect(calls).toEqual([])
  })

  it('reset drops everything for a new workspace', async () => {
    const model = createTreeModel(fakeLister(TREE), '/ws')
    await model.refreshDir('/ws')
    model.reset('/other')
    expect(model.rows()).toEqual([])
    expect(model.root).toBe('/other')
  })
})

describe('computeRelativePath (Issue #305)', () => {
  it('computes clean relative paths for nested POSIX files and folders', () => {
    expect(computeRelativePath('/ws', '/ws/a.md')).toBe('a.md')
    expect(computeRelativePath('/ws', '/ws/docs')).toBe('docs')
    expect(computeRelativePath('/ws', '/ws/docs/deep/x.md')).toBe('docs/deep/x.md')
    expect(computeRelativePath('/ws/', '/ws/docs/sub/')).toBe('docs/sub')
    expect(computeRelativePath('/', '/etc/hosts')).toBe('etc/hosts')
  })

  it('handles Windows backslash separators, trailing slashes, and drive-letter casing', () => {
    expect(computeRelativePath('C:\\Users\\dev\\notes', 'C:\\Users\\dev\\notes\\docs\\a.md')).toBe(
      'docs/a.md',
    )
    expect(computeRelativePath('C:\\Users\\dev\\notes\\', 'c:\\Users\\dev\\notes\\docs\\')).toBe(
      'docs',
    )
    expect(computeRelativePath('C:\\', 'C:\\docs\\readme.md')).toBe('docs/readme.md')
  })

  it('prevents sibling-prefix false positives and falls back when target is outside or equal to root', () => {
    expect(computeRelativePath('/ws', '/ws')).toBe('/ws')
    expect(computeRelativePath('/ws/', '/ws')).toBe('/ws')
    expect(computeRelativePath('/ws', '/ws-other/a.md')).toBe('/ws-other/a.md')
    expect(computeRelativePath('/ws', '/outside/a.md')).toBe('/outside/a.md')
    expect(computeRelativePath('C:\\ws', 'C:\\ws2\\a.md')).toBe('C:\\ws2\\a.md')
    expect(computeRelativePath('', '/ws/a.md')).toBe('/ws/a.md')
  })
})

describe('clampContextMenuPosition (Issue #305)', () => {
  it('keeps coordinates inside viewport bounds with margin', () => {
    expect(clampContextMenuPosition(100, 120, 160, 72, 1200, 800)).toEqual({ left: 100, top: 120 })
    expect(clampContextMenuPosition(1180, 790, 160, 72, 1200, 800)).toEqual({
      left: 1032,
      top: 720,
    })
    expect(clampContextMenuPosition(-20, 0, 160, 72, 1200, 800)).toEqual({ left: 8, top: 8 })
  })
})
