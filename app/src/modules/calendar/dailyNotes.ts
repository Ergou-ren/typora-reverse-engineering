// Daily Notes service (ADR 0017 §2.4, Issue #180).
// Pure path/date resolution + safe open-or-create within the authorized workspace.
import { t } from '../../i18n'
import type { Platform, PlatformOS } from '../../platform/types'
import { getSettings, isValidDailyNotesFolder, type DailyNotesFormat } from '../../settings/store'
import type { CardManager } from '../../shell/cardManager'
import type { CardInstance } from '../../shell/types'
import type { NotifyFn } from '../../shell/uiStore'
import { getWorkspaceFiles, scheduleWorkspaceFilesRefresh } from '../../shell/workspaceFiles'
import {
  getIndexedFiles,
  normalizePathKey,
  pathOverlayKey,
  refreshWorkspaceIndexFile,
} from '../../shell/workspaceIndex'

export interface ParsedDateKey {
  year: number
  month: number // 1..12
  day: number // 1..31
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1) return false
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const maxDay =
    month === 2
      ? isLeap
        ? 29
        : 28
      : month === 4 || month === 6 || month === 9 || month === 11
        ? 30
        : 31
  return day <= maxDay
}

export function formatDateKey(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, '0')
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function todayDateKey(now: Date = new Date()): string {
  return formatDateKey(now)
}

export function parseDateKey(key: string): ParsedDateKey | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (!isValidCalendarDate(year, month, day)) return null
  return { year, month, day }
}

/** Formats the workspace-relative POSIX path for a daily note (e.g. `daily/2026-12-23.md`). */
export function resolveDailyNoteRelPath(
  dateKey: string,
  folder: string,
  format: DailyNotesFormat,
): string | null {
  const parsed = parseDateKey(dateKey)
  if (!parsed) return null
  if (!isValidDailyNotesFolder(folder)) return null
  const yyyy = String(parsed.year).padStart(4, '0')
  const mm = String(parsed.month).padStart(2, '0')
  const dd = String(parsed.day).padStart(2, '0')
  const stem = `${yyyy}-${mm}-${dd}`
  let fileRel: string
  switch (format) {
    case 'YYYY-MM-DD':
      fileRel = `${stem}.md`
      break
    case 'YYYY/MM/YYYY-MM-DD':
      fileRel = `${yyyy}/${mm}/${stem}.md`
      break
    case 'YYYY/YYYY-MM-DD':
      fileRel = `${yyyy}/${stem}.md`
      break
    default:
      return null
  }
  const rel = folder ? `${folder}/${fileRel}` : fileRel
  // Secondary traversal guard
  if (
    rel.startsWith('/') ||
    rel.includes('\\') ||
    rel.includes(':') ||
    rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')
  ) {
    return null
  }
  return rel
}

/** Resolves the normalized absolute & relative path for a daily note inside `workspaceRoot`. */
export function resolveDailyNotePath(
  workspaceRoot: string | null,
  dateKey: string,
  opts?: { folder?: string; format?: DailyNotesFormat; os?: PlatformOS },
): { absPath: string; relPath: string } | null {
  if (!workspaceRoot) return null
  const settings = getSettings()
  const folder = opts?.folder ?? settings['dailyNotes.folder']
  const format = opts?.format ?? settings['dailyNotes.format']
  const os = opts?.os ?? 'mac'
  const relPath = resolveDailyNoteRelPath(dateKey, folder, format)
  if (!relPath) return null

  const rootNorm = normalizePathKey(workspaceRoot).replace(/\/+$/, '')
  if (!rootNorm) return null
  const joinedKey = normalizePathKey(`${rootNorm}/${relPath}`)
  const expectedPrefix = `${rootNorm}/`
  const contained =
    os === 'windows'
      ? joinedKey.toLowerCase().startsWith(expectedPrefix.toLowerCase())
      : joinedKey.startsWith(expectedPrefix)
  if (!contained) return null
  return { absPath: joinedKey, relPath }
}

export function dailyNoteInitialContent(dateKey: string): string {
  return `# ${dateKey}\n\n`
}

/** Extracts `dateKey -> absPath` for all files matching the configured daily notes folder & format. */
export function findExistingDailyNoteDates(
  files: ReadonlyArray<{ relPath: string; path: string }>,
  folder: string,
  format: DailyNotesFormat,
): Map<string, string> {
  const result = new Map<string, string>()
  if (!isValidDailyNotesFolder(folder)) return result
  const prefix = folder ? `${folder.toLowerCase()}/` : ''
  const matcher =
    format === 'YYYY/MM/YYYY-MM-DD'
      ? /^(\d{4})\/(\d{2})\/(\d{4}-\d{2}-\d{2})\.(?:md|markdown)$/i
      : format === 'YYYY/YYYY-MM-DD'
        ? /^(\d{4})\/(\d{4}-\d{2}-\d{2})\.(?:md|markdown)$/i
        : /^(\d{4}-\d{2}-\d{2})\.(?:md|markdown)$/i

  for (const file of files) {
    const relNorm = file.relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    const relLower = relNorm.toLowerCase()
    if (prefix && !relLower.startsWith(prefix)) continue
    const rest = prefix ? relNorm.slice(prefix.length) : relNorm
    const m = matcher.exec(rest)
    if (!m) continue
    let dateKey: string
    if (format === 'YYYY/MM/YYYY-MM-DD') {
      const [yyyy, mm, full] = [m[1], m[2], m[3]]
      if (!full.startsWith(`${yyyy}-${mm}-`)) continue
      dateKey = full
    } else if (format === 'YYYY/YYYY-MM-DD') {
      const [yyyy, full] = [m[1], m[2]]
      if (!full.startsWith(`${yyyy}-`)) continue
      dateKey = full
    } else {
      dateKey = m[1]
    }
    if (!parseDateKey(dateKey)) continue
    if (!result.has(dateKey)) {
      result.set(dateKey, normalizePathKey(file.path))
    }
  }
  return result
}

/** Collects known daily notes across both workspace file list and SQLite/Live Overlay index. */
export function collectDailyNotesMap(
  folder: string = getSettings()['dailyNotes.folder'],
  format: DailyNotesFormat = getSettings()['dailyNotes.format'],
): Map<string, string> {
  const combined: { relPath: string; path: string }[] = []
  const seen = new Set<string>()
  for (const f of getIndexedFiles()) {
    const k = pathOverlayKey(f.path)
    if (!seen.has(k)) {
      seen.add(k)
      combined.push({ relPath: f.relPath, path: f.path })
    }
  }
  for (const f of getWorkspaceFiles()) {
    const k = pathOverlayKey(f.path)
    if (!seen.has(k)) {
      seen.add(k)
      combined.push({ relPath: f.relPath, path: f.path })
    }
  }
  return findExistingDailyNoteDates(combined, folder, format)
}

export interface OpenDailyNoteDeps {
  workspaceRoot: string | null
  platform: Platform
  manager: CardManager
  notify: NotifyFn
  folder?: string
  format?: DailyNotesFormat
}

/** Opens an existing daily note or creates it with `# YYYY-MM-DD\n\n` inside the workspace. */
export async function openOrCreateDailyNote(
  dateKey: string,
  deps: OpenDailyNoteDeps,
): Promise<CardInstance | null> {
  if (!deps.workspaceRoot) {
    deps.notify('info', t('dailyNotes.openFolderFirst'))
    return null
  }
  const resolved = resolveDailyNotePath(deps.workspaceRoot, dateKey, {
    folder: deps.folder,
    format: deps.format,
    os: deps.platform.os,
  })
  if (!resolved) {
    deps.notify('warning', t('dailyNotes.invalidConfig'))
    return null
  }
  const targetKey = pathOverlayKey(resolved.absPath, deps.platform.os)

  // Already open in workbench? Focus/swap in immediately without touching disk.
  const openCard = deps.manager.cards.find((c) => {
    const p = c.path()
    return p !== null && pathOverlayKey(p, deps.platform.os) === targetKey
  })
  if (openCard) {
    return deps.manager.open(openCard.path()!)
  }

  // Verify workspace path grant before touching disk.
  let granted = false
  try {
    granted = await deps.platform.isPathGranted(resolved.absPath)
  } catch {
    granted = false
  }
  if (!granted) {
    deps.notify('warning', t('dailyNotes.unauthorized'))
    return null
  }

  // Atomically create ONLY when the file does not yet exist (`O_CREAT | O_EXCL`
  // / `CREATE_NEW`). Any pre-existing or concurrently-created file — including
  // UTF-16 or otherwise unreadable files — returns `false` without altering a
  // single byte on disk (Issue #242).
  let created = false
  try {
    created = await deps.platform.createTextFileIfAbsent(
      resolved.absPath,
      dailyNoteInitialContent(dateKey),
    )
  } catch (e) {
    deps.notify(
      'error',
      t('dailyNotes.createFailed', { error: e instanceof Error ? e.message : String(e) }),
    )
    return null
  }

  if (created) {
    scheduleWorkspaceFilesRefresh()
    if (typeof deps.platform.mdIndexRefreshFile === 'function') {
      void refreshWorkspaceIndexFile(deps.workspaceRoot, resolved.absPath, deps.platform)
    }
    return deps.manager.open(resolved.absPath)
  }

  // File already existed (or appeared concurrently): verify UTF-8 readability
  // before opening so decode / I/O errors surface a clear notice while keeping
  // original bytes untouched.
  try {
    await deps.platform.readTextFile(resolved.absPath)
  } catch (e) {
    deps.notify(
      'error',
      t('dailyNotes.readFailed', { error: e instanceof Error ? e.message : String(e) }),
    )
    return null
  }

  return deps.manager.open(resolved.absPath)
}
