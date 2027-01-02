import { welcomeDocument } from '../i18n/welcome'
import type {
  AntigravityEvent,
  AntigravitySessionSummary,
  AnnotationAnchor,
  AnnotationAnchorV1,
  AnnotationAnchorV2,
  AnnotationRecord,
  AnnotationUpsertInput,
  CodexApprovalDecision,
  CodexConnectionInfo,
  CodexEvent,
  CodexInstallMethod,
  CodexInstallStarted,
  CodexModelInfo,
  CodexProbeResult,
  CodexThreadSummary,
  EpubBookMeta,
  EpubChapterContent,
  GitBranchInfo,
  GitCommitDiffResult,
  GitCommitSummary,
  GitFileDiffResult,
  GitFileStatus,
  GitLogEntry,
  GitStashEntry,
  GitStatusResult,
  MdBacklinkItem,
  MdDateTaskCount,
  MdIndexedFileInfo,
  MdTaskItem,
  MdTasksFilter,
  PdfSearchDocumentResult,
  PdfSearchMatch,
  Platform,
  SshConfigHost,
  SshSavedHost,
  TableFilterSpec,
  TableFormat,
  TableMutateResult,
  TableMutation,
  TableOpenInfo,
  TableQueryResult,
  TableQuerySpec,
  TableReadOnlyReason,
  TableSaveAsOptions,
  TableSaveResult,
  TableSheetMeta,
  TableSortSpec,
  TableWindowResult,
  TerminalForegroundInfo,
  TerminalOutputEvent,
  TerminalSessionInfo,
  TerminalSessionKind,
} from './types'
import { detectPlatformOS } from './os'

const moduleLoad = performance.now()

const noopUnsub = (): (() => void) => () => {}
const browserMetaDocs = new Map<string, string>()
const browserMetaPaths = new Map<string, string>()
const browserReadingStates = new Map<string, unknown>()
const browserAnnotations = new Map<string, AnnotationRecord<AnnotationAnchor>>()
interface BrowserMockMdIndex {
  files: MdIndexedFileInfo[]
  backlinksByTarget: Record<string, MdBacklinkItem[]>
  tasks: MdTaskItem[]
}
const browserMockMdIndex = new Map<string, BrowserMockMdIndex>()
const browserMdIndexListeners = new Set<(workspaceRoot: string) => void>()

interface BrowserMockCodexState {
  available: boolean
  binaryPath: string | null
  version: string | null
  error: string | null
  availableInstallers: CodexInstallMethod[]
  connected: boolean
  workspaceRoot: string | null
  models: CodexModelInfo[]
  threads: CodexThreadSummary[]
  nextThreadSeq: number
  nextTurnSeq: number
  approvalDecisions: Array<{ requestId: string; decision: CodexApprovalDecision }>
  interruptedTurns: Array<{ threadId: string; turnId?: string }>
  installCalls: CodexInstallMethod[]
  cancelInstallCount: number
  onInstall?: (method: CodexInstallMethod) => void
  onTurnStart?: (args: {
    threadId: string
    input: string
    contextFiles: import('./types').CodexContextFile[]
    model?: string
    approvalPolicy?: import('./types').CodexApprovalPolicy
    turnId: string
  }) => void
}

const browserCodexListeners = new Set<(ev: CodexEvent) => void>()
const browserMockCodex: BrowserMockCodexState = {
  available: false,
  binaryPath: null,
  version: null,
  error: 'codex CLI not found in browser mock',
  availableInstallers: [],
  connected: false,
  workspaceRoot: null,
  models: [],
  threads: [],
  nextThreadSeq: 1,
  nextTurnSeq: 1,
  approvalDecisions: [],
  interruptedTurns: [],
  installCalls: [],
  cancelInstallCount: 0,
}

/** Test helper: configures in-memory Codex mock state for `browserPlatform`. */
export function seedBrowserMockCodex(patch: Partial<BrowserMockCodexState>): void {
  Object.assign(browserMockCodex, patch)
  if (patch.models) {
    browserMockCodex.models = patch.models.map((m) => ({ ...m }))
  }
  if (patch.threads) {
    browserMockCodex.threads = patch.threads.map((t) => ({ ...t }))
  }
  if (patch.availableInstallers) {
    browserMockCodex.availableInstallers = [...patch.availableInstallers]
  }
}

/** Test helper: emits a synthetic `CodexEvent` to all browserPlatform listeners. */
export function emitBrowserMockCodexEvent(event: CodexEvent): void {
  for (const cb of browserCodexListeners) cb(event)
}

/** Test helper: reads recorded approval decisions / interrupts / install calls from the browser mock. */
export function getBrowserMockCodexCalls(): {
  approvalDecisions: Array<{ requestId: string; decision: CodexApprovalDecision }>
  interruptedTurns: Array<{ threadId: string; turnId?: string }>
  installCalls: CodexInstallMethod[]
  cancelInstallCount: number
} {
  return {
    approvalDecisions: [...browserMockCodex.approvalDecisions],
    interruptedTurns: [...browserMockCodex.interruptedTurns],
    installCalls: [...browserMockCodex.installCalls],
    cancelInstallCount: browserMockCodex.cancelInstallCount,
  }
}

/** Test helper: resets browserPlatform Codex mock state between tests. */
export function clearBrowserMockCodex(): void {
  browserMockCodex.available = false
  browserMockCodex.binaryPath = null
  browserMockCodex.version = null
  browserMockCodex.error = 'codex CLI not found in browser mock'
  browserMockCodex.availableInstallers = []
  browserMockCodex.connected = false
  browserMockCodex.workspaceRoot = null
  browserMockCodex.models = []
  browserMockCodex.threads = []
  browserMockCodex.nextThreadSeq = 1
  browserMockCodex.nextTurnSeq = 1
  browserMockCodex.approvalDecisions = []
  browserMockCodex.interruptedTurns = []
  browserMockCodex.installCalls = []
  browserMockCodex.cancelInstallCount = 0
  browserMockCodex.onInstall = undefined
  browserMockCodex.onTurnStart = undefined
}

/** Test helper: seeds in-memory v0.8 derived Markdown index data for `browserPlatform`. */
export function seedBrowserMockMdIndex(
  workspaceRoot: string,
  data: Partial<BrowserMockMdIndex>,
): void {
  browserMockMdIndex.set(workspaceRoot, {
    files: data.files ? [...data.files] : [],
    backlinksByTarget: data.backlinksByTarget ? { ...data.backlinksByTarget } : {},
    tasks: data.tasks ? data.tasks.map((t) => ({ ...t })) : [],
  })
}

/** Test helper: clears all seeded in-memory v0.8 derived Markdown index state. */
export function clearBrowserMockMdIndex(): void {
  browserMockMdIndex.clear()
  browserMdIndexListeners.clear()
}

/** Test helper: emits a synthetic `md-index-updated` event to listeners. */
export function emitBrowserMockMdIndexUpdated(workspaceRoot: string): void {
  for (const cb of browserMdIndexListeners) cb(workspaceRoot)
}
const browserPdfText = new Map<string, Map<number, string>>()
const browserMockEpubs = new Map<
  string,
  { meta: EpubBookMeta; chapters: Map<number, EpubChapterContent>; assets?: Map<string, string> }
>()

/** Registers an in-memory EPUB fixture for browser/test environments. */
export function registerBrowserMockEpub(
  path: string,
  meta: EpubBookMeta,
  chapters: EpubChapterContent[],
  assets?: Record<string, string>,
): void {
  browserMockEpubs.set(path, {
    meta,
    chapters: new Map(chapters.map((c) => [c.spineIndex, c])),
    assets: assets ? new Map(Object.entries(assets)) : undefined,
  })
}

export function clearBrowserMockEpubs(): void {
  browserMockEpubs.clear()
}

export interface BrowserMockGitRepo {
  branch: string | null
  detached?: boolean
  headShort?: string | null
  upstream?: string | null
  ahead?: number
  behind?: number
  staged: GitFileStatus[]
  unstaged: GitFileStatus[]
  untracked: GitFileStatus[]
  conflicted?: GitFileStatus[]
  recentCommits: GitCommitSummary[]
  logCommits?: GitLogEntry[]
  commitDiffs?: Record<string, GitCommitDiffResult>
  stashes?: GitStashEntry[]
  branches?: GitBranchInfo[]
  diffs?: Record<string, GitFileDiffResult>
  gitignore?: string[]
}

const browserMockGitRepos = new Map<string, BrowserMockGitRepo>()
let browserGitCommitSeq = 1
let browserGitStashSeq = 1

/** Test helper: seeds an in-memory Git repo for `browserPlatform` (ADR 0023). */
export function seedBrowserMockGitRepo(
  workspaceRoot: string,
  repo: Partial<BrowserMockGitRepo>,
): void {
  const clean = workspaceRoot.replace(/\/+$/, '') || '/'
  const branch = repo.branch !== undefined ? repo.branch : 'main'
  browserMockGitRepos.set(clean, {
    branch,
    detached: repo.detached ?? false,
    headShort: repo.headShort ?? '395745d',
    upstream: repo.upstream ?? (branch ? `origin/${branch}` : null),
    ahead: repo.ahead ?? 0,
    behind: repo.behind ?? 0,
    staged: repo.staged ? repo.staged.map((f) => ({ ...f })) : [],
    unstaged: repo.unstaged ? repo.unstaged.map((f) => ({ ...f })) : [],
    untracked: repo.untracked ? repo.untracked.map((f) => ({ ...f })) : [],
    conflicted: repo.conflicted ? repo.conflicted.map((f) => ({ ...f })) : [],
    recentCommits: repo.recentCommits ? repo.recentCommits.map((c) => ({ ...c })) : [],
    logCommits: repo.logCommits ? repo.logCommits.map((c) => ({ ...c })) : undefined,
    commitDiffs: repo.commitDiffs ? { ...repo.commitDiffs } : {},
    stashes: repo.stashes ? repo.stashes.map((s) => ({ ...s })) : [],
    branches: repo.branches
      ? repo.branches.map((b) => ({ ...b }))
      : branch
        ? [{ name: branch, isCurrent: true, upstream: `origin/${branch}`, shortSha: '395745d' }]
        : [],
    diffs: repo.diffs ? { ...repo.diffs } : {},
    gitignore: repo.gitignore ? [...repo.gitignore] : [],
  })
}

export function clearBrowserMockGitRepos(): void {
  browserMockGitRepos.clear()
  browserGitCommitSeq = 1
  browserGitStashSeq = 1
}

function browserGitRepoKey(root: string): string {
  return root.replace(/\/+$/, '') || '/'
}

function toBrowserGitStatus(repo: BrowserMockGitRepo | undefined): GitStatusResult {
  if (!repo) {
    return {
      isRepo: false,
      branch: null,
      detached: false,
      headShort: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicted: [],
      recentCommits: [],
    }
  }
  return {
    isRepo: true,
    branch: repo.branch,
    detached: Boolean(repo.detached),
    headShort: repo.headShort ?? null,
    upstream: repo.upstream ?? null,
    ahead: repo.ahead ?? 0,
    behind: repo.behind ?? 0,
    staged: repo.staged.map((f) => ({ ...f })),
    unstaged: repo.unstaged.map((f) => ({ ...f })),
    untracked: repo.untracked.map((f) => ({ ...f })),
    conflicted: (repo.conflicted ?? []).map((f) => ({ ...f })),
    recentCommits: repo.recentCommits.map((c) => ({ ...c })),
  }
}
let browserMetaSeq = 0
let browserAnnotSeq = 0
let browserTermSeq = 0
let browserSshHostSeq = 0

const MOCK_RING_CAP = 1024 * 1024
const MOCK_MAX_WRITE_BYTES = 1024 * 1024
const textEncoder = new TextEncoder()

interface BrowserMockTerminalSession {
  sessionId: string
  sessionKind: TerminalSessionKind
  sshTarget?: string
  title: string
  cwd: string
  shell: string
  running: boolean
  exitCode: number | null
  cols: number
  rows: number
  foreground: TerminalForegroundInfo
  ring: Uint8Array
  onOutput: ((event: TerminalOutputEvent) => void) | null
}

const browserMockTerminals = new Map<string, BrowserMockTerminalSession>()
let browserMockSshConfigHosts: SshConfigHost[] = []
const browserMockSshSavedHosts = new Map<string, SshSavedHost>()

const DISALLOWED_SSH_RE = /[\s\\;|&$`()<>"'!*?/]/

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function assertMockSshToken(raw: string, label: string, extraDisallow?: RegExp): string {
  if (!raw || raw.length > 255) throw new Error(`SSH ${label} is empty or too long`)
  if (raw.startsWith('-')) throw new Error(`SSH ${label} must not start with '-'`)
  if (
    hasControlChar(raw) ||
    DISALLOWED_SSH_RE.test(raw) ||
    (extraDisallow && extraDisallow.test(raw))
  ) {
    throw new Error(`SSH ${label} contains disallowed characters`)
  }
  return raw
}

function assertMockSshPort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`SSH port must be between 1 and 65535 (got ${port})`)
  }
  return port
}

function appendMockRing(session: BrowserMockTerminalSession, chunk: Uint8Array): void {
  if (chunk.length === 0) return
  if (chunk.length >= MOCK_RING_CAP) {
    session.ring = chunk.slice(chunk.length - MOCK_RING_CAP)
    return
  }
  const combinedLen = session.ring.length + chunk.length
  if (combinedLen <= MOCK_RING_CAP) {
    const next = new Uint8Array(combinedLen)
    next.set(session.ring, 0)
    next.set(chunk, session.ring.length)
    session.ring = next
  } else {
    const drop = combinedLen - MOCK_RING_CAP
    const next = new Uint8Array(MOCK_RING_CAP)
    next.set(session.ring.subarray(drop), 0)
    next.set(chunk, session.ring.length - drop)
    session.ring = next
  }
}

function toSessionInfo(s: BrowserMockTerminalSession): TerminalSessionInfo {
  return {
    sessionId: s.sessionId,
    sessionKind: s.sessionKind,
    ...(s.sshTarget !== undefined ? { sshTarget: s.sshTarget } : {}),
    title: s.title,
    cwd: s.cwd,
    shell: s.shell,
    running: s.running,
    exitCode: s.exitCode,
    cols: s.cols,
    rows: s.rows,
  }
}

/** Clears all in-memory mock terminal sessions (browser/test environments). */
export function clearBrowserMockTerminals(): void {
  browserMockTerminals.clear()
  browserTermSeq = 0
}

/** Seeds mock `$HOME/.ssh/config` hosts for browser/test environments (ADR 0018). */
export function seedBrowserMockSshConfigHosts(hosts: readonly SshConfigHost[]): void {
  browserMockSshConfigHosts = hosts.map((h) => ({ ...h }))
}

/** Clears in-memory mock SSH config hosts and saved bookmarks. */
export function clearBrowserMockSsh(): void {
  browserMockSshConfigHosts = []
  browserMockSshSavedHosts.clear()
  browserSshHostSeq = 0
}

const browserMockDirs = new Set<string>()
const browserMockFiles = new Map<string, string>()

export function clearBrowserMockFs(): void {
  browserMockDirs.clear()
  browserMockFiles.clear()
}

export function seedBrowserMockFs(entries: {
  dirs?: readonly string[]
  files?: Record<string, string>
}): void {
  if (entries.dirs) {
    for (const d of entries.dirs) browserMockDirs.add(d.replace(/\/+$/, '') || '/')
  }
  if (entries.files) {
    for (const [p, content] of Object.entries(entries.files)) {
      const clean = p.replace(/\/+$/, '')
      browserMockFiles.set(clean, content)
      const idx = clean.lastIndexOf('/')
      if (idx > 0) browserMockDirs.add(clean.slice(0, idx))
    }
  }
}

function browserParentDir(p: string): string {
  const clean = p.replace(/\/+$/, '')
  const idx = clean.lastIndexOf('/')
  return idx <= 0 ? '/' : clean.slice(0, idx)
}

function browserBaseName(p: string): string {
  const clean = p.replace(/\/+$/, '')
  const idx = clean.lastIndexOf('/')
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

function browserPickUniquePath(destDir: string, baseName: string, isDir: boolean): string {
  const dir = destDir.replace(/\/+$/, '')
  const exists = (candidate: string) =>
    browserMockDirs.has(candidate) || browserMockFiles.has(candidate)
  const direct = `${dir}/${baseName}`
  if (!exists(direct)) return direct
  let stem = baseName
  let ext = ''
  if (!isDir) {
    const dot = baseName.lastIndexOf('.')
    if (dot > 0 && dot + 1 < baseName.length) {
      stem = baseName.slice(0, dot)
      ext = baseName.slice(dot)
    }
  }
  for (let i = 1; i <= 1000; i++) {
    const candidate = i === 1 ? `${dir}/${stem} copy${ext}` : `${dir}/${stem} copy ${i}${ext}`
    if (!exists(candidate)) return candidate
  }
  throw new Error('Could not pick unique path')
}

/** Sets mock foreground child process state for a browser terminal session. */
export function setBrowserMockTerminalForeground(
  sessionId: string,
  info: TerminalForegroundInfo,
): void {
  const s = browserMockTerminals.get(sessionId)
  if (s) s.foreground = info
}

/** Emits synthetic PTY output to a mock terminal session and appends to its replay buffer. */
export function emitBrowserMockTerminalOutput(sessionId: string, data: string | Uint8Array): void {
  const s = browserMockTerminals.get(sessionId)
  if (!s) return
  const bytes = typeof data === 'string' ? textEncoder.encode(data) : new Uint8Array(data)
  appendMockRing(s, bytes)
  s.onOutput?.({ kind: 'data', data: bytes })
}

/** Marks a mock terminal session as exited and delivers an `exit` event. */
export function exitBrowserMockTerminal(sessionId: string, exitCode: number | null): void {
  const s = browserMockTerminals.get(sessionId)
  if (!s) return
  s.running = false
  s.exitCode = exitCode
  s.foreground = { hasForegroundProcess: false }
  s.onOutput?.({ kind: 'exit', exitCode })
}

export const browserPlatform: Platform = {
  listWorkspaceFiles: async () => [],
  sessionSave: async () => {},
  sessionLoad: async () => null,
  restoreWindowGeometry: async () => {},
  windowGeometry: async () => ({ x: 0, y: 0, w: 1280, h: 800 }),
  searchWorkspace: async () => {},
  onSearchResult: noopUnsub,
  onSearchDone: noopUnsub,
  onSearchError: noopUnsub,
  kind: 'browser',
  os: detectPlatformOS(),
  readTextFile: async (path) => browserMockFiles.get(path) ?? welcomeDocument(),
  writeTextFile: async (path, text) => {
    if (browserMockDirs.size > 0 || browserMockFiles.size > 0) {
      browserMockFiles.set(path, text)
    }
  },
  createTextFileIfAbsent: async (path, text) => {
    if (browserMockFiles.has(path) || browserMockDirs.has(path)) return false
    if (browserMockDirs.size > 0 || browserMockFiles.size > 0) {
      browserMockFiles.set(path, text)
      return true
    }
    return false
  },
  writeBinaryFile: async () => {},
  openMarkdownDialog: async () => null,
  saveMarkdownDialog: async () => null,
  saveExportDialog: async () => null,
  openJsonDialog: async () => null,
  startupElapsedMs: async () => performance.now() - moduleLoad,
  devConfig: async () => ({
    openPath: null,
    bench: false,
    mode: null,
    debugCommands: false,
    workspace: null,
    lang: null,
  }),
  readKeybindings: async () => ({ path: '(memory)', text: null }),
  openKeybindingsFile: async () => '(memory)',
  writeKeybindings: async () => '(memory)',
  openPreferences: async () => {},
  settingsGet: async () => '{}',
  settingsSet: async () => '{}',
  emitAppEvent: async () => {},
  onAppEvent: () => () => {},
  setMenu: async () => {},
  setMenuItemChecked: async () => {},
  onMenuCommand: () => () => {},
  localImageUrl: () => null,
  pdfFileUrl: () => null,
  epubOpen: async (path) => {
    const mock = browserMockEpubs.get(path)
    if (mock) return mock.meta
    throw new Error('EPUB reading is not available in the browser fallback')
  },
  epubReadChapter: async (path, spineIndex) => {
    const mock = browserMockEpubs.get(path)
    const ch = mock?.chapters.get(spineIndex)
    if (ch) return ch
    throw new Error(`EPUB chapter ${spineIndex} is not available in the browser fallback`)
  },
  epubAssetUrl: (epubPath, entryPath) => {
    const mock = browserMockEpubs.get(epubPath)
    return mock?.assets?.get(entryPath) ?? null
  },
  setDocumentState: async () => {},
  confirmDialog: async () => false,
  confirmUnsaved: async () => 'cancel',
  finishLeave: async () => {},
  onCloseRequested: () => () => {},
  beginRecoverySession: async () => 'browser-session',
  endRecoverySession: async () => {},
  writeRecovery: async () => {},
  deleteRecovery: async () => {},
  listOrphanedRecovery: async () => [],
  readRecovery: async () => ({ text: '', path: null }),
  confirmRecovery: async () => 'later' as const,
  importImage: () =>
    Promise.reject(new Error('image import is not available in the browser fallback')),
  readDocImage: () =>
    Promise.reject(new Error('local image reading is not available in the browser fallback')),
  readClipboardText: async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        return await navigator.clipboard.readText()
      }
    } catch {
      // Clipboard API unavailable or permission denied.
    }
    return null
  },
  writeClipboardText: async (text) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // Clipboard API unavailable or permission denied.
    }
    return false
  },
  onWindowBlur: () => () => {},
  openFolderDialog: async () => null,
  listDir: async (path, extensions) => {
    if (browserMockDirs.size === 0 && browserMockFiles.size === 0) return []
    const dir = path.replace(/\/+$/, '') || '/'
    const extSet = new Set(extensions.map((e) => e.toLowerCase()))
    const dirs: { name: string; path: string; isDir: boolean }[] = []
    const files: { name: string; path: string; isDir: boolean }[] = []
    for (const d of browserMockDirs) {
      if (d !== dir && browserParentDir(d) === dir) {
        const name = browserBaseName(d)
        if (!name.startsWith('.') && name !== 'node_modules') {
          dirs.push({ name, path: d, isDir: true })
        }
      }
    }
    for (const f of browserMockFiles.keys()) {
      if (browserParentDir(f) === dir) {
        const name = browserBaseName(f)
        if (name.startsWith('.')) continue
        const dot = name.lastIndexOf('.')
        const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
        if (extSet.size === 0 || extSet.has(ext)) {
          files.push({ name, path: f, isDir: false })
        }
      }
    }
    dirs.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    files.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    return [...dirs, ...files]
  },
  createDir: async (path) => {
    const clean = path.replace(/\/+$/, '')
    if (browserMockDirs.has(clean) || browserMockFiles.has(clean)) {
      throw new Error(`destination already exists: ${clean}`)
    }
    browserMockDirs.add(clean)
    return clean
  },
  renameEntry: async (from, to) => {
    const cleanFrom = from.replace(/\/+$/, '')
    const cleanTo = to.replace(/\/+$/, '')
    if (cleanFrom === cleanTo) return cleanTo
    if (
      (browserMockDirs.has(cleanTo) || browserMockFiles.has(cleanTo)) &&
      cleanFrom.toLowerCase() !== cleanTo.toLowerCase()
    ) {
      throw new Error(`destination already exists: ${cleanTo}`)
    }
    if (browserMockFiles.has(cleanFrom)) {
      const content = browserMockFiles.get(cleanFrom)!
      browserMockFiles.delete(cleanFrom)
      browserMockFiles.set(cleanTo, content)
      return cleanTo
    }
    if (browserMockDirs.has(cleanFrom)) {
      const prefix = `${cleanFrom}/`
      const nextDirs: string[] = []
      for (const d of Array.from(browserMockDirs)) {
        if (d === cleanFrom || d.startsWith(prefix)) {
          browserMockDirs.delete(d)
          nextDirs.push(d === cleanFrom ? cleanTo : `${cleanTo}/${d.slice(prefix.length)}`)
        }
      }
      for (const d of nextDirs) browserMockDirs.add(d)
      const nextFiles: [string, string][] = []
      for (const [f, content] of Array.from(browserMockFiles.entries())) {
        if (f.startsWith(prefix)) {
          browserMockFiles.delete(f)
          nextFiles.push([`${cleanTo}/${f.slice(prefix.length)}`, content])
        }
      }
      for (const [f, content] of nextFiles) browserMockFiles.set(f, content)
      return cleanTo
    }
    return cleanTo
  },
  copyEntry: async (src, destDir, destName) => {
    const cleanSrc = src.replace(/\/+$/, '')
    const cleanDestDir = destDir.replace(/\/+$/, '')
    const isDir = browserMockDirs.has(cleanSrc)
    if (isDir && (cleanDestDir === cleanSrc || cleanDestDir.startsWith(`${cleanSrc}/`))) {
      throw new Error('cannot copy a folder into itself or its subfolder')
    }
    const base = destName?.trim() || browserBaseName(cleanSrc)
    const target = browserPickUniquePath(cleanDestDir, base, isDir)
    if (isDir) {
      const prefix = `${cleanSrc}/`
      browserMockDirs.add(target)
      for (const d of Array.from(browserMockDirs)) {
        if (d.startsWith(prefix)) browserMockDirs.add(`${target}/${d.slice(prefix.length)}`)
      }
      for (const [f, content] of Array.from(browserMockFiles.entries())) {
        if (f.startsWith(prefix))
          browserMockFiles.set(`${target}/${f.slice(prefix.length)}`, content)
      }
    } else if (browserMockFiles.has(cleanSrc)) {
      browserMockFiles.set(target, browserMockFiles.get(cleanSrc)!)
    }
    return target
  },
  trashEntry: async (path) => {
    const clean = path.replace(/\/+$/, '')
    browserMockFiles.delete(clean)
    if (browserMockDirs.has(clean)) {
      const prefix = `${clean}/`
      for (const d of Array.from(browserMockDirs)) {
        if (d === clean || d.startsWith(prefix)) browserMockDirs.delete(d)
      }
      for (const f of Array.from(browserMockFiles.keys())) {
        if (f.startsWith(prefix)) browserMockFiles.delete(f)
      }
    }
  },
  revealInFileManager: async () => {},
  watchWorkspace: async () => {},
  watchFile: async () => {},
  unwatchFile: async () => {},
  canonicalizePath: async (p) => p,
  isPathGranted: async () => true,
  openExternalUrl: async (url) => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error(`Invalid external URL: ${url}`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Disallowed URL scheme: ${parsed.protocol}`)
    }
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer')
  },
  snapshotRect: async () => {
    throw new Error('snapshots unsupported in browser')
  },
  checkDiskChange: async () => 'unchanged' as const,
  onFsChanged: () => () => {},
  metadataResolveDocument: async (path, kind) => {
    const key = `${kind}:${path}`
    let id = browserMetaDocs.get(key)
    if (!id) {
      browserMetaSeq += 1
      id = browserMetaSeq.toString(16).padStart(16, '0')
      browserMetaDocs.set(key, id)
    }
    browserMetaPaths.set(id, path)
    return { id, possiblyOutdated: false }
  },
  onMetadataDocumentUpdated: noopUnsub,
  metadataReadingStateGet: async (documentId) => browserReadingStates.get(documentId) ?? null,
  metadataReadingStateSet: async (documentId, json) => {
    browserReadingStates.set(documentId, json)
  },
  metadataAnnotationsList: async (documentId) =>
    Array.from(browserAnnotations.values())
      .filter(
        (a): a is AnnotationRecord<AnnotationAnchorV1> =>
          a.documentId === documentId && a.anchorJson.v === 1,
      )
      .sort(
        (a, b) =>
          a.pageIndex - b.pageIndex || a.createdAt - b.createdAt || a.id.localeCompare(b.id),
      ),
  metadataAnnotationUpsert: async (input) => {
    const now = Date.now()
    const id = input.id ?? `ann${(++browserAnnotSeq).toString(16).padStart(12, '0')}`
    const prev = browserAnnotations.get(id)
    const rec: AnnotationRecord = {
      id,
      documentId: input.documentId,
      kind: input.kind,
      color: input.color,
      pageIndex: input.pageIndex,
      anchorJson: input.anchorJson,
      note: input.note,
      unlocated: input.unlocated ?? prev?.unlocated ?? false,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    }
    browserAnnotations.set(id, rec)
    return rec
  },
  metadataEpubAnnotationsList: async (documentId) =>
    Array.from(browserAnnotations.values())
      .filter(
        (a): a is AnnotationRecord<AnnotationAnchorV2> =>
          a.documentId === documentId && a.anchorJson.v === 2,
      )
      .sort(
        (a, b) =>
          a.pageIndex - b.pageIndex || a.createdAt - b.createdAt || a.id.localeCompare(b.id),
      ),
  metadataEpubAnnotationUpsert: async (input: AnnotationUpsertInput<AnnotationAnchorV2>) => {
    const now = Date.now()
    const id = input.id ?? `ann${(++browserAnnotSeq).toString(16).padStart(12, '0')}`
    const prev = browserAnnotations.get(id)
    const rec: AnnotationRecord<AnnotationAnchorV2> = {
      id,
      documentId: input.documentId,
      kind: input.kind,
      color: input.color,
      pageIndex: input.pageIndex,
      anchorJson: input.anchorJson,
      note: input.note,
      unlocated: input.unlocated ?? prev?.unlocated ?? false,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    }
    browserAnnotations.set(id, rec)
    return rec
  },
  metadataAnnotationDelete: async (id) => {
    browserAnnotations.delete(id)
  },
  metadataExportAnnotations: async () => ({
    format: 'workbench-annotations',
    version: 1,
    documents: [],
  }),
  metadataImportAnnotations: async () => ({ imported: 0, pending: 0, matchedDocumentIds: [] }),
  metadataCleanupCandidates: async () => [],
  metadataCleanupDocuments: async () => 0,
  metadataPdfTextStatus: async (documentId) => {
    const pages = browserPdfText.get(documentId)
    return pages ? Array.from(pages.keys()).sort((a, b) => a - b) : []
  },
  metadataPdfTextUpsertBatch: async (documentId, pages) => {
    let map = browserPdfText.get(documentId)
    if (!map) {
      map = new Map()
      browserPdfText.set(documentId, map)
    }
    for (const p of pages) {
      map.set(p.pageIndex, p.text)
    }
  },
  metadataSearchPdf: async (query, options) => {
    if (options.regex) {
      return {
        results: [],
        truncated: false,
        regexSkipped: true,
        notice: 'regex search does not include PDF',
      }
    }
    const q = query.trim()
    if (!q) return { results: [], truncated: false, regexSkipped: false }
    const needle = options.caseSensitive ? q : q.toLowerCase()
    const findAll = (text: string): [number, number][] => {
      const hay = options.caseSensitive ? text : text.toLowerCase()
      const spans: [number, number][] = []
      let from = 0
      while (from <= hay.length - needle.length) {
        const idx = hay.indexOf(needle, from)
        if (idx < 0) break
        const end = idx + needle.length
        if (options.wholeWord) {
          const prev = idx > 0 ? text[idx - 1] : ''
          const next = end < text.length ? text[end] : ''
          if (/[\p{L}\p{N}_]/u.test(prev) || /[\p{L}\p{N}_]/u.test(next)) {
            from = idx + 1
            continue
          }
        }
        spans.push([idx, end])
        from = end
      }
      return spans
    }

    const byDoc = new Map<string, PdfSearchDocumentResult>()
    const addHit = (docId: string, hitCount: number, match: PdfSearchMatch) => {
      const path = browserMetaPaths.get(docId) ?? docId
      let entry = byDoc.get(docId)
      if (!entry) {
        entry = { documentId: docId, path, matches: [], totalInFile: 0 }
        byDoc.set(docId, entry)
      }
      entry.totalInFile += hitCount
      if (entry.matches.length < 5) entry.matches.push(match)
    }

    for (const [docId, pages] of browserPdfText) {
      const sorted = Array.from(pages.entries()).sort((a, b) => a[0] - b[0])
      for (const [pageIndex, text] of sorted) {
        const ranges = findAll(text)
        if (ranges.length === 0) continue
        addHit(docId, ranges.length, {
          kind: 'page',
          page: pageIndex + 1,
          snippet: text.slice(0, 200),
          ranges: ranges.filter(([s, e]) => s < 200 && e <= 200),
          clippedStart: false,
          clippedEnd: text.length > 200,
        })
      }
    }
    for (const ann of browserAnnotations.values()) {
      for (const [field, text] of [
        ['note', ann.note] as const,
        ['quote', ann.anchorJson.quote.exact] as const,
      ]) {
        if (!text) continue
        const ranges = findAll(text)
        if (ranges.length === 0) continue
        addHit(ann.documentId, ranges.length, {
          kind: 'annotation',
          page: ann.pageIndex + 1,
          snippet: text.slice(0, 200),
          ranges: ranges.filter(([s, e]) => s < 200 && e <= 200),
          clippedStart: false,
          clippedEnd: text.length > 200,
          annotationId: ann.id,
          annotationField: field,
        })
      }
    }

    return {
      results: Array.from(byDoc.values()).sort((a, b) => a.path.localeCompare(b.path)),
      truncated: false,
      regexSkipped: false,
    }
  },
  metadataEpubIndexDocument: async () => {},
  metadataSearchEpub: async (_query, options) => {
    if (options.regex) {
      return {
        results: [],
        truncated: false,
        regexSkipped: true,
        notice: 'regex search does not include EPUB',
      }
    }
    return { results: [], truncated: false, regexSkipped: false }
  },
  updaterCheck: async () => null,
  updaterDownload: () =>
    Promise.reject(new Error('Updates are not available in the browser fallback')),
  updaterInstallAndRestart: () =>
    Promise.reject(new Error('Updates are not available in the browser fallback')),
  onUpdaterProgress: noopUnsub,
  terminalSpawn: async (opts, onOutput) => {
    const sessionId = `mock-term-${++browserTermSeq}`
    const cols = Math.min(500, Math.max(2, Math.trunc(opts.cols ?? 80)))
    const rows = Math.min(200, Math.max(1, Math.trunc(opts.rows ?? 24)))
    const cwd = opts.cwd?.trim() || '/mock/home'
    const session: BrowserMockTerminalSession = {
      sessionId,
      sessionKind: 'local',
      title: 'sh',
      cwd,
      shell: '/bin/sh',
      running: true,
      exitCode: null,
      cols,
      rows,
      foreground: { hasForegroundProcess: false },
      ring: new Uint8Array(0),
      onOutput,
    }
    browserMockTerminals.set(sessionId, session)
    return toSessionInfo(session)
  },
  terminalSpawnSsh: async (opts, onOutput) => {
    const cols = Math.min(500, Math.max(2, Math.trunc(opts.cols ?? 80)))
    const rows = Math.min(200, Math.max(1, Math.trunc(opts.rows ?? 24)))
    let title: string
    let sshTarget: string
    if (opts.target.kind === 'alias') {
      const alias = assertMockSshToken(opts.target.alias, 'alias')
      title = alias
      sshTarget = alias
    } else {
      const host = assertMockSshToken(opts.target.host, 'host', /@/)
      const user = opts.target.user?.trim()
        ? assertMockSshToken(opts.target.user.trim(), 'user', /[@:]/)
        : undefined
      const port = opts.target.port != null ? assertMockSshPort(opts.target.port) : undefined
      const dest = user ? `${user}@${host}` : host
      sshTarget = port !== undefined ? `${dest}:${port}` : dest
      const label = opts.target.label?.trim()
      title = label ? label : sshTarget
    }
    const sessionId = `mock-term-${++browserTermSeq}`
    const session: BrowserMockTerminalSession = {
      sessionId,
      sessionKind: 'ssh',
      sshTarget,
      title,
      cwd: '/mock/home',
      shell: '/usr/bin/ssh',
      running: true,
      exitCode: null,
      cols,
      rows,
      foreground: { hasForegroundProcess: true, processName: 'ssh' },
      ring: new Uint8Array(0),
      onOutput,
    }
    browserMockTerminals.set(sessionId, session)
    return toSessionInfo(session)
  },
  sshListConfigHosts: async () => browserMockSshConfigHosts.map((h) => ({ ...h })),
  sshSavedHostsList: async () =>
    Array.from(browserMockSshSavedHosts.values()).map((h) => ({ ...h })),
  sshSavedHostUpsert: async (input) => {
    const name = input.name.trim()
    if (!name || name.length > 128) throw new Error('SSH bookmark name must be 1..=128 characters')
    const host = assertMockSshToken(input.host.trim(), 'host', /@/)
    const user = input.user?.trim()
      ? assertMockSshToken(input.user.trim(), 'user', /[@:]/)
      : undefined
    const port = input.port != null ? assertMockSshPort(input.port) : undefined
    const id = input.id?.trim() || `mock-ssh-${++browserSshHostSeq}`
    const record: SshSavedHost = {
      id,
      name,
      host,
      ...(user !== undefined ? { user } : {}),
      ...(port !== undefined ? { port } : {}),
    }
    browserMockSshSavedHosts.set(id, record)
    return { ...record }
  },
  sshSavedHostDelete: async (id) => browserMockSshSavedHosts.delete(id.trim()),
  terminalAttach: async (sessionId, onOutput) => {
    const s = browserMockTerminals.get(sessionId)
    if (!s) throw new Error(`terminal session not found: ${sessionId}`)
    s.onOutput = onOutput
    return {
      sessionId: s.sessionId,
      snapshot: new Uint8Array(s.ring),
      running: s.running,
      exitCode: s.exitCode,
      cols: s.cols,
      rows: s.rows,
    }
  },
  terminalWrite: async (sessionId, data) => {
    const s = browserMockTerminals.get(sessionId)
    if (!s) throw new Error(`terminal session not found: ${sessionId}`)
    if (!s.running) throw new Error(`terminal session \`${sessionId}\` is not writable`)
    const bytes = textEncoder.encode(data)
    if (bytes.length > MOCK_MAX_WRITE_BYTES) {
      throw new Error(`terminal write exceeds ${MOCK_MAX_WRITE_BYTES} byte limit`)
    }
    appendMockRing(s, bytes)
    s.onOutput?.({ kind: 'data', data: bytes })
  },
  terminalResize: async (sessionId, cols, rows) => {
    const s = browserMockTerminals.get(sessionId)
    if (!s) throw new Error(`terminal session not found: ${sessionId}`)
    s.cols = Math.min(500, Math.max(2, Math.trunc(cols)))
    s.rows = Math.min(200, Math.max(1, Math.trunc(rows)))
  },
  terminalHasForegroundProcess: async (sessionId) => {
    const s = browserMockTerminals.get(sessionId)
    if (!s) throw new Error(`terminal session not found: ${sessionId}`)
    return s.running ? { ...s.foreground } : { hasForegroundProcess: false }
  },
  terminalKill: async (sessionId) => {
    const s = browserMockTerminals.get(sessionId)
    if (s) {
      s.running = false
      s.onOutput = null
      browserMockTerminals.delete(sessionId)
    }
  },
  terminalList: async () =>
    Array.from(browserMockTerminals.values())
      .map(toSessionInfo)
      .sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
  mdIndexSyncWorkspace: async (workspaceRoot) => {
    const entry = browserMockMdIndex.get(workspaceRoot)
    const count = entry?.files.length ?? 0
    return {
      workspaceRoot,
      totalFiles: count,
      indexedFiles: count,
      skippedFiles: 0,
      removedFiles: 0,
      durationMs: 0,
    }
  },
  mdIndexRefreshFile: async (workspaceRoot, path) => {
    const entry = browserMockMdIndex.get(workspaceRoot)
    const exists = Boolean(entry?.files.some((f) => f.path === path))
    if (exists) emitBrowserMockMdIndexUpdated(workspaceRoot)
    return exists
  },
  mdIndexFiles: async (workspaceRoot) => {
    const entry = browserMockMdIndex.get(workspaceRoot)
    return entry ? entry.files.map((f) => ({ ...f, headings: [...f.headings] })) : []
  },
  mdIndexBacklinks: async (workspaceRoot, targetPath) => {
    const entry = browserMockMdIndex.get(workspaceRoot)
    const hits = entry?.backlinksByTarget[targetPath] ?? []
    return hits.map((b) => ({ ...b }))
  },
  mdIndexTasks: async (workspaceRoot, filter?: MdTasksFilter) => {
    const entry = browserMockMdIndex.get(workspaceRoot)
    const allTasks = entry?.tasks ?? []
    const countsByDate: Record<string, MdDateTaskCount> = {}
    const tasks: MdTaskItem[] = []
    for (const item of allTasks) {
      if (item.dueDate) {
        const cur = countsByDate[item.dueDate] ?? { total: 0, open: 0, completed: 0 }
        cur.total += 1
        if (item.checked) cur.completed += 1
        else cur.open += 1
        countsByDate[item.dueDate] = cur
      }
      if (filter?.checked !== undefined && item.checked !== filter.checked) continue
      if (filter?.hasDueDate !== undefined && (item.dueDate !== null) !== filter.hasDueDate) {
        continue
      }
      if (filter?.dueFrom && (!item.dueDate || item.dueDate < filter.dueFrom)) continue
      if (filter?.dueTo && (!item.dueDate || item.dueDate > filter.dueTo)) continue
      tasks.push({ ...item })
    }
    return { tasks, countsByDate }
  },
  toggleMarkdownTask: async (path, line, expectedChecked, expectedLineHash) => {
    for (const [ws, entry] of browserMockMdIndex) {
      const task = entry.tasks.find((t) => t.sourcePath === path && t.line === line)
      if (!task) continue
      if (task.rawLineHash !== expectedLineHash) {
        return {
          updated: false,
          conflict: true,
          conflictReason: 'line_hash_mismatch',
          checked: task.checked,
          newLineHash: task.rawLineHash,
        }
      }
      if (task.checked !== expectedChecked) {
        return {
          updated: false,
          conflict: true,
          conflictReason: 'checked_state_mismatch',
          checked: task.checked,
          newLineHash: task.rawLineHash,
        }
      }
      task.checked = !task.checked
      task.rawLineHash = `${task.rawLineHash}:toggled:${task.checked ? '1' : '0'}`
      emitBrowserMockMdIndexUpdated(ws)
      return {
        updated: true,
        conflict: false,
        checked: task.checked,
        newLineHash: task.rawLineHash,
      }
    }
    return {
      updated: false,
      conflict: true,
      conflictReason: 'line_out_of_bounds',
      checked: expectedChecked,
      newLineHash: '',
    }
  },
  onMdIndexUpdated: (cb) => {
    browserMdIndexListeners.add(cb)
    return () => {
      browserMdIndexListeners.delete(cb)
    }
  },
  tableOpen: async (path) => {
    const fixture = browserMockTables.get(path)
    if (!fixture) {
      throw new Error(`TABLE_NOT_FOUND: no mock table registered at ${path} in browser mode`)
    }
    const sessionId = `browser-tbl-${++browserTableSeq}`
    const sheets: BrowserMockTableSheetState[] = fixture.sheets.map((s) => ({
      name: s.name,
      rows: s.rows.map((r) => [...r]),
      hasFormulas: Boolean(s.hasFormulas),
      formulaCount: s.formulaCount ?? (s.hasFormulas ? 1 : 0),
      sort: null,
      filters: [],
      preserveHeaderRow: false,
      viewRows: null,
    }))
    const formulaCount = sheets.reduce((acc, s) => acc + s.formulaCount, 0)
    const session: BrowserMockTableSession = {
      id: sessionId,
      path,
      format: fixture.format,
      delimiter:
        fixture.delimiter ??
        (fixture.format === 'tsv' ? '\t' : fixture.format === 'csv' ? ',' : null),
      hasBom: Boolean(fixture.hasBom),
      readOnly: Boolean(fixture.readOnly),
      readOnlyReason: fixture.readOnlyReason ?? null,
      hasFormulas: formulaCount > 0,
      formulaCount,
      dirty: false,
      sheets,
    }
    browserMockTableSessions.set(sessionId, session)
    return toBrowserTableOpenInfo(session)
  },
  tableReadWindow: async (sessionId, sheetIndex, rowOffset, rowLimit, colOffset, colLimit) => {
    const sess = requireBrowserTableSession(sessionId)
    const sheet = sess.sheets[sheetIndex]
    if (!sheet) throw new Error(`TABLE_SHEET_OUT_OF_RANGE: ${sheetIndex}`)
    return readBrowserTableWindow(sheet, sheetIndex, rowOffset, rowLimit, colOffset, colLimit)
  },
  tableQuery: async (sessionId, query: TableQuerySpec): Promise<TableQueryResult> => {
    const sess = requireBrowserTableSession(sessionId)
    const sheet = sess.sheets[query.sheetIndex]
    if (!sheet) throw new Error(`TABLE_SHEET_OUT_OF_RANGE: ${query.sheetIndex}`)
    applyBrowserTableQuery(
      sheet,
      query.sort ?? null,
      query.filters ?? [],
      Boolean(query.preserveHeaderRow),
    )
    const window = readBrowserTableWindow(
      sheet,
      query.sheetIndex,
      query.rowOffset ?? 0,
      query.rowLimit ?? 200,
      query.colOffset ?? 0,
      query.colLimit ?? 128,
    )
    return {
      sheetIndex: query.sheetIndex,
      matchedRows: window.totalRows,
      rawRowCount: window.rawRowCount,
      window,
    }
  },
  tableMutate: async (sessionId, mutation: TableMutation): Promise<TableMutateResult> => {
    const sess = requireBrowserTableSession(sessionId)
    if (sess.readOnly) {
      throw new Error('TABLE_READ_ONLY: table is open in read-only mode')
    }
    const sheet = sess.sheets[mutation.sheetIndex]
    if (!sheet) throw new Error(`TABLE_SHEET_OUT_OF_RANGE: ${mutation.sheetIndex}`)
    switch (mutation.kind) {
      case 'setCell': {
        if (mutation.row < 0 || mutation.row >= sheet.rows.length) {
          throw new Error(`TABLE_ROW_OUT_OF_RANGE: ${mutation.row}`)
        }
        const row = sheet.rows[mutation.row]
        while (row.length <= mutation.col) row.push('')
        row[mutation.col] = mutation.value
        break
      }
      case 'insertRow': {
        const cols = browserSheetColCount(sheet)
        const pos = Math.max(0, Math.min(mutation.at, sheet.rows.length))
        sheet.rows.splice(
          pos,
          0,
          Array.from({ length: cols }, () => ''),
        )
        break
      }
      case 'deleteRow': {
        if (mutation.at < 0 || mutation.at >= sheet.rows.length) {
          throw new Error(`TABLE_ROW_OUT_OF_RANGE: ${mutation.at}`)
        }
        sheet.rows.splice(mutation.at, 1)
        break
      }
      case 'insertCol': {
        for (const row of sheet.rows) {
          while (row.length < mutation.at) row.push('')
          row.splice(mutation.at, 0, '')
        }
        break
      }
      case 'deleteCol': {
        for (const row of sheet.rows) {
          if (mutation.at >= 0 && mutation.at < row.length) {
            row.splice(mutation.at, 1)
          }
        }
        break
      }
    }
    if (sheet.viewRows !== null) {
      applyBrowserTableQuery(sheet, sheet.sort, sheet.filters, sheet.preserveHeaderRow)
    }
    sess.dirty = true
    return {
      sheet: toBrowserSheetMeta(sheet, mutation.sheetIndex),
      filteredRowCount: sheet.viewRows ? sheet.viewRows.length : sheet.rows.length,
      dirty: sess.dirty,
    }
  },
  tableSave: async (sessionId): Promise<TableSaveResult> => {
    const sess = requireBrowserTableSession(sessionId)
    if (sess.readOnly) {
      throw new Error('TABLE_READ_ONLY: table is open in read-only mode')
    }
    if (sess.format === 'xlsx' && sess.hasFormulas) {
      throw new Error(
        `FORMULA_OVERWRITE_BLOCKED: workbook contains ${sess.formulaCount} formula cell(s)`,
      )
    }
    const savedSnapshot: BrowserMockTableFixture = {
      format: sess.format,
      delimiter: sess.delimiter,
      hasBom: sess.hasBom,
      readOnly: sess.readOnly,
      readOnlyReason: sess.readOnlyReason,
      sheets: sess.sheets.map((s) => ({
        name: s.name,
        rows: s.rows.map((r) => [...r]),
        hasFormulas: s.hasFormulas,
        formulaCount: s.formulaCount,
      })),
    }
    browserMockTables.set(sess.path, savedSnapshot)
    sess.dirty = false
    const bytesWritten = JSON.stringify(savedSnapshot).length
    return { path: sess.path, format: sess.format, bytesWritten, dirty: false }
  },
  tableSaveAs: async (
    sessionId,
    destPath,
    options?: TableSaveAsOptions,
  ): Promise<TableSaveResult> => {
    const sess = requireBrowserTableSession(sessionId)
    const targetFormat = options?.format ?? inferBrowserTableFormat(destPath)
    if (targetFormat === 'xls' || targetFormat === 'ods') {
      throw new Error(`TABLE_UNSUPPORTED_EXPORT_FORMAT: ${targetFormat}`)
    }
    if (sess.hasFormulas && !options?.allowStripFormulas && destPath === sess.path) {
      throw new Error(
        `FORMULA_OVERWRITE_BLOCKED: destination equals formula-bearing source (${sess.formulaCount} formula cell(s))`,
      )
    }
    const sheetsToWrite =
      targetFormat === 'xlsx' && options?.scope !== 'activeSheet'
        ? sess.sheets
        : [sess.sheets[options?.sheetIndex ?? 0]].filter(Boolean)
    if (sheetsToWrite.length === 0) {
      throw new Error(`TABLE_SHEET_OUT_OF_RANGE: ${options?.sheetIndex ?? 0}`)
    }
    const exported: BrowserMockTableFixture = {
      format: targetFormat,
      delimiter: targetFormat === 'tsv' ? '\t' : targetFormat === 'csv' ? ',' : null,
      hasBom: false,
      readOnly: false,
      readOnlyReason: null,
      sheets: sheetsToWrite.map((s) => ({
        name: s.name,
        rows: s.rows.map((r) => [...r]),
        hasFormulas: false,
        formulaCount: 0,
      })),
    }
    browserMockTables.set(destPath, exported)
    return {
      path: destPath,
      format: targetFormat,
      bytesWritten: JSON.stringify(exported).length,
      dirty: sess.dirty,
    }
  },
  tableClose: async (sessionId) => browserMockTableSessions.delete(sessionId),
  gitStatus: async (workspaceRoot) =>
    toBrowserGitStatus(browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))),
  gitInit: async (workspaceRoot) => {
    const key = browserGitRepoKey(workspaceRoot)
    if (!browserMockGitRepos.has(key)) {
      seedBrowserMockGitRepo(key, {
        branch: 'main',
        headShort: null,
        upstream: null,
        staged: [],
        unstaged: [],
        untracked: [],
        recentCommits: [],
        branches: [{ name: 'main', isCurrent: true, upstream: null, shortSha: null }],
      })
    }
    return toBrowserGitStatus(browserMockGitRepos.get(key))
  },
  gitStage: async (workspaceRoot, paths) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const all = paths.length === 0
    const targetSet = new Set(paths)
    const nextUnstaged: GitFileStatus[] = []
    for (const item of repo.unstaged) {
      if (all || targetSet.has(item.path)) {
        if (!repo.staged.some((s) => s.path === item.path)) {
          repo.staged.push({ ...item })
        }
      } else {
        nextUnstaged.push(item)
      }
    }
    repo.unstaged = nextUnstaged
    const nextUntracked: GitFileStatus[] = []
    for (const item of repo.untracked) {
      if (all || targetSet.has(item.path)) {
        if (!repo.staged.some((s) => s.path === item.path)) {
          repo.staged.push({ path: item.path, code: 'A', oldPath: null })
        }
      } else {
        nextUntracked.push(item)
      }
    }
    repo.untracked = nextUntracked
  },
  gitUnstage: async (workspaceRoot, paths) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const all = paths.length === 0
    const targetSet = new Set(paths)
    const nextStaged: GitFileStatus[] = []
    for (const item of repo.staged) {
      if (all || targetSet.has(item.path)) {
        if (item.code === 'A') {
          if (!repo.untracked.some((u) => u.path === item.path)) {
            repo.untracked.push({ path: item.path, code: 'U', oldPath: null })
          }
        } else if (!repo.unstaged.some((u) => u.path === item.path)) {
          repo.unstaged.push({ ...item })
        }
      } else {
        nextStaged.push(item)
      }
    }
    repo.staged = nextStaged
  },
  gitDiscard: async (workspaceRoot, paths) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const all = paths.length === 0
    const targetSet = new Set(paths)
    repo.unstaged = all ? [] : repo.unstaged.filter((f) => !targetSet.has(f.path))
    repo.untracked = all ? [] : repo.untracked.filter((f) => !targetSet.has(f.path))
  },
  gitCommit: async (workspaceRoot, message, amend = false) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const trimmed = message.trim()
    if (!trimmed) throw new Error('commit message cannot be empty')
    if (!amend && repo.staged.length === 0) throw new Error('nothing staged to commit')
    const shortSha = `c${String(browserGitCommitSeq++).padStart(6, '0')}`
    const commit: GitCommitSummary = {
      sha: `${shortSha}000000000000000000000000000000000`,
      shortSha,
      message: trimmed,
      author: 'Pica',
      timestamp: Math.floor(Date.now() / 1000),
    }
    if (amend && repo.recentCommits.length > 0) {
      repo.recentCommits[0] = commit
    } else {
      repo.recentCommits.unshift(commit)
      repo.recentCommits = repo.recentCommits.slice(0, 5)
    }
    repo.staged = []
    repo.headShort = shortSha
    repo.ahead = (repo.ahead ?? 0) + (amend ? 0 : 1)
    return commit
  },
  gitBranches: async (workspaceRoot) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    return (repo.branches ?? []).map((b) => ({ ...b }))
  },
  gitCheckoutBranch: async (workspaceRoot, name) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const target = (repo.branches ?? []).find((b) => b.name === name)
    if (!target) throw new Error(`branch '${name}' not found`)
    for (const b of repo.branches ?? []) b.isCurrent = b.name === name
    repo.branch = name
    repo.detached = false
  },
  gitCreateBranch: async (workspaceRoot, name, checkout = true) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const trimmed = name.trim()
    if (!trimmed) throw new Error('invalid branch name')
    const created: GitBranchInfo = {
      name: trimmed,
      isCurrent: checkout,
      upstream: null,
      shortSha: repo.headShort ?? null,
    }
    repo.branches = repo.branches ?? []
    if (checkout) {
      for (const b of repo.branches) b.isCurrent = false
      repo.branch = trimmed
      repo.detached = false
    }
    repo.branches.push(created)
    return { ...created }
  },
  gitFetch: async (workspaceRoot) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    return {
      summary: `Fetched ${repo.branch ?? 'main'}`,
      updated: true,
      headShort: repo.headShort ?? null,
    }
  },
  gitPull: async (workspaceRoot) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const updated = (repo.behind ?? 0) > 0
    repo.behind = 0
    return {
      summary: updated ? `Fast-forwarded ${repo.branch ?? 'main'}` : 'Already up to date',
      updated,
      headShort: repo.headShort ?? null,
    }
  },
  gitPush: async (workspaceRoot) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    repo.ahead = 0
    return {
      summary: `Pushed ${repo.branch ?? 'main'}`,
      updated: true,
      headShort: repo.headShort ?? null,
    }
  },
  gitFileDiff: async (workspaceRoot, relPath, staged) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const key = `${staged ? 'staged' : 'working'}:${relPath}`
    const seeded = repo.diffs?.[key] ?? repo.diffs?.[relPath]
    if (seeded)
      return { ...seeded, hunks: seeded.hunks.map((h) => ({ ...h, lines: [...h.lines] })) }
    return {
      path: relPath,
      staged,
      status: 'M',
      isBinary: false,
      isTooLarge: false,
      added: 0,
      deleted: 0,
      headShort: repo.headShort ?? null,
      oldLabel: staged ? 'HEAD' : 'Index',
      newLabel: staged ? 'Staged' : 'Working Tree',
      hunks: [],
    }
  },
  codexProbe: async (): Promise<CodexProbeResult> => ({
    available: browserMockCodex.available,
    binaryPath: browserMockCodex.binaryPath,
    version: browserMockCodex.version,
    error: browserMockCodex.available ? null : browserMockCodex.error,
    availableInstallers: [...browserMockCodex.availableInstallers],
  }),
  codexInstall: async (method): Promise<CodexInstallStarted> => {
    if (method !== 'npm' && method !== 'brew') {
      throw new Error(`unsupported install method '${String(method)}'`)
    }
    if (!browserMockCodex.availableInstallers.includes(method)) {
      throw new Error(`${method} was not found in browser mock`)
    }
    browserMockCodex.installCalls.push(method)
    const commandPreview =
      method === 'npm' ? 'npm install -g @openai/codex' : 'brew install --cask codex'
    browserMockCodex.onInstall?.(method)
    return { method, commandPreview }
  },
  codexCancelInstall: async () => {
    browserMockCodex.cancelInstallCount += 1
  },
  codexConnect: async (workspaceRoot): Promise<CodexConnectionInfo> => {
    if (!browserMockCodex.available) {
      throw new Error(browserMockCodex.error ?? 'codex CLI not found')
    }
    browserMockCodex.connected = true
    browserMockCodex.workspaceRoot = workspaceRoot
    const info: CodexConnectionInfo = {
      connected: true,
      workspaceRoot,
      binaryPath: browserMockCodex.binaryPath ?? '/mock/bin/codex',
      serverName: 'codex-app-server',
      serverVersion: browserMockCodex.version ?? '0.180.0-mock',
    }
    emitBrowserMockCodexEvent({
      type: 'connectionState',
      connected: true,
      workspaceRoot,
      serverVersion: info.serverVersion,
      reason: null,
    })
    return info
  },
  codexDisconnect: async () => {
    const prevRoot = browserMockCodex.workspaceRoot
    browserMockCodex.connected = false
    browserMockCodex.workspaceRoot = null
    emitBrowserMockCodexEvent({
      type: 'connectionState',
      connected: false,
      workspaceRoot: prevRoot,
      serverVersion: null,
      reason: 'disconnected',
    })
  },
  codexModelList: async () => {
    if (!browserMockCodex.connected) throw new Error('codex app-server is not connected')
    return browserMockCodex.models.map((m) => ({ ...m }))
  },
  codexThreadList: async () => {
    if (!browserMockCodex.connected) throw new Error('codex app-server is not connected')
    return browserMockCodex.threads.map((t) => ({ ...t }))
  },
  codexThreadStart: async (workspaceRoot) => {
    if (!browserMockCodex.connected) throw new Error('codex app-server is not connected')
    const id = `thread-${browserMockCodex.nextThreadSeq++}`
    const thread: CodexThreadSummary = {
      id,
      title: 'New thread',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      cwd: workspaceRoot,
    }
    browserMockCodex.threads.unshift(thread)
    return { ...thread }
  },
  codexTurnStart: async (threadId, input, contextFiles, model, approvalPolicy) => {
    if (!browserMockCodex.connected) throw new Error('codex app-server is not connected')
    const turnId = `turn-${browserMockCodex.nextTurnSeq++}`
    browserMockCodex.onTurnStart?.({
      threadId,
      input,
      contextFiles,
      model,
      approvalPolicy,
      turnId,
    })
    return { threadId, turnId, status: 'in_progress' }
  },
  codexTurnInterrupt: async (threadId, turnId) => {
    browserMockCodex.interruptedTurns.push({ threadId, turnId })
  },
  codexRespondApproval: async (requestId, decision) => {
    browserMockCodex.approvalDecisions.push({ requestId, decision })
    emitBrowserMockCodexEvent({
      type: 'approvalResolved',
      requestId,
      decision,
    })
  },
  onCodexEvent: (cb) => {
    browserCodexListeners.add(cb)
    return () => {
      browserCodexListeners.delete(cb)
    }
  },
  gitIgnoreAppend: async (workspaceRoot, pattern) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    if (/[\0\r\n]/.test(pattern)) {
      throw new Error('invalid .gitignore pattern: control characters are not allowed')
    }
    const trimmed = pattern.replace(/\\/g, '/').trim()
    if (!trimmed) throw new Error('invalid .gitignore pattern: pattern cannot be empty')
    if (trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) {
      throw new Error('pattern must be relative to workspace root')
    }
    const trailingSlash = trimmed.endsWith('/')
    let rest = trimmed
    while (rest.startsWith('./')) rest = rest.slice(2)
    const parts: string[] = []
    for (const seg of rest.split('/')) {
      if (!seg) continue
      if (seg === '.' || seg === '..') {
        throw new Error('path traversal is not allowed in .gitignore pattern')
      }
      if (parts.length === 0 && seg.toLowerCase() === '.git') {
        throw new Error('cannot add .git internals to .gitignore')
      }
      parts.push(seg)
    }
    if (parts.length === 0) throw new Error('invalid .gitignore pattern')
    const normalized = trailingSlash ? `${parts.join('/')}/` : parts.join('/')
    repo.gitignore = repo.gitignore ?? []
    if (repo.gitignore.some((line) => line.trim() === normalized)) {
      return { added: false, pattern: normalized }
    }
    repo.gitignore.push(normalized)
    if (trailingSlash) {
      repo.untracked = repo.untracked.filter((f) => !f.path.startsWith(normalized))
    } else {
      repo.untracked = repo.untracked.filter((f) => f.path !== normalized)
    }
    return { added: true, pattern: normalized }
  },
  gitUndoLastCommit: async (workspaceRoot) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    if (repo.detached) throw new Error('cannot undo last commit while HEAD is detached')
    if (repo.recentCommits.length === 0) {
      throw new Error('cannot undo last commit: repository has no commits yet')
    }
    if (repo.recentCommits.length < 2) {
      throw new Error('cannot undo initial commit: HEAD has no parent commit')
    }
    const undone = repo.recentCommits.shift()!
    const nextHead = repo.recentCommits[0]
    repo.headShort = nextHead.shortSha
    if ((repo.ahead ?? 0) > 0) repo.ahead = (repo.ahead ?? 1) - 1
    return {
      undoneSha: undone.sha,
      undoneShortSha: undone.shortSha,
      undoneMessage: undone.message,
      headShort: nextHead.shortSha,
    }
  },
  gitLog: async (workspaceRoot, skip = 0, limit = 30) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const all: GitLogEntry[] = repo.logCommits
      ? repo.logCommits.map((c) => ({ ...c }))
      : repo.recentCommits.map((c) => ({
          sha: c.sha,
          shortSha: c.shortSha,
          title: c.message,
          body: '',
          author: c.author,
          timestamp: c.timestamp,
          filesChanged: 1,
        }))
    const page = all.slice(skip, skip + limit)
    return {
      commits: page,
      hasMore: skip + limit < all.length,
    }
  },
  gitCommitDiff: async (workspaceRoot, sha, relPath = null) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const seeded = repo.commitDiffs?.[sha] ?? repo.commitDiffs?.[sha.slice(0, 7)]
    if (seeded) {
      const targetPath = relPath ?? seeded.files[0]?.path ?? null
      const diffKey = targetPath ? `commit:${seeded.sha}:${targetPath}` : ''
      const fileDiff =
        (diffKey && repo.diffs?.[diffKey]) ||
        (seeded.selectedFile && (!targetPath || seeded.selectedFile.path === targetPath)
          ? seeded.selectedFile
          : null)
      return {
        ...seeded,
        files: seeded.files.map((f) => ({ ...f })),
        selectedFile: fileDiff
          ? { ...fileDiff, hunks: fileDiff.hunks.map((h) => ({ ...h, lines: [...h.lines] })) }
          : null,
      }
    }
    const shortSha = sha.slice(0, 7)
    return {
      sha,
      shortSha,
      title: 'Commit',
      body: '',
      author: 'Pica',
      timestamp: Math.floor(Date.now() / 1000),
      files: [],
      selectedFile: null,
    }
  },
  gitStashList: async (workspaceRoot) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    return (repo.stashes ?? []).map((s, idx) => ({ ...s, index: idx }))
  },
  gitStashSave: async (workspaceRoot, message = null, includeUntracked = false) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const hasTracked = repo.staged.length > 0 || repo.unstaged.length > 0
    const hasUntracked = includeUntracked && repo.untracked.length > 0
    if (!hasTracked && !hasUntracked) {
      throw new Error('nothing to stash: working tree has no local changes')
    }
    const seq = browserGitStashSeq++
    const sha = `st${String(seq).padStart(38, '0')}`
    const entry: GitStashEntry = {
      index: 0,
      sha,
      shortSha: sha.slice(0, 7),
      message: `On ${repo.branch ?? 'main'}: ${message?.trim() || 'WIP'}`,
    }
    repo.staged = []
    repo.unstaged = []
    if (includeUntracked) repo.untracked = []
    repo.stashes = [entry, ...(repo.stashes ?? [])].map((s, idx) => ({ ...s, index: idx }))
    return { ...entry }
  },
  gitStashApply: async (workspaceRoot, index) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const list = repo.stashes ?? []
    if (index < 0 || index >= list.length) {
      throw new Error(`stash index ${index} out of range (total: ${list.length})`)
    }
  },
  gitStashPop: async (workspaceRoot, index) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const list = repo.stashes ?? []
    if (index < 0 || index >= list.length) {
      throw new Error(`stash index ${index} out of range (total: ${list.length})`)
    }
    list.splice(index, 1)
    repo.stashes = list.map((s, idx) => ({ ...s, index: idx }))
  },
  gitStashDrop: async (workspaceRoot, index) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const list = repo.stashes ?? []
    if (index < 0 || index >= list.length) {
      throw new Error(`stash index ${index} out of range (total: ${list.length})`)
    }
    list.splice(index, 1)
    repo.stashes = list.map((s, idx) => ({ ...s, index: idx }))
  },
  gitStageHunk: async (workspaceRoot, relPath, hunkIndex) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const key = `working:${relPath}`
    const diff = repo.diffs?.[key] ?? repo.diffs?.[relPath]
    if (diff) {
      if (hunkIndex < 0 || hunkIndex >= diff.hunks.length) {
        throw new Error(`hunk index ${hunkIndex} out of range (total: ${diff.hunks.length})`)
      }
      diff.hunks.splice(hunkIndex, 1)
      if (diff.hunks.length === 0) {
        repo.unstaged = repo.unstaged.filter((f) => f.path !== relPath)
      }
    }
  },
  gitUnstageHunk: async (workspaceRoot, relPath, hunkIndex) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const key = `staged:${relPath}`
    const diff = repo.diffs?.[key] ?? repo.diffs?.[relPath]
    if (diff) {
      if (hunkIndex < 0 || hunkIndex >= diff.hunks.length) {
        throw new Error(`hunk index ${hunkIndex} out of range (total: ${diff.hunks.length})`)
      }
      diff.hunks.splice(hunkIndex, 1)
      if (diff.hunks.length === 0) {
        repo.staged = repo.staged.filter((f) => f.path !== relPath)
      }
    }
  },
  gitDiscardHunk: async (workspaceRoot, relPath, hunkIndex) => {
    const repo = browserMockGitRepos.get(browserGitRepoKey(workspaceRoot))
    if (!repo) throw new Error('not a git repository')
    const key = `working:${relPath}`
    const diff = repo.diffs?.[key] ?? repo.diffs?.[relPath]
    if (diff) {
      if (hunkIndex < 0 || hunkIndex >= diff.hunks.length) {
        throw new Error(`hunk index ${hunkIndex} out of range (total: ${diff.hunks.length})`)
      }
      diff.hunks.splice(hunkIndex, 1)
      if (diff.hunks.length === 0) {
        repo.unstaged = repo.unstaged.filter((f) => f.path !== relPath)
      }
    }
  },
  antigravityProbe: async () => ({
    available: false,
    binaryPath: null,
    version: null,
    authenticated: false,
    installHint: 'npm install -g @google/antigravity-cli || brew install antigravity-cli',
  }),
  antigravityConnect: async (workspaceRoot) => {
    const summary: AntigravitySessionSummary = {
      sessionId: 'mock-agy-session-1',
      title: 'Session mock-agy',
      cwd: workspaceRoot,
      updatedAt: null,
      availableModels: [],
      currentModelId: null,
    }
    browserMockAntigravitySessions.set(summary.sessionId, summary)
    emitBrowserAntigravityEvent({ type: 'statusChanged', status: 'connected', message: null })
    return {
      connected: true,
      workspaceRoot,
      protocolVersion: 1,
      agentName: 'Antigravity ACP (Browser Mock)',
      agentVersion: '1.6.1-mock',
      sandboxEnabled: true,
      sessionId: summary.sessionId,
      sessions: Array.from(browserMockAntigravitySessions.values()),
      availableModels: [],
      currentModelId: null,
      availableModes: [],
      currentModeId: null,
    }
  },
  antigravityDisconnect: async () => {
    emitBrowserAntigravityEvent({ type: 'statusChanged', status: 'disconnected', message: null })
  },
  antigravitySessionNew: async (workspaceRoot) => {
    const id = `mock-agy-session-${++browserAntigravitySeq}`
    const summary: AntigravitySessionSummary = {
      sessionId: id,
      title: `Session ${id.slice(-4)}`,
      cwd: workspaceRoot,
      updatedAt: null,
      availableModels: [],
      currentModelId: null,
    }
    browserMockAntigravitySessions.set(id, summary)
    return summary
  },
  antigravitySessionList: async () => Array.from(browserMockAntigravitySessions.values()),
  antigravitySessionLoad: async (workspaceRoot, sessionId) => {
    const existing = browserMockAntigravitySessions.get(sessionId)
    return {
      sessionId,
      title: existing?.title ?? `Session ${sessionId.slice(0, 8)}`,
      cwd: existing?.cwd ?? workspaceRoot,
      availableModels: existing?.availableModels ?? [],
      currentModelId: existing?.currentModelId ?? null,
      availableModes: existing?.availableModes ?? [],
      currentModeId: existing?.currentModeId ?? null,
      messages: [],
    }
  },
  antigravitySetConfig: async () => {},
  antigravityPromptStart: async (_workspaceRoot, sessionId, prompt) => {
    const turnId = `mock-turn-${++browserAntigravityTurnSeq}`
    queueMicrotask(() => {
      emitBrowserAntigravityEvent({
        type: 'assistantDelta',
        sessionId,
        turnId,
        delta: `Mock Antigravity response to: ${prompt}`,
      })
      emitBrowserAntigravityEvent({
        type: 'turnCompleted',
        sessionId,
        turnId,
        stopReason: 'end_turn',
      })
    })
    return { turnId, sessionId }
  },
  antigravityPromptCancel: async () => {},
  antigravityRespondPermission: async () => {},
  onAntigravityEvent: (cb) => {
    browserAntigravityListeners.add(cb)
    return () => browserAntigravityListeners.delete(cb)
  },
}

const browserMockAntigravitySessions = new Map<string, AntigravitySessionSummary>()
const browserAntigravityListeners = new Set<(event: AntigravityEvent) => void>()
let browserAntigravitySeq = 1
let browserAntigravityTurnSeq = 0

function emitBrowserAntigravityEvent(event: AntigravityEvent): void {
  for (const listener of browserAntigravityListeners) {
    listener(event)
  }
}

export interface BrowserMockTableSheetFixture {
  name: string
  rows: string[][]
  hasFormulas?: boolean
  formulaCount?: number
}

export interface BrowserMockTableFixture {
  format: TableFormat
  delimiter?: string | null
  hasBom?: boolean
  readOnly?: boolean
  readOnlyReason?: TableReadOnlyReason | null
  sheets: BrowserMockTableSheetFixture[]
}

interface BrowserMockTableSheetState {
  name: string
  rows: string[][]
  hasFormulas: boolean
  formulaCount: number
  sort: TableSortSpec | null
  filters: TableFilterSpec[]
  preserveHeaderRow: boolean
  viewRows: number[] | null
}

interface BrowserMockTableSession {
  id: string
  path: string
  format: TableFormat
  delimiter: string | null
  hasBom: boolean
  readOnly: boolean
  readOnlyReason: TableReadOnlyReason | null
  hasFormulas: boolean
  formulaCount: number
  dirty: boolean
  sheets: BrowserMockTableSheetState[]
}

const browserMockTables = new Map<string, BrowserMockTableFixture>()
const browserMockTableSessions = new Map<string, BrowserMockTableSession>()
let browserTableSeq = 0

export function registerBrowserMockTable(path: string, fixture: BrowserMockTableFixture): void {
  browserMockTables.set(path, fixture)
}

export function getBrowserMockTable(path: string): BrowserMockTableFixture | undefined {
  return browserMockTables.get(path)
}

export function clearBrowserMockTables(): void {
  browserMockTables.clear()
  browserMockTableSessions.clear()
  browserTableSeq = 0
}

function requireBrowserTableSession(sessionId: string): BrowserMockTableSession {
  const s = browserMockTableSessions.get(sessionId)
  if (!s) throw new Error(`TABLE_NOT_FOUND: session '${sessionId}'`)
  return s
}

function browserSheetColCount(sheet: BrowserMockTableSheetState): number {
  let max = 0
  for (const r of sheet.rows) if (r.length > max) max = r.length
  return max
}

function toBrowserSheetMeta(sheet: BrowserMockTableSheetState, index: number): TableSheetMeta {
  return {
    index,
    name: sheet.name,
    rowCount: sheet.rows.length,
    colCount: browserSheetColCount(sheet),
    hasFormulas: sheet.hasFormulas,
    formulaCount: sheet.formulaCount,
  }
}

function toBrowserTableOpenInfo(sess: BrowserMockTableSession): TableOpenInfo {
  return {
    sessionId: sess.id,
    path: sess.path,
    format: sess.format,
    delimiter: sess.delimiter,
    hasBom: sess.hasBom,
    readOnly: sess.readOnly,
    readOnlyReason: sess.readOnlyReason,
    hasFormulas: sess.hasFormulas,
    formulaCount: sess.formulaCount,
    dirty: sess.dirty,
    sheets: sess.sheets.map((s, idx) => toBrowserSheetMeta(s, idx)),
  }
}

function inferBrowserTableFormat(path: string): TableFormat {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'csv' || ext === 'tsv' || ext === 'xlsx' || ext === 'xls' || ext === 'ods') {
    return ext
  }
  throw new Error(`TABLE_UNSUPPORTED_FORMAT: .${ext}`)
}

function compareBrowserCells(a: string, b: string, dir: 'asc' | 'desc'): number {
  const ta = a.trim()
  const tb = b.trim()
  if (ta === '' && tb === '') return 0
  if (ta === '') return 1
  if (tb === '') return -1
  const na = Number(ta)
  const nb = Number(tb)
  const aNum = Number.isFinite(na)
  const bNum = Number.isFinite(nb)
  let cmp = 0
  if (aNum && bNum) cmp = na - nb
  else if (aNum) cmp = -1
  else if (bNum) cmp = 1
  else cmp = ta.toLowerCase().localeCompare(tb.toLowerCase()) || a.localeCompare(b)
  return dir === 'asc' ? cmp : -cmp
}

function applyBrowserTableQuery(
  sheet: BrowserMockTableSheetState,
  sort: TableSortSpec | null,
  filters: TableFilterSpec[],
  preserveHeaderRow: boolean,
): void {
  const activeFilters = filters.filter((f) => f.value.length > 0)
  sheet.sort = sort
  sheet.filters = activeFilters
  sheet.preserveHeaderRow = preserveHeaderRow
  if (!sort && activeFilters.length === 0) {
    sheet.viewRows = null
    return
  }
  const hasHeader = preserveHeaderRow && sheet.rows.length > 0
  const start = hasHeader ? 1 : 0
  const matched: number[] = []
  for (let i = start; i < sheet.rows.length; i++) {
    const row = sheet.rows[i]
    let ok = true
    for (const f of activeFilters) {
      const cell = (row[f.col] ?? '').toLowerCase()
      const needle = f.value.toLowerCase()
      if (f.op === 'contains' ? !cell.includes(needle) : cell.trim() !== needle.trim()) {
        ok = false
        break
      }
    }
    if (ok) matched.push(i)
  }
  if (sort) {
    matched.sort((ia, ib) => {
      const ca = sheet.rows[ia][sort.col] ?? ''
      const cb = sheet.rows[ib][sort.col] ?? ''
      return compareBrowserCells(ca, cb, sort.direction) || ia - ib
    })
  }
  sheet.viewRows = hasHeader ? [0, ...matched] : matched
}

function readBrowserTableWindow(
  sheet: BrowserMockTableSheetState,
  sheetIndex: number,
  rowOffset: number,
  rowLimit: number,
  colOffset: number,
  colLimit: number,
): TableWindowResult {
  const totalRows = sheet.viewRows ? sheet.viewRows.length : sheet.rows.length
  const totalCols = browserSheetColCount(sheet)
  const end = Math.min(totalRows, rowOffset + Math.min(rowLimit, 1000))
  const rows: string[][] = []
  const sourceRowIndices: number[] = []
  for (let i = rowOffset; i < end; i++) {
    const srcIdx = sheet.viewRows ? sheet.viewRows[i] : i
    const raw = sheet.rows[srcIdx] ?? []
    rows.push(raw.slice(colOffset, colOffset + Math.min(colLimit, 512)))
    sourceRowIndices.push(srcIdx)
  }
  return {
    sheetIndex,
    rowOffset,
    colOffset,
    totalRows,
    rawRowCount: sheet.rows.length,
    totalCols,
    rows,
    sourceRowIndices,
  }
}
