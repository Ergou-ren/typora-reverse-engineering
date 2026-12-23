import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserPlatform } from '../../platform/browser'
import type { Platform } from '../../platform/types'
import { __setSettingsForTest } from '../../settings/store'
import type { CardManager } from '../../shell/cardManager'
import type { CardInstance } from '../../shell/types'
import {
  dailyNoteInitialContent,
  findExistingDailyNoteDates,
  openOrCreateDailyNote,
  parseDateKey,
  resolveDailyNotePath,
  resolveDailyNoteRelPath,
} from './dailyNotes'

describe('dailyNotes pure path resolution & matching', () => {
  beforeEach(() => {
    __setSettingsForTest({ 'dailyNotes.folder': 'daily', 'dailyNotes.format': 'YYYY-MM-DD' })
  })

  afterEach(() => {
    __setSettingsForTest({})
  })

  it('validates Gregorian date keys including leap years', () => {
    expect(parseDateKey('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 })
    expect(parseDateKey('2025-02-29')).toBeNull()
    expect(parseDateKey('2026-13-01')).toBeNull()
    expect(parseDateKey('2026-02-30')).toBeNull()
  })

  it('generates relative and absolute paths for empty, default, and nested folders across all formats', () => {
    expect(resolveDailyNoteRelPath('2026-12-23', '', 'YYYY-MM-DD')).toBe('2026-12-23.md')
    expect(resolveDailyNoteRelPath('2026-12-23', 'daily', 'YYYY-MM-DD')).toBe('daily/2026-12-23.md')
    expect(resolveDailyNoteRelPath('2026-12-23', 'journal/work', 'YYYY/MM/YYYY-MM-DD')).toBe(
      'journal/work/2026/12/2026-12-23.md',
    )
    expect(resolveDailyNoteRelPath('2026-12-23', 'daily', 'YYYY/YYYY-MM-DD')).toBe(
      'daily/2026/2026-12-23.md',
    )

    expect(
      resolveDailyNotePath('/ws', '2026-12-23', {
        folder: 'daily',
        format: 'YYYY/MM/YYYY-MM-DD',
      }),
    ).toEqual({
      absPath: '/ws/daily/2026/12/2026-12-23.md',
      relPath: 'daily/2026/12/2026-12-23.md',
    })
  })

  it('rejects traversal, absolute, and drive-prefixed dailyNotes.folder values', () => {
    expect(resolveDailyNoteRelPath('2026-12-23', '../escape', 'YYYY-MM-DD')).toBeNull()
    expect(resolveDailyNoteRelPath('2026-12-23', 'daily/../outside', 'YYYY-MM-DD')).toBeNull()
    expect(resolveDailyNoteRelPath('2026-12-23', '/etc/daily', 'YYYY-MM-DD')).toBeNull()
    expect(resolveDailyNoteRelPath('2026-12-23', 'C:/daily', 'YYYY-MM-DD')).toBeNull()
    expect(resolveDailyNoteRelPath('2026-12-23', 'daily\\sub', 'YYYY-MM-DD')).toBeNull()
    expect(resolveDailyNotePath('/ws', '2026-12-23', { folder: '../escape' })).toBeNull()
    expect(resolveDailyNotePath(null, '2026-12-23')).toBeNull()
  })

  it('matches existing daily note files by configured folder and format', () => {
    const files = [
      { relPath: 'daily/2026-12-22.md', path: '/ws/daily/2026-12-22.md' },
      { relPath: 'daily/2026/12/2026-12-23.md', path: '/ws/daily/2026/12/2026-12-23.md' },
      { relPath: 'daily/2026/11/2026-12-24.md', path: '/ws/daily/2026/11/2026-12-24.md' }, // mismatched folder month
      { relPath: 'notes/2026-12-25.md', path: '/ws/notes/2026-12-25.md' },
    ]
    const flat = findExistingDailyNoteDates(files, 'daily', 'YYYY-MM-DD')
    expect(Array.from(flat.entries())).toEqual([['2026-12-22', '/ws/daily/2026-12-22.md']])

    const nested = findExistingDailyNoteDates(files, 'daily', 'YYYY/MM/YYYY-MM-DD')
    expect(Array.from(nested.entries())).toEqual([
      ['2026-12-23', '/ws/daily/2026/12/2026-12-23.md'],
    ])
  })
})

describe('openOrCreateDailyNote', () => {
  it('notifies politely when no workspace folder is open', async () => {
    const notify = vi.fn()
    const fakeManager = { cards: [], open: vi.fn() } as unknown as CardManager
    const res = await openOrCreateDailyNote('2026-12-23', {
      workspaceRoot: null,
      platform: browserPlatform,
      manager: fakeManager,
      notify,
    })
    expect(res).toBeNull()
    expect(notify).toHaveBeenCalledWith('info', expect.any(String))
  })

  it('creates missing daily note with # YYYY-MM-DD heading and opens it without overwriting existing notes', async () => {
    const disk = new Map<string, string>()
    const writeTextFile = vi.fn(async (p: string, text: string) => {
      disk.set(p, text)
    })
    const readTextFile = vi.fn(async (p: string) => {
      const v = disk.get(p)
      if (v === undefined) throw new Error('ENOENT')
      return v
    })
    const plat: Platform = {
      ...browserPlatform,
      os: 'mac',
      isPathGranted: vi.fn(async () => true),
      readTextFile,
      writeTextFile,
      mdIndexRefreshFile: vi.fn(async () => true),
    }
    const openedCard = { kind: 'markdown', path: () => '/ws/daily/2026-12-23.md' } as CardInstance
    const openSpy = vi.fn(async () => openedCard)
    const manager = { cards: [], open: openSpy } as unknown as CardManager
    const notify = vi.fn()

    // First call creates the file
    const first = await openOrCreateDailyNote('2026-12-23', {
      workspaceRoot: '/ws',
      platform: plat,
      manager,
      notify,
      folder: 'daily',
      format: 'YYYY-MM-DD',
    })
    expect(first).toBe(openedCard)
    expect(writeTextFile).toHaveBeenCalledWith(
      '/ws/daily/2026-12-23.md',
      dailyNoteInitialContent('2026-12-23'),
    )
    expect(openSpy).toHaveBeenCalledWith('/ws/daily/2026-12-23.md')

    // Second call sees existing file on disk -> opens without overwriting!
    disk.set('/ws/daily/2026-12-23.md', '# 2026-12-23\n\nExisting user writing.')
    writeTextFile.mockClear()
    await openOrCreateDailyNote('2026-12-23', {
      workspaceRoot: '/ws',
      platform: plat,
      manager,
      notify,
      folder: 'daily',
      format: 'YYYY-MM-DD',
    })
    expect(writeTextFile).not.toHaveBeenCalled()
    expect(disk.get('/ws/daily/2026-12-23.md')).toContain('Existing user writing.')
  })
})
