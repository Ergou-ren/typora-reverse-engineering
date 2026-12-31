// Settings store: mirrors Rust settings.json, live-updates on the
// `settings-changed` event (emitted to all windows, so edits in the
// preferences window apply without a restart). Pure resolution helpers are
// exported for tests.

import { useSyncExternalStore } from 'react'
import { platform } from '../platform'

export type ThemePalette = 'warm' | 'pure'
export type CodeBlockTheme = 'follow' | 'dark'
export type DailyNotesFormat = 'YYYY-MM-DD' | 'YYYY/MM/YYYY-MM-DD' | 'YYYY/YYYY-MM-DD'
export type EpubPaperTone = 'default' | 'ivory' | 'warm' | 'sage'
export const EPUB_PAPER_TONES: readonly EpubPaperTone[] = ['default', 'ivory', 'warm', 'sage']
export type TerminalSurfaceTone = 'default' | 'mist' | 'slate'
export const TERMINAL_SURFACE_TONES: readonly TerminalSurfaceTone[] = ['default', 'mist', 'slate']
export type AgentDefaultTarget = 'lastActive' | 'antigravity' | 'codex'
export const AGENT_DEFAULT_TARGETS: readonly AgentDefaultTarget[] = [
  'lastActive',
  'antigravity',
  'codex',
]

export interface Settings {
  language: 'system' | 'zh' | 'en'
  theme: 'system' | 'light' | 'dark'
  'theme.palette': ThemePalette
  'shelf.displayMode': 'autoHide' | 'float' | 'floatAvoid'
  'shelf.hoverEffect': 'dock' | 'fan' | 'pull'
  'motion.swap': 'morph' | 'stage' | 'flip' | 'fade' | 'none'
  'motion.slow': boolean
  'export.keepRawHtml': boolean
  'editor.focusParagraph': boolean
  'editor.typewriterMode': boolean
  'editor.fontSize': '12' | '13' | '14' | '15' | '16' | '17' | '18' | '20'
  'editor.lineWidth': 'narrow' | 'standard' | 'wide' | 'full'
  'editor.tabSize': '2' | '4' | '8' | 'tab'
  'editor.codeBlockTheme': CodeBlockTheme
  'dailyNotes.folder': string
  'dailyNotes.format': DailyNotesFormat
  'epub.paperTone': EpubPaperTone
  'terminal.surfaceTone': TerminalSurfaceTone
  'agent.defaultTarget': AgentDefaultTarget
}

export const DEFAULT_SETTINGS: Settings = {
  language: 'system',
  theme: 'light',
  'theme.palette': 'pure',
  'shelf.displayMode': 'autoHide',
  'shelf.hoverEffect': 'dock',
  'motion.swap': 'stage',
  'motion.slow': false,
  'export.keepRawHtml': false,
  'editor.focusParagraph': false,
  'editor.typewriterMode': false,
  'editor.fontSize': '14',
  'editor.lineWidth': 'standard',
  'editor.tabSize': 'tab',
  'editor.codeBlockTheme': 'follow',
  'dailyNotes.folder': 'daily',
  'dailyNotes.format': 'YYYY-MM-DD',
  'epub.paperTone': 'default',
  'terminal.surfaceTone': 'default',
  'agent.defaultTarget': 'lastActive',
}

/**
 * Mirrors Rust `settings::is_valid_daily_notes_folder` (ADR 0017 §2.4):
 * allows empty string (workspace root) or relative POSIX subdirectory without
 * traversal segments, drive prefixes, backslashes, or control characters.
 */
export function isValidDailyNotesFolder(raw: string): boolean {
  if (raw.length === 0) return true
  if (raw.length > 128) return false
  if (raw.startsWith('/') || raw.endsWith('/')) return false
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || raw[i] === '\\' || raw[i] === ':') {
      return false
    }
  }
  for (const seg of raw.split('/')) {
    if (seg.length === 0 || seg === '.' || seg === '..' || seg.trim() !== seg) {
      return false
    }
  }
  return true
}

let current: Settings = { ...DEFAULT_SETTINGS }
const listeners = new Set<() => void>()
let started = false

function emit(): void {
  for (const cb of listeners) cb()
}

export function getSettings(): Settings {
  return current
}

/** Validates+merges a raw object over defaults (mirrors Rust sanitize). */
export function sanitizeSettings(raw: unknown): Settings {
  const out = { ...DEFAULT_SETTINGS }
  if (!raw || typeof raw !== 'object') return out
  const r = raw as Record<string, unknown>
  const enums: Record<string, string[]> = {
    language: ['system', 'zh', 'en'],
    theme: ['system', 'light', 'dark'],
    'theme.palette': ['warm', 'pure'],
    'shelf.displayMode': ['autoHide', 'float', 'floatAvoid'],
    'shelf.hoverEffect': ['dock', 'fan', 'pull'],
    'motion.swap': ['morph', 'stage', 'flip', 'fade', 'none'],
    'editor.fontSize': ['12', '13', '14', '15', '16', '17', '18', '20'],
    'editor.lineWidth': ['narrow', 'standard', 'wide', 'full'],
    'editor.tabSize': ['2', '4', '8', 'tab'],
    'editor.codeBlockTheme': ['follow', 'dark'],
    'dailyNotes.format': ['YYYY-MM-DD', 'YYYY/MM/YYYY-MM-DD', 'YYYY/YYYY-MM-DD'],
    'epub.paperTone': ['default', 'ivory', 'warm', 'sage'],
    'terminal.surfaceTone': ['default', 'mist', 'slate'],
    'agent.defaultTarget': ['lastActive', 'antigravity', 'codex'],
  }
  for (const [key, allowed] of Object.entries(enums)) {
    const v = r[key]
    if (typeof v === 'string' && allowed.includes(v)) {
      ;(out as Record<string, unknown>)[key] = v
    }
  }
  if (
    typeof r['dailyNotes.folder'] === 'string' &&
    isValidDailyNotesFolder(r['dailyNotes.folder'])
  ) {
    out['dailyNotes.folder'] = r['dailyNotes.folder']
  }
  if (typeof r['motion.slow'] === 'boolean') out['motion.slow'] = r['motion.slow']
  if (typeof r['export.keepRawHtml'] === 'boolean') {
    out['export.keepRawHtml'] = r['export.keepRawHtml']
  }
  if (typeof r['editor.focusParagraph'] === 'boolean') {
    out['editor.focusParagraph'] = r['editor.focusParagraph']
  }
  if (typeof r['editor.typewriterMode'] === 'boolean') {
    out['editor.typewriterMode'] = r['editor.typewriterMode']
  }
  return out
}

function applyRaw(raw: unknown): void {
  current = sanitizeSettings(raw)
  emit()
}

/** Starts the store: loads settings.json and subscribes to changes.
 * Idempotent. In the browser platform (tests/dev) this is a no-op beyond
 * defaults — callers may inject with `applyRaw` via `__setSettingsForTest`. */
export async function startSettings(): Promise<void> {
  if (started) return
  started = true
  try {
    const raw = await platform.settingsGet()
    applyRaw(JSON.parse(raw))
  } catch {
    // browser platform or missing backend — defaults apply
  }
  platform.onAppEvent('settings-changed', (payload) => applyRaw(payload))
}

/** For tests: replaces the current settings and notifies. */
export function __setSettingsForTest(patch: Partial<Settings>): void {
  current = { ...DEFAULT_SETTINGS, ...patch }
  emit()
}

/** Merges a patch into settings.json via Rust; the echoed settings-changed
 * event updates every window. Returns the validated result. */
export async function setSettings(patch: Partial<Settings>): Promise<Settings> {
  if (platform.kind === 'browser') {
    current = sanitizeSettings({ ...current, ...patch })
    emit()
    return current
  }
  const raw = await platform.settingsSet(JSON.stringify(patch))
  const parsed = sanitizeSettings(JSON.parse(raw))
  // apply immediately in this window too (the event also arrives, dedupe ok)
  current = parsed
  emit()
  return parsed
}

export function subscribeSettings(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribeSettings, getSettings)
}

// ---------- theme resolution ----------

export type ResolvedTheme = 'light' | 'dark'

export function resolveTheme(setting: Settings['theme'], prefersDark: boolean): ResolvedTheme {
  if (setting === 'dark') return 'dark'
  if (setting === 'light') return 'light'
  return prefersDark ? 'dark' : 'light'
}

/** Applies the active color palette (`warm` or `pure`) to the document root. */
export function applyPaletteToDocument(palette: ThemePalette, doc: Document = document): void {
  doc.documentElement.dataset.palette = palette
}

/** Applies the fenced code block theme (`follow` or `dark`) to the document root (Issue #280). */
export function applyCodeBlockThemeToDocument(
  codeTheme: CodeBlockTheme,
  doc: Document = document,
): void {
  doc.documentElement.dataset.codeTheme = codeTheme
}

/** Applies the EPUB reader paper tone (`default` | `ivory` | `warm` | `sage`) to the document root (Issue #292). */
export function applyEpubPaperToneToDocument(
  paperTone: EpubPaperTone,
  doc: Document = document,
): void {
  doc.documentElement.dataset.epubTone = paperTone
}

/** Applies the terminal card surface tone (`default` | `mist` | `slate`) to the document root (Issue #301). */
export function applyTerminalSurfaceToneToDocument(
  surfaceTone: TerminalSurfaceTone,
  doc: Document = document,
): void {
  doc.documentElement.dataset.termTone = surfaceTone
}

/** Applies the resolved theme to the document root and keeps following
 * prefers-color-scheme while the setting is `system`. When `palette` is
 * provided, updates `data-palette` in the same pass. Returns an
 * unsubscribe. */
export function applyThemeToDocument(
  setting: Settings['theme'],
  doc: Document = document,
  mq: MediaQueryList | null = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null,
  onResolvedChange?: (resolved: ResolvedTheme) => void,
  palette?: ThemePalette,
): () => void {
  if (palette) applyPaletteToDocument(palette, doc)
  let last: ResolvedTheme | null = null
  const apply = () => {
    const resolved = resolveTheme(setting, mq?.matches ?? false)
    doc.documentElement.dataset.theme = resolved
    if (last !== null && resolved !== last) onResolvedChange?.(resolved)
    last = resolved
  }
  apply()
  const onChange = () => apply()
  mq?.addEventListener?.('change', onChange)
  return () => mq?.removeEventListener?.('change', onChange)
}

// ---------- editor typography (Issue #67) ----------

const EDITOR_LINE_WIDTH_MAP: Record<Settings['editor.lineWidth'], string> = {
  narrow: '620px',
  standard: '720px',
  wide: '880px',
  full: '100%',
}

export function resolveEditorFontSize(setting: Settings['editor.fontSize']): string {
  return `${setting}px`
}

export function resolveEditorLineWidth(setting: Settings['editor.lineWidth']): string {
  return EDITOR_LINE_WIDTH_MAP[setting] ?? EDITOR_LINE_WIDTH_MAP.standard
}

export function resolveEditorTabSize(setting: Settings['editor.tabSize']): 2 | 4 | 8 {
  if (setting === '4' || setting === 'tab') return 4
  if (setting === '8') return 8
  return 2
}

/** Applies the editor font size and measure (max line width) CSS custom
 * properties onto the document root so all open Markdown editors update live
 * without remounting or per-keystroke overhead. */
export function applyTypographyToDocument(
  settings: Pick<Settings, 'editor.fontSize' | 'editor.lineWidth'>,
  doc: Document = document,
): void {
  doc.documentElement.style.setProperty(
    '--editor-font-size',
    resolveEditorFontSize(settings['editor.fontSize']),
  )
  doc.documentElement.style.setProperty(
    '--editor-line-width',
    resolveEditorLineWidth(settings['editor.lineWidth']),
  )
}

// ---------- motion ----------

/** §9: prefers-reduced-motion forces `none`; slow motion triples durations. */
export function effectiveSwap(
  setting: Settings['motion.swap'],
  prefersReduced: boolean,
): Settings['motion.swap'] {
  return prefersReduced ? 'none' : setting
}

export function motionScale(slow: boolean): 1 | 3 {
  return slow ? 3 : 1
}

/** Layout-animation durations per swap choice (§9.1 related table), ms at
 * scale 1: [rearrange, openIn, closeOut, thumbMove]. */
export function layoutDurations(swap: Settings['motion.swap']): {
  rearrange: number
  openIn: number
  closeOut: number
  thumbMove: number
} {
  return {
    rearrange: swap === 'fade' ? 220 : 340,
    openIn: swap === 'fade' ? 200 : 300,
    closeOut: 200,
    thumbMove: 300,
  }
}
