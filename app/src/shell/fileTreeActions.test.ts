import { describe, expect, it, afterEach } from 'vitest'
import { parseMindMapDocument } from '../modules/mindmap/model'
import { parseExcalidrawScene } from '../modules/drawing/scene'
import {
  buildStarterContent,
  clearTreeClipboard,
  computeMenuPosition,
  computeStemSelectionRange,
  computeSubmenuPosition,
  defaultNameForNewEntry,
  ensureExtensionForNewFile,
  getTreeClipboard,
  isPathAffectedByTarget,
  joinTreePath,
  parentDirOf,
  remapPathAfterRename,
  setTreeClipboard,
  subscribeTreeClipboard,
  validateEntryName,
} from './fileTreeActions'

describe('fileTreeActions pure helpers (Issue #316)', () => {
  afterEach(() => {
    clearTreeClipboard()
  })

  it('generates valid canonical starter payloads for .md, .mindmap, .excalidraw, and .csv', () => {
    const md = buildStarterContent('markdown', 'Architecture.md')
    expect(md).toBe('# Architecture\n\n')

    const mmRaw = buildStarterContent('mindmap', 'Product Map.mindmap')
    const mmParsed = parseMindMapDocument(mmRaw)
    expect(mmParsed.ok).toBe(true)
    if (mmParsed.ok) {
      expect(mmParsed.doc.version).toBe(1)
      expect(mmParsed.doc.root.text).toBe('Product Map')
      expect(mmParsed.doc.root.children).toEqual([])
    }

    const exRaw = buildStarterContent('excalidraw', 'System.excalidraw')
    const exParsed = parseExcalidrawScene(exRaw)
    expect(exParsed.ok).toBe(true)
    if (exParsed.ok) {
      expect(exParsed.scene.type).toBe('excalidraw')
      expect(exParsed.scene.version).toBe(2)
      expect(exParsed.scene.elements).toEqual([])
    }

    const csv = buildStarterContent('csv', 'Metrics.csv')
    expect(csv.split('\n')[0]).toBe('Column 1,Column 2,Column 3')
  })

  it('validates entry names, enforces extensions, and selects filename stem excluding extension', () => {
    expect(validateEntryName('  guide.md  ')).toEqual({ ok: true, name: 'guide.md' })
    expect(validateEntryName('')).toEqual({ ok: false, error: 'empty' })
    expect(validateEntryName('   ')).toEqual({ ok: false, error: 'empty' })
    expect(validateEntryName('.')).toEqual({ ok: false, error: 'dots' })
    expect(validateEntryName('..')).toEqual({ ok: false, error: 'dots' })
    expect(validateEntryName('a/b.md')).toEqual({ ok: false, error: 'separator' })
    expect(validateEntryName('a\\b.md')).toEqual({ ok: false, error: 'separator' })
    expect(validateEntryName('bad:name.md')).toEqual({ ok: false, error: 'illegalChars' })

    expect(computeStemSelectionRange('架构设计.md', false)).toEqual([0, 4])
    expect(computeStemSelectionRange('archive.tar.gz', false)).toEqual([0, 11])
    expect(computeStemSelectionRange('README', false)).toEqual([0, 6])
    expect(computeStemSelectionRange('.gitignore', false)).toEqual([0, 10])
    expect(computeStemSelectionRange('docs.v2', true)).toEqual([0, 7])

    expect(ensureExtensionForNewFile('markdown', 'Note')).toBe('Note.md')
    expect(ensureExtensionForNewFile('markdown', 'Note.markdown')).toBe('Note.markdown')
    expect(ensureExtensionForNewFile('mindmap', 'Plan')).toBe('Plan.mindmap')
    expect(ensureExtensionForNewFile('excalidraw', 'Flow')).toBe('Flow.excalidraw')
    expect(ensureExtensionForNewFile('csv', 'Data')).toBe('Data.csv')
    expect(
      defaultNameForNewEntry('folder', { untitled: 'Untitled', newFolder: 'New Folder' }),
    ).toBe('New Folder')
  })

  it('remaps open card paths accurately on file & folder rename without sibling-prefix bugs', () => {
    expect(remapPathAfterRename('/ws/a.md', '/ws/a.md', '/ws/b.md', false, 'mac')).toBe('/ws/b.md')
    expect(remapPathAfterRename('/ws/other.md', '/ws/a.md', '/ws/b.md', false, 'mac')).toBeNull()

    // Folder rename remaps descendants, ignores sibling prefix `/ws/docs-2`
    expect(
      remapPathAfterRename('/ws/docs/sub/spec.md', '/ws/docs', '/ws/guides', true, 'mac'),
    ).toBe('/ws/guides/sub/spec.md')
    expect(
      remapPathAfterRename('/ws/docs-2/spec.md', '/ws/docs', '/ws/guides', true, 'mac'),
    ).toBeNull()

    expect(isPathAffectedByTarget('/ws/docs/a.md', '/ws/docs', true, 'mac')).toBe(true)
    expect(isPathAffectedByTarget('/ws/docs-other/a.md', '/ws/docs', true, 'mac')).toBe(false)
    expect(joinTreePath('/ws/docs', 'a.md', 'mac')).toBe('/ws/docs/a.md')
    expect(parentDirOf('/ws/docs/a.md', 'mac')).toBe('/ws/docs')
  })

  it('clamps primary menu and flips cascading submenu left near right viewport edge', () => {
    expect(
      computeMenuPosition(
        { x: 1200, y: 760 },
        { width: 220, height: 300 },
        { width: 1280, height: 800 },
      ),
    ).toEqual({ left: 1052, top: 492 })

    const normalSub = computeSubmenuPosition(
      { left: 120, top: 100, right: 320, bottom: 128, width: 200, height: 28 },
      { width: 220, height: 200 },
      { width: 1280, height: 800 },
    )
    expect(normalSub.flippedLeft).toBe(false)
    expect(normalSub.left).toBe(316)

    const flippedSub = computeSubmenuPosition(
      { left: 1040, top: 700, right: 1240, bottom: 728, width: 200, height: 28 },
      { width: 220, height: 200 },
      { width: 1280, height: 800 },
    )
    expect(flippedSub.flippedLeft).toBe(true)
    expect(flippedSub.left).toBe(824)
    expect(flippedSub.top).toBe(592)
  })

  it('tracks tree clipboard updates and notifies subscribers', () => {
    let calls = 0
    const unsub = subscribeTreeClipboard(() => {
      calls += 1
    })
    expect(getTreeClipboard()).toBeNull()
    setTreeClipboard({ path: '/ws/a.md', name: 'a.md', isDir: false })
    expect(getTreeClipboard()).toEqual({ path: '/ws/a.md', name: 'a.md', isDir: false })
    clearTreeClipboard()
    expect(getTreeClipboard()).toBeNull()
    expect(calls).toBe(2)
    unsub()
  })
})
