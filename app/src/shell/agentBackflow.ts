// Shared Agent Reply Backflow & Workspace `file:line` Jump Helpers (Issue #341).
// Used by both `AntigravityPanel` and `CodexPanel` without duplicating parsing,
// path-traversal defenses, or CodeMirror 6 transaction logic.
//
// Security invariants:
// - Zero `innerHTML` / `dangerouslySetInnerHTML` (pure data tokenization).
// - Rejects `..`, absolute paths (`/etc/...`, `\\...`, `C:\...`), home paths (`~/...`),
//   URI schemes (`https://`, `http://`, `javascript:`, `file:`, `data:`), clock times (`14:30`),
//   and host:port patterns (`example.com:8080`, `localhost:3000`).
// - Direct writes only target `manager.focused` when `isMarkdownCard(manager.focused)`
//   via standard CodeMirror 6 transactions (`userEvent: 'input'`) so ⌘Z undo history
//   stays intact and no second text model is ever introduced.

import type { Platform, PlatformOS } from '../platform/types'
import { t } from '../i18n'
import type { CardManager } from './cardManager'
import { normalizePath } from './cardManager'
import { isMarkdownCard } from './markdownGuard'
import { notifyInfo, notifySuccess, notifyWarning } from './uiStore'

export interface WorkspaceFileLineRef {
  /** Exact matched text slice, e.g. `src/shell/shelf/Shelf.tsx:120` or `docs/adr/0025.md:18-46`. */
  raw: string
  /** Normalized workspace-relative POSIX path, e.g. `src/shell/shelf/Shelf.tsx`. */
  relPath: string
  /** 1-based start line number. */
  startLine: number
  /** Optional 1-based end line number (`>= startLine`). */
  endLine?: number
}

export type TextOrFileRefToken =
  { kind: 'text'; text: string } | { kind: 'fileref'; ref: WorkspaceFileLineRef }

export type FocusedMarkdownTargetState =
  | { kind: 'none' }
  | { kind: 'markdown-caret' }
  | { kind: 'markdown-selection'; from: number; to: number }

export interface BackflowWriteResult {
  ok: boolean
  reason?: 'no-markdown' | 'no-selection' | 'empty-text' | 'error'
}

const MAX_LINE_NUMBER = 1_000_000

/**
 * Common top-level domains that appear in `host:port` strings (e.g. `example.com:8080`)
 * and must NOT be mistaken for root-level files when there is no `/` path separator.
 */
const HOST_TLD_BLOCKLIST = new Set([
  'com',
  'org',
  'net',
  'edu',
  'gov',
  'mil',
  'int',
  'io',
  'dev',
  'app',
  'ai',
  'co',
  'cn',
  'uk',
  'de',
  'jp',
  'fr',
  'au',
  'ca',
  'us',
  'ru',
  'kr',
  'hk',
  'tw',
  'sg',
  'me',
  'info',
  'biz',
  'xyz',
  'site',
  'online',
  'cloud',
  'local',
  'localhost',
  'internal',
  'lan',
])

/** Known extensionless root filenames that may legitimately appear with `:line`. */
const KNOWN_EXTENSIONLESS_FILES = new Set([
  'Makefile',
  'Dockerfile',
  'Containerfile',
  'Justfile',
  'Procfile',
  'Gemfile',
  'Rakefile',
  'LICENSE',
  'README',
  'CHANGELOG',
])

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * Validates and normalizes a workspace-relative path.
 * Returns normalized POSIX relative path or `null` if unsafe / invalid.
 */
export function validateWorkspaceRelPath(rawPath: string): string | null {
  if (!rawPath || rawPath.length > 512) return null
  // Reject control chars, NUL bytes, angle brackets, quotes, wildcards, backslashes, schemes.
  if (hasControlChar(rawPath) || /[<>:"'|?*\\]/.test(rawPath)) return null
  if (rawPath.includes('://')) return null
  if (rawPath.startsWith('/') || rawPath.startsWith('~')) return null
  // Reject Windows drive letters like `C:/foo` or `c:foo`.
  if (/^[a-zA-Z]:/.test(rawPath)) return null

  // Strip optional leading `./` segments while rejecting any `..` segment outright.
  const rawSegments = rawPath.split('/')
  const cleanSegments: string[] = []
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i]
    if (seg === '') {
      // Disallow empty segments (`//`, trailing `/`, leading `/`).
      return null
    }
    if (seg === '..') return null
    if (seg === '.') {
      // Allow leading `./` only; reject mid-path `a/./b` noise? Safe to normalize leading `./`.
      if (cleanSegments.length === 0) continue
      return null
    }
    cleanSegments.push(seg)
  }

  if (cleanSegments.length === 0) return null

  const fileName = cleanSegments[cleanSegments.length - 1]
  // Reject purely numeric filenames (e.g. `14` in `14:30`, `127.0.0.1` in `127.0.0.1:8080`).
  if (/^\d+(?:\.\d+)*$/.test(fileName)) return null

  const hasSlash = cleanSegments.length > 1
  const dotIdx = fileName.lastIndexOf('.')

  if (dotIdx > 0 && dotIdx < fileName.length - 1) {
    const ext = fileName.slice(dotIdx + 1)
    // File extensions must be ASCII alphanumerics (1–16 chars), e.g. md, tsx, rs, json, excalidraw.
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,15}$/.test(ext)) return null
    if (!hasSlash && HOST_TLD_BLOCKLIST.has(ext.toLowerCase())) {
      return null
    }
  } else if (dotIdx === 0 && fileName.length > 1) {
    // Dotfiles like `.gitignore:12`, `.github/workflows/ci.yml:5`, `.env:3`
    if (!/^\.[a-zA-Z0-9_.-]+$/.test(fileName)) return null
  } else {
    // Extensionless filename: allow only well-known filenames (e.g. `Makefile:10`, `dir/Dockerfile:5`).
    if (!KNOWN_EXTENSIONLESS_FILES.has(fileName)) return null
  }

  return cleanSegments.join('/')
}

/**
 * Parses a standalone string (such as inline code `` `src/App.tsx:42` `` or a matched token)
 * as a safe workspace `path:line` or `path:start-end` reference.
 * Returns `null` if the string does not match or fails path/line validation.
 */
export function parseWorkspaceFileRef(raw: string): WorkspaceFileLineRef | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 560) return null
  if (/^(?:https?|file|javascript|data|mailto|ftp|ssh|vscode):/i.test(trimmed)) {
    return null
  }

  // Match `<path>:<startLine>` or `<path>:<startLine>-<endLine>`
  // Optional `:col` is intentionally NOT required; keep strict `:line` or `:start-end`.
  const m = /^([^\s:]+):([1-9]\d{0,6})(?:-([1-9]\d{0,6}))?$/.exec(trimmed)
  if (!m) return null

  const [, pathPart, startRaw, endRaw] = m
  const relPath = validateWorkspaceRelPath(pathPart)
  if (!relPath) return null

  const startLine = Number.parseInt(startRaw, 10)
  if (!Number.isSafeInteger(startLine) || startLine < 1 || startLine > MAX_LINE_NUMBER) {
    return null
  }

  let endLine: number | undefined
  if (endRaw !== undefined) {
    const parsedEnd = Number.parseInt(endRaw, 10)
    if (!Number.isSafeInteger(parsedEnd) || parsedEnd < startLine || parsedEnd > MAX_LINE_NUMBER) {
      return null
    }
    endLine = parsedEnd
  }

  return {
    raw: trimmed,
    relPath,
    startLine,
    ...(endLine !== undefined ? { endLine } : {}),
  }
}

// Scanner regex:
// 1. Skip full URLs (`https://...`, `http://...`, `file://...`) and dangerous schemes
//    (`javascript:...`, `data:...`, `mailto:...`) first so no substring inside a URL
//    can ever be misinterpreted as a workspace file reference.
// 2. Skip obvious traversal / absolute / Windows-drive paths (`../...`, `/etc/...`, `C:\...`, `C:/...`, `~/...`)
//    so their tail segments (e.g. `etc/passwd:1` inside `../etc/passwd:1` or `/etc/passwd:1`)
//    are NEVER falsely extracted as valid relative paths!
// 3. Match candidate `path:line` / `path:start-end` tokens.
const FILE_REF_SCANNER_RE =
  /(?:https?|file|ftp|ssh|vscode):\/\/[^\s)\]}'"<>]+|(?:javascript|data|mailto):[^\s)\]}'"<>]+|(?:\.\.\/|[~]|[a-zA-Z]:[/\\]|\/)[A-Za-z0-9_.\-/\\\u4e00-\u9fff]+:[1-9]\d{0,6}(?:-[1-9]\d{0,6})?|(?:\.\/)?(?:[A-Za-z0-9_.\-\u4e00-\u9fff]+\/)*[A-Za-z0-9_.\-\u4e00-\u9fff]+:[1-9]\d{0,6}(?:-[1-9]\d{0,6})?/gi

/** Characters that cannot immediately precede a standalone file:line token in plain prose. */
const INVALID_PREFIX_CHAR_RE = /[A-Za-z0-9_./\\:@=-]/

/**
 * Splits a plain-text segment into alternating `'text'` and validated `'fileref'` tokens.
 * All rejected candidates (URLs, traversal paths, absolute paths, clock times, host:port)
 * remain intact as plain `'text'` tokens.
 */
export function tokenizeWorkspaceFileRefs(text: string): TextOrFileRefToken[] {
  if (!text || !text.includes(':')) {
    return text ? [{ kind: 'text', text }] : []
  }

  const tokens: TextOrFileRefToken[] = []
  let lastIndex = 0
  FILE_REF_SCANNER_RE.lastIndex = 0
  let match: RegExpExecArray | null

  const pushText = (chunk: string) => {
    if (!chunk) return
    const prev = tokens[tokens.length - 1]
    if (prev && prev.kind === 'text') {
      prev.text += chunk
    } else {
      tokens.push({ kind: 'text', text: chunk })
    }
  }

  while ((match = FILE_REF_SCANNER_RE.exec(text)) !== null) {
    const raw = match[0]
    const start = match.index

    // Check preceding boundary character to prevent mid-identifier or mid-path matches.
    const prevChar = start > 0 ? text[start - 1] : ''
    const hasInvalidPrefix = prevChar !== '' && INVALID_PREFIX_CHAR_RE.test(prevChar)

    const parsed = hasInvalidPrefix ? null : parseWorkspaceFileRef(raw)
    if (parsed) {
      if (start > lastIndex) {
        pushText(text.slice(lastIndex, start))
      }
      tokens.push({ kind: 'fileref', ref: parsed })
      lastIndex = FILE_REF_SCANNER_RE.lastIndex
    }
  }

  if (lastIndex < text.length) {
    pushText(text.slice(lastIndex))
  }

  return tokens
}

/**
 * Resolves a validated workspace-relative path to an absolute path strictly inside
 * `workspaceRoot`. Returns `null` if `workspaceRoot` is absent or the resolved path
 * escapes the workspace boundary.
 */
export function resolveWorkspaceFilePath(
  workspaceRoot: string | null,
  relPath: string,
  os: PlatformOS = 'mac',
): string | null {
  if (!workspaceRoot) return null
  const safeRel = validateWorkspaceRelPath(relPath)
  if (!safeRel) return null

  const normRoot = normalizePath(workspaceRoot, os).replace(/\/+$/, '')
  if (!normRoot) return null

  const joined = normalizePath(`${normRoot}/${safeRel}`, os)
  const expectedPrefix = `${normRoot}/`
  const cmpJoined = os === 'windows' ? joined.toLowerCase() : joined
  const cmpPrefix = os === 'windows' ? expectedPrefix.toLowerCase() : expectedPrefix
  if (!cmpJoined.startsWith(cmpPrefix)) return null

  return joined
}

/**
 * Opens a workspace `file:line` reference via `CardManager.openFileAtLine` after
 * enforcing workspace containment. Shows gentle user feedback on missing workspace,
 * unsafe path, or open failure.
 */
export async function openWorkspaceFileRef(
  ref: WorkspaceFileLineRef,
  workspaceRoot: string | null,
  manager: CardManager,
  plat: Platform,
): Promise<boolean> {
  if (!workspaceRoot) {
    notifyWarning(t('agentBackflow.toast.noWorkspace'))
    return false
  }
  const absPath = resolveWorkspaceFilePath(workspaceRoot, ref.relPath, plat.os)
  if (!absPath) {
    notifyWarning(t('agentBackflow.toast.unsafePath'))
    return false
  }
  try {
    const opened = await manager.openFileAtLine(absPath, ref.startLine)
    return opened !== null
  } catch {
    notifyWarning(t('agentBackflow.toast.openFailed', { path: ref.relPath }))
    return false
  }
}

/**
 * Inspects `manager.focused` in O(1) without touching document text.
 * Only Markdown cards (`isMarkdownCard(manager.focused)`) are eligible for
 * direct write-back (Issue #341 non-goal: never silently write into PDF/EPUB/Terminal/Table).
 */
export function inspectFocusedMarkdownTarget(manager: CardManager): FocusedMarkdownTargetState {
  const card = manager.focused
  if (!card || !isMarkdownCard(card)) {
    return { kind: 'none' }
  }
  try {
    const editor = card.activeEditor?.() ?? card.view
    const sel = editor?.state?.selection?.main
    if (!sel) return { kind: 'markdown-caret' }
    if (sel.from !== sel.to) {
      return { kind: 'markdown-selection', from: sel.from, to: sel.to }
    }
    return { kind: 'markdown-caret' }
  } catch {
    return { kind: 'none' }
  }
}

/**
 * Replaces the active non-empty selection in the currently focused Markdown card
 * via a single undoable CodeMirror 6 transaction (`userEvent: 'input'`, ⌘Z safe).
 */
export function replaceSelectionInFocusedMarkdown(
  manager: CardManager,
  text: string,
): BackflowWriteResult {
  if (!text) return { ok: false, reason: 'empty-text' }
  const card = manager.focused
  if (!card || !isMarkdownCard(card)) {
    notifyInfo(t('agentBackflow.toast.noMarkdownCard'))
    return { ok: false, reason: 'no-markdown' }
  }
  try {
    const editor = card.activeEditor?.() ?? card.view
    const sel = editor?.state?.selection?.main
    if (!editor || !sel || sel.from === sel.to) {
      notifyInfo(t('agentBackflow.toast.noSelection'))
      return { ok: false, reason: 'no-selection' }
    }
    const visible = Boolean(editor.dom?.isConnected && editor.dom.clientHeight > 0)
    editor.dispatch({
      changes: { from: sel.from, to: sel.to, insert: text },
      selection: { anchor: sel.from + text.length },
      scrollIntoView: visible,
      userEvent: 'input',
    })
    card.focus?.()
    notifySuccess(t('agentBackflow.toast.replacedSelection'))
    return { ok: true }
  } catch {
    return { ok: false, reason: 'error' }
  }
}

/**
 * Inserts `text` at the current cursor head in the currently focused Markdown card
 * via a single undoable CodeMirror 6 transaction (`userEvent: 'input'`, ⌘Z safe),
 * moving the caret to the end of the inserted text without overwriting selection.
 */
export function insertAtCursorInFocusedMarkdown(
  manager: CardManager,
  text: string,
): BackflowWriteResult {
  if (!text) return { ok: false, reason: 'empty-text' }
  const card = manager.focused
  if (!card || !isMarkdownCard(card)) {
    notifyInfo(t('agentBackflow.toast.noMarkdownCard'))
    return { ok: false, reason: 'no-markdown' }
  }
  try {
    const editor = card.activeEditor?.() ?? card.view
    const sel = editor?.state?.selection?.main
    if (!editor || !sel) {
      notifyInfo(t('agentBackflow.toast.noMarkdownCard'))
      return { ok: false, reason: 'no-markdown' }
    }
    const pos = sel.head
    const visible = Boolean(editor.dom?.isConnected && editor.dom.clientHeight > 0)
    editor.dispatch({
      changes: { from: pos, to: pos, insert: text },
      selection: { anchor: pos + text.length },
      scrollIntoView: visible,
      userEvent: 'input',
    })
    card.focus?.()
    notifySuccess(t('agentBackflow.toast.insertedAtCursor'))
    return { ok: true }
  } catch {
    return { ok: false, reason: 'error' }
  }
}

/**
 * Creates a new untitled Markdown card populated with `text` and brings it to focus.
 */
export async function createUntitledDocFromAgent(
  manager: CardManager,
  text: string,
): Promise<boolean> {
  if (!text) return false
  try {
    const card = await manager.openUntitled(text)
    if (card) {
      notifySuccess(t('agentBackflow.toast.createdDoc'))
      return true
    }
    return false
  } catch {
    return false
  }
}
