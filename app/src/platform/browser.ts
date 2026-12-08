import type { AnnotationRecord, Platform, PlatformOS } from './types'

const moduleLoad = performance.now()

export const SAMPLE_DOC = `# Welcome to Workbench

This is a **clean-room** Markdown editor skeleton. It hides *inline syntax* while you read, and reveals it when your caret steps inside — try clicking inside the **bold** words in this sentence.

## Things to try

- Press \`Cmd-/\` to toggle source mode
- A [link with a title](https://example.com "Example") and ~~strikethrough~~
- Inline \`code\` spans render without their backticks

> The document you are editing *is* the Markdown source. There is no second model to keep in sync.

1. Open a file with Cmd-O
2. Save it back with Cmd-S

## Tasks

- [ ] an unchecked task — click the box to toggle it
- [x] a checked task
`

function detectOS(): PlatformOS {
  const ua = navigator.userAgent
  if (/mac/i.test(ua)) return 'mac'
  if (/win/i.test(ua)) return 'windows'
  return 'linux'
}

const noopUnsub = (): (() => void) => () => {}
const browserMetaDocs = new Map<string, string>()
const browserReadingStates = new Map<string, unknown>()
const browserAnnotations = new Map<string, AnnotationRecord>()
let browserMetaSeq = 0
let browserAnnotSeq = 0

export const browserPlatform: Platform = {
  listWorkspaceFiles: async () => [],
  sessionSave: async () => {},
  sessionLoad: async () => null,
  restoreWindowGeometry: async () => {},
  windowGeometry: async () => ({ x: 0, y: 0, w: 1280, h: 800 }),
  searchWorkspace: async () => {},
  onSearchResult: noopUnsub,
  onSearchDone: noopUnsub,
  kind: 'browser',
  os: detectOS(),
  readTextFile: async () => SAMPLE_DOC,
  writeTextFile: async () => {},
  openMarkdownDialog: async () => null,
  saveMarkdownDialog: async () => null,
  saveExportDialog: async () => null,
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
  onMenuCommand: () => () => {},
  localImageUrl: () => null,
  pdfFileUrl: () => null,
  setDocumentState: async () => {},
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
  onWindowBlur: () => () => {},
  openFolderDialog: async () => null,
  listDir: async () => [],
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
    return { id, possiblyOutdated: false }
  },
  onMetadataDocumentUpdated: noopUnsub,
  metadataReadingStateGet: async (documentId) => browserReadingStates.get(documentId) ?? null,
  metadataReadingStateSet: async (documentId, json) => {
    browserReadingStates.set(documentId, json)
  },
  metadataAnnotationsList: async (documentId) =>
    Array.from(browserAnnotations.values())
      .filter((a) => a.documentId === documentId)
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
  metadataAnnotationDelete: async (id) => {
    browserAnnotations.delete(id)
  },
}
