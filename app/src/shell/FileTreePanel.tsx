// Files tab of the home panel: lazy workspace tree with Scheme 1 classic
// cascading context menu (Issue #316), inline create/rename rows with IME
// guard, open/dirty status dots, and #305 hover quick-copy path icon button.
import { t } from '../i18n'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getUi, notifyError, notifySuccess, openConfirmDialog, setUi, subscribeUi } from './uiStore'
import { getGitState, subscribeGit } from './gitStore'
import { classifyFileIcon, computeRelativePath, type TreeRow } from './fileTree'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'
import { normalizePath } from './cardManager'
import { platform } from '../platform'
import { runCommand, activeScopes } from '../commands'
import { copyPathToClipboard } from './copyPath'
import {
  buildStarterContent,
  clearTreeClipboard,
  computeStemSelectionRange,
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
  type EntryNameError,
  type NewEntryKind,
} from './fileTreeActions'
import {
  FileTreeContextMenu,
  type FileTreeContextTarget,
  type FileTreeMenuAction,
} from './FileTreeContextMenu'
import { sendToAgent, type AgentContextAttachment } from './agentHandoff'
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Folder,
  FolderOpen,
  Icon,
  MarkdownBadgeIcon,
  Network,
  PenTool,
  Table,
} from '../ui/Icon'
import { EmptyState } from '../ui/EmptyState'

function FileTypeIcon({ name }: { name: string }) {
  const kind = classifyFileIcon(name)
  switch (kind) {
    case 'markdown':
      return (
        <span className="wb-treeicon wb-treeicon-md" data-filetype="markdown" aria-hidden="true">
          <MarkdownBadgeIcon size={14} />
        </span>
      )
    case 'table':
      return (
        <span className="wb-treeicon wb-treeicon-table" data-filetype="table" aria-hidden="true">
          <Icon icon={Table} size={14} />
        </span>
      )
    case 'drawing':
      return (
        <span
          className="wb-treeicon wb-treeicon-drawing"
          data-filetype="drawing"
          aria-hidden="true"
        >
          <Icon icon={PenTool} size={14} />
        </span>
      )
    case 'mindmap':
      return (
        <span
          className="wb-treeicon wb-treeicon-mindmap"
          data-filetype="mindmap"
          aria-hidden="true"
        >
          <Icon icon={Network} size={14} />
        </span>
      )
    case 'reader':
      return (
        <span className="wb-treeicon wb-treeicon-pdf" data-filetype="reader" aria-hidden="true">
          <Icon icon={BookOpen} size={14} />
        </span>
      )
    default:
      return (
        <span className="wb-treeicon wb-treeicon-file" data-filetype="other" aria-hidden="true">
          <Icon icon={FileText} size={14} />
        </span>
      )
  }
}

function errorTextForName(error: EntryNameError): string {
  switch (error) {
    case 'empty':
      return t('fileTree.error.emptyName')
    case 'dots':
      return t('fileTree.error.dotsName')
    case 'separator':
      return t('fileTree.error.separatorName')
    case 'illegalChars':
      return t('fileTree.error.illegalChars')
  }
}

type InlineEditState =
  | {
      mode: 'create'
      kind: NewEntryKind
      parentDir: string
      depth: number
      initialName: string
    }
  | {
      mode: 'rename'
      path: string
      parentDir: string
      isDir: boolean
      depth: number
      initialName: string
    }

interface InlineTreeInputProps {
  initialName: string
  isDir: boolean
  mode: 'create' | 'rename'
  onCommit: (validName: string) => Promise<boolean>
  onCancel: () => void
}

function InlineTreeInput({ initialName, isDir, mode, onCommit, onCancel }: InlineTreeInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const composingRef = useRef(false)
  const busyRef = useRef(false)
  const cancelledRef = useRef(false)
  const [draft, setDraft] = useState(initialName)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    const [start, end] = computeStemSelectionRange(initialName, isDir)
    try {
      el.setSelectionRange(start, end)
    } catch {
      el.select()
    }
  }, [initialName, isDir])

  const submit = async (fromBlur: boolean) => {
    if (busyRef.current || cancelledRef.current) return
    const trimmed = draft.trim()
    if (!trimmed) {
      if (fromBlur) {
        cancelledRef.current = true
        onCancel()
      } else {
        setErrorMsg(errorTextForName('empty'))
      }
      return
    }
    if (mode === 'rename' && trimmed === initialName) {
      cancelledRef.current = true
      onCancel()
      return
    }
    const validation = validateEntryName(draft)
    if (!validation.ok) {
      if (fromBlur) {
        cancelledRef.current = true
        onCancel()
      } else {
        setErrorMsg(errorTextForName(validation.error))
      }
      return
    }
    busyRef.current = true
    setErrorMsg(null)
    try {
      const ok = await onCommit(validation.name)
      if (!ok) {
        busyRef.current = false
        inputRef.current?.focus({ preventScroll: true })
      }
    } catch {
      busyRef.current = false
    }
  }

  return (
    <div
      className="wb-tree-inline-box"
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <input
        ref={inputRef}
        type="text"
        className={`wb-tree-inline-input${errorMsg ? ' is-error' : ''}`}
        data-testid="filetree-inline-input"
        aria-label={
          mode === 'create' ? t('fileTree.inline.createAria') : t('fileTree.inline.renameAria')
        }
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value)
          if (errorMsg) setErrorMsg(null)
        }}
        onCompositionStart={() => {
          composingRef.current = true
        }}
        onCompositionEnd={() => {
          composingRef.current = false
        }}
        onKeyDown={(e) => {
          if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            void submit(false)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            cancelledRef.current = true
            onCancel()
          }
        }}
        onBlur={() => {
          void submit(true)
        }}
      />
      {errorMsg && (
        <div className="wb-tree-inline-error" role="alert" data-testid="filetree-inline-error">
          {errorMsg}
        </div>
      )}
    </div>
  )
}

export function FileTreePanel(props: {
  controller: WorkspaceController
  manager: CardManager
  onOpenTerminalInDir?: (dir: string) => void
}) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const git = useSyncExternalStore(subscribeGit, getGitState)
  const clipboard = useSyncExternalStore(subscribeTreeClipboard, getTreeClipboard)
  void ui.treeVersion // re-render trigger
  const [, setCardTick] = useState(0)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const [revealedPath, setRevealedPath] = useState<string | null>(null)
  const revealedTimerRef = useRef<number | null>(null)
  const lastRevealSeqRef = useRef(0)
  const treeContainerRef = useRef<HTMLDivElement | null>(null)
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
    target: FileTreeContextTarget
  } | null>(null)
  const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null)

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      if (revealedTimerRef.current !== null) {
        window.clearTimeout(revealedTimerRef.current)
      }
    }
  }, [])

  // Live-sync open & dirty status dots without touching stage or whole-doc state.
  useEffect(() => {
    const bump = () => setCardTick((n) => n + 1)
    const u1 = props.manager.onChange?.(bump)
    const u2 = props.manager.onCardEvent?.(bump)
    return () => {
      u1?.()
      u2?.()
    }
  }, [props.manager])

  const os = platform.os

  // Handle cross-panel "Reveal in File Tree" requests (Issue #330):
  // expand all ancestor folders, highlight the target row briefly, and scroll into view.
  useEffect(() => {
    const req = ui.revealTreeRequest
    if (!req || !ui.workspaceRoot || req.seq === lastRevealSeqRef.current) return
    lastRevealSeqRef.current = req.seq
    const targetNorm = normalizePath(req.path, os)
    let cancelled = false

    const reveal = async () => {
      const rootPath = ui.workspaceRoot
      if (!rootPath) return
      const rel = computeRelativePath(rootPath, req.path)
      if (rel && rel !== req.path) {
        const segs = rel.replace(/\\/g, '/').split('/').filter(Boolean)
        let cur = rootPath
        let expandedAny = false
        for (let i = 0; i < segs.length - 1; i++) {
          cur = joinTreePath(cur, segs[i], os)
          if (!props.controller.tree.isExpanded(cur)) {
            await props.controller.tree.expand(cur)
            expandedAny = true
          }
        }
        if (expandedAny && !cancelled) {
          setUi({ treeVersion: getUi().treeVersion + 1 })
        }
      }
      if (cancelled) return
      setRevealedPath(targetNorm)
      if (revealedTimerRef.current !== null) {
        window.clearTimeout(revealedTimerRef.current)
      }
      revealedTimerRef.current = window.setTimeout(() => {
        revealedTimerRef.current = null
        setRevealedPath(null)
      }, 1800)

      requestAnimationFrame(() => {
        if (cancelled) return
        const rootEl = treeContainerRef.current
        if (!rootEl) return
        const nodes = rootEl.querySelectorAll<HTMLElement>('[data-tree-path]')
        for (const el of nodes) {
          const p = el.dataset.treePath
          if (p && normalizePath(p, os) === targetNorm) {
            el.scrollIntoView?.({ block: 'nearest' })
            break
          }
        }
      })
    }

    void reveal()
    return () => {
      cancelled = true
    }
  }, [ui.revealTreeRequest, ui.workspaceRoot, props.controller, os])

  const refreshTreeAfterOp = async (dir?: string) => {
    if (typeof props.controller.refreshTree === 'function') {
      await props.controller.refreshTree(dir)
      return
    }
    if (dir) {
      await props.controller.tree.refreshDir(dir)
    } else if (typeof props.controller.tree.refreshAllLoaded === 'function') {
      await props.controller.tree.refreshAllLoaded()
    } else if (ui.workspaceRoot) {
      await props.controller.tree.refreshDir(ui.workspaceRoot)
    }
    setUi({ treeVersion: getUi().treeVersion + 1 })
  }

  const triggerQuickCopy = async (path: string, relative: boolean) => {
    const target = relative ? computeRelativePath(ui.workspaceRoot ?? '', path) : path
    const ok = await copyPathToClipboard(target, relative ? 'relative' : 'absolute')
    if (!ok) return
    setCopiedPath(path)
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      setCopiedPath(null)
    }, 1200)
  }

  const openTerminalIn = (dir: string) => {
    if (props.onOpenTerminalInDir) {
      props.onOpenTerminalInDir(dir)
    } else {
      void props.manager.openKind?.('terminal', { cwd: dir })
    }
  }

  const startInlineCreate = async (entryKind: NewEntryKind, parentDir: string, depth: number) => {
    if (ui.workspaceRoot && normalizePath(parentDir, os) !== normalizePath(ui.workspaceRoot, os)) {
      await props.controller.tree.expand(parentDir)
      setUi({ treeVersion: getUi().treeVersion + 1 })
    }
    const initialName = defaultNameForNewEntry(entryKind, {
      untitled: t('fileTree.inline.defaultFileBase'),
      newFolder: t('fileTree.inline.defaultFolderName'),
    })
    setInlineEdit({
      mode: 'create',
      kind: entryKind,
      parentDir,
      depth,
      initialName,
    })
  }

  const commitInlineCreate = async (
    state: Extract<InlineEditState, { mode: 'create' }>,
    validName: string,
  ): Promise<boolean> => {
    try {
      if (state.kind === 'folder') {
        const targetPath = joinTreePath(state.parentDir, validName, os)
        await platform.createDir(targetPath)
        setInlineEdit(null)
        await refreshTreeAfterOp(state.parentDir)
        notifySuccess(t('fileTree.toast.folderCreated', { name: validName }))
        return true
      }
      const finalName = ensureExtensionForNewFile(state.kind, validName)
      const targetPath = joinTreePath(state.parentDir, finalName, os)
      const starter = buildStarterContent(state.kind, finalName)
      const created = await platform.createTextFileIfAbsent(targetPath, starter)
      if (!created) {
        notifyError(t('fileTree.error.alreadyExists', { name: finalName }))
        return false
      }
      setInlineEdit(null)
      await refreshTreeAfterOp(state.parentDir)
      await props.manager.open(targetPath, { mode: 'split' })
      notifySuccess(t('fileTree.toast.fileCreated', { name: finalName }))
      return true
    } catch (err) {
      notifyError(
        t('fileTree.error.createFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      )
      return false
    }
  }

  const commitInlineRename = async (
    state: Extract<InlineEditState, { mode: 'rename' }>,
    validName: string,
  ): Promise<boolean> => {
    const destPath = joinTreePath(state.parentDir, validName, os)
    try {
      const wasExpanded = state.isDir && props.controller.tree.isExpanded(state.path)
      const newPath = await platform.renameEntry(state.path, destPath)
      setInlineEdit(null)
      if (typeof props.manager.rebindCardsForRename === 'function') {
        await props.manager.rebindCardsForRename(state.path, newPath, state.isDir)
      }
      const clip = getTreeClipboard()
      if (clip) {
        const remapped = remapPathAfterRename(clip.path, state.path, newPath, state.isDir, os)
        if (remapped) {
          setTreeClipboard({ ...clip, path: remapped })
        }
      }
      if (wasExpanded) {
        props.controller.tree.collapse(state.path)
        await props.controller.tree.expand(newPath)
      }
      await refreshTreeAfterOp()
      notifySuccess(t('fileTree.toast.renamed', { name: validName }))
      return true
    } catch (err) {
      notifyError(
        t('fileTree.error.renameFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      )
      return false
    }
  }

  const handleTrashTarget = async (
    target: Extract<FileTreeContextTarget, { kind: 'file' | 'folder' }>,
  ) => {
    const isDir = target.kind === 'folder'
    const affected = props.manager.findCardsAffectedByPath?.(target.path, isDir) ?? []
    const dirtyCount = affected.filter((c) => c.dirty()).length
    const message =
      dirtyCount > 0
        ? t('fileTree.trashConfirm.messageDirty', { name: target.name, count: dirtyCount })
        : isDir
          ? t('fileTree.trashConfirm.messageFolder', { name: target.name })
          : t('fileTree.trashConfirm.messageFile', { name: target.name })

    const confirmed = await openConfirmDialog({
      title: t('fileTree.trashConfirm.title'),
      message,
      confirmLabel: t('fileTree.menu.moveToTrash'),
      cancelLabel: t('dialog.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return

    try {
      await platform.trashEntry(target.path)
      props.manager.closeCardsForTrashedPath?.(target.path, isDir)
      const clip = getTreeClipboard()
      if (clip && isPathAffectedByTarget(clip.path, target.path, isDir, os)) {
        clearTreeClipboard()
      }
      await refreshTreeAfterOp(target.parentDir)
      notifySuccess(t('fileTree.toast.trashed', { name: target.name }))
    } catch (err) {
      notifyError(
        t('fileTree.error.trashFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      )
    }
  }

  const handleMenuAction = async (action: FileTreeMenuAction) => {
    const current = contextMenu
    setContextMenu(null)
    if (!current || !ui.workspaceRoot) return
    const target = current.target

    switch (action.type) {
      case 'new': {
        if (target.kind === 'folder') {
          await startInlineCreate(action.entryKind, target.path, target.depth + 1)
        } else if (target.kind === 'file') {
          await startInlineCreate(action.entryKind, target.parentDir, target.depth)
        } else {
          await startInlineCreate(action.entryKind, target.rootPath, 0)
        }
        return
      }
      case 'open-split': {
        if (target.kind === 'file') {
          await props.manager.open(target.path, { mode: 'split' })
        }
        return
      }
      case 'open-terminal': {
        const dir = target.kind === 'folder' ? target.path : ui.workspaceRoot
        openTerminalIn(dir)
        return
      }
      case 'rename': {
        if (target.kind === 'file' || target.kind === 'folder') {
          setInlineEdit({
            mode: 'rename',
            path: target.path,
            parentDir: target.parentDir,
            isDir: target.kind === 'folder',
            depth: target.depth,
            initialName: target.name,
          })
        }
        return
      }
      case 'copy': {
        if (target.kind === 'file' || target.kind === 'folder') {
          setTreeClipboard({
            path: target.path,
            name: target.name,
            isDir: target.kind === 'folder',
          })
          notifySuccess(t('fileTree.toast.copiedItem', { name: target.name }))
        }
        return
      }
      case 'duplicate': {
        if (target.kind === 'file' || target.kind === 'folder') {
          try {
            await platform.copyEntry(target.path, target.parentDir, null)
            await refreshTreeAfterOp(target.parentDir)
            notifySuccess(t('fileTree.toast.duplicated', { name: target.name }))
          } catch (err) {
            notifyError(
              t('fileTree.error.copyFailed', {
                error: err instanceof Error ? err.message : String(err),
              }),
            )
          }
        }
        return
      }
      case 'paste': {
        const clip = getTreeClipboard()
        if (!clip) return
        const destDir =
          target.kind === 'folder'
            ? target.path
            : target.kind === 'file'
              ? target.parentDir
              : target.rootPath
        try {
          await platform.copyEntry(clip.path, destDir, null)
          if (target.kind === 'folder') {
            await props.controller.tree.expand(target.path)
          }
          await refreshTreeAfterOp(destDir)
          notifySuccess(t('fileTree.toast.pasted', { name: clip.name }))
        } catch (err) {
          notifyError(
            t('fileTree.error.copyFailed', {
              error: err instanceof Error ? err.message : String(err),
            }),
          )
        }
        return
      }
      case 'trash': {
        if (target.kind === 'file' || target.kind === 'folder') {
          await handleTrashTarget(target)
        }
        return
      }
      case 'refresh': {
        await refreshTreeAfterOp()
        return
      }
      case 'copy-path': {
        const p = target.kind === 'root' ? target.rootPath : target.path
        await copyPathToClipboard(p, 'absolute')
        return
      }
      case 'copy-relative-path': {
        if (target.kind === 'file' || target.kind === 'folder') {
          const rel = computeRelativePath(ui.workspaceRoot, target.path)
          await copyPathToClipboard(rel, 'relative')
        }
        return
      }
      case 'reveal': {
        const p = target.kind === 'root' ? target.rootPath : target.path
        try {
          await platform.revealInFileManager(p)
        } catch (err) {
          notifyError(
            t('fileTree.error.revealFailed', {
              error: err instanceof Error ? err.message : String(err),
            }),
          )
        }
        return
      }
      case 'agent-attach':
      case 'agent-summarize':
      case 'agent-proofread': {
        if (target.kind !== 'file' && target.kind !== 'folder') return
        const rel = computeRelativePath(ui.workspaceRoot, target.path)
        const attachment: AgentContextAttachment = {
          kind: target.kind === 'folder' ? 'directory' : 'file',
          relPath: rel !== target.path ? rel : null,
          absPath: target.path,
          startLine: null,
          endLine: null,
          excerpt: null,
          label: target.name,
        }
        if (action.type === 'agent-attach') {
          await sendToAgent(
            {
              target: action.target,
              contexts: [attachment],
              autoSend: false,
              source: target.kind === 'folder' ? 'filetree:attach-dir' : 'filetree:attach-file',
            },
            platform,
          )
          return
        }
        const prompt =
          action.type === 'agent-summarize'
            ? t('agent.prompt.summarizeFile')
            : t('agent.prompt.proofreadFile')
        await sendToAgent(
          {
            contexts: [attachment],
            prompt,
            autoSend: true,
            source: `filetree:${action.type}`,
          },
          platform,
        )
        return
      }
    }
  }

  if (!ui.workspaceRoot) {
    return (
      <EmptyState
        variant="panel"
        className="wb-treeempty"
        icon={FolderOpen}
        title={t('empty.files.title')}
        description={t('empty.files.desc')}
        action={{
          label: t('cmd.workspace.openFolder'),
          onClick: () =>
            runCommand('workspace.openFolder', { editor: null, card: null }, activeScopes()),
        }}
      />
    )
  }

  const rows = props.controller.tree.rows()

  const renderInlineCreateRow = (state: Extract<InlineEditState, { mode: 'create' }>) => {
    const guides = state.depth > 0 ? Array.from({ length: state.depth }, (_, g) => g) : null
    return (
      <div key={`create:${state.parentDir}:${state.kind}`} className="wb-treerow-wrap">
        {guides?.map((g) => (
          <span key={g} className="wb-treeguide" style={{ left: 14 + g * 14 }} aria-hidden="true" />
        ))}
        <div
          className="wb-treerow is-inline-editing"
          data-testid="filetree-inline-create-row"
          style={{ paddingLeft: 8 + state.depth * 14 }}
        >
          {state.kind === 'folder' ? (
            <span className="wb-treeicon wb-treeicon-folder" aria-hidden="true">
              <Icon icon={Folder} size={14} />
            </span>
          ) : (
            <FileTypeIcon name={state.initialName} />
          )}
          <InlineTreeInput
            key={`create:${state.parentDir}:${state.kind}:${state.initialName}`}
            initialName={state.initialName}
            isDir={state.kind === 'folder'}
            mode="create"
            onCommit={(validName) => commitInlineCreate(state, validName)}
            onCancel={() => setInlineEdit(null)}
          />
        </div>
      </div>
    )
  }

  if (rows.length === 0 && !inlineEdit) {
    return (
      <div
        className="wb-tree wb-tree-empty-wrap"
        onContextMenu={(e) => {
          if (!ui.workspaceRoot) return
          e.preventDefault()
          setContextMenu({
            x: e.clientX,
            y: e.clientY,
            target: { kind: 'root', rootPath: ui.workspaceRoot },
          })
        }}
      >
        <EmptyState
          variant="panel"
          className="wb-treeempty"
          icon={FileText}
          title={t('empty.files.folderEmptyTitle')}
          description={t('empty.files.folderEmptyDesc')}
          action={{
            label: t('stage.newDocument'),
            onClick: () => runCommand('file.new', { editor: null, card: null }, activeScopes()),
          }}
        />
        {contextMenu && (
          <FileTreeContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            os={os}
            target={contextMenu.target}
            clipboard={clipboard}
            onAction={(a) => void handleMenuAction(a)}
            onClose={() => setContextMenu(null)}
          />
        )}
      </div>
    )
  }

  const rawFocusedPath = props.manager.focused?.path() ?? null
  const focusedPath = rawFocusedPath ? normalizePath(rawFocusedPath, os) : null
  const openPaths = new Set<string>()
  const dirtyPaths = new Set<string>()
  for (const card of props.manager.cards) {
    const p = card.path()
    if (!p) continue
    const norm = normalizePath(p, os)
    openPaths.add(norm)
    if (card.dirty()) dirtyPaths.add(norm)
  }

  const rootNorm = normalizePath(ui.workspaceRoot, os)
  const createAtRoot =
    inlineEdit?.mode === 'create' && normalizePath(inlineEdit.parentDir, os) === rootNorm
      ? inlineEdit
      : null
  const contextTargetPath =
    contextMenu && (contextMenu.target.kind === 'file' || contextMenu.target.kind === 'folder')
      ? contextMenu.target.path
      : null

  const renderTreeRow = (row: TreeRow) => {
    const normRow = normalizePath(row.path, os)
    const slashRow = row.path.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
    const isFocused = !row.isDir && focusedPath === normRow
    const isOpen = !row.isDir && openPaths.has(normRow)
    const isDirty = !row.isDir && dirtyPaths.has(normRow)
    const gitBadge = !row.isDir ? (git.fileBadges.get(slashRow) ?? null) : null
    const gitFolderDirty =
      row.isDir && !props.controller.tree.isExpanded(row.path) && git.dirtyFolders.has(slashRow)
    const isContextTarget = contextTargetPath === row.path
    const isRevealed = revealedPath !== null && normRow === revealedPath
    const isRenaming = inlineEdit?.mode === 'rename' && inlineEdit.path === row.path
    const guides = row.depth > 0 ? Array.from({ length: row.depth }, (_, g) => g) : null
    const createInsideThisFolder =
      row.isDir &&
      inlineEdit?.mode === 'create' &&
      normalizePath(inlineEdit.parentDir, os) === normRow
        ? inlineEdit
        : null

    return (
      <div key={row.path}>
        <div className="wb-treerow-wrap">
          {guides?.map((g) => (
            <span
              key={g}
              className="wb-treeguide"
              style={{ left: 14 + g * 14 }}
              aria-hidden="true"
            />
          ))}
          <div
            className={[
              'wb-treerow',
              row.isDir ? 'is-dir' : '',
              isFocused ? 'focused' : '',
              isContextTarget ? 'is-context-target' : '',
              isRevealed ? 'is-revealed' : '',
              isRenaming ? 'is-inline-editing' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-tree-path={row.path}
            data-tree-revealed={isRevealed ? 'true' : undefined}
            style={{ paddingLeft: 8 + row.depth * 14 }}
            onClick={(e) => {
              if (isRenaming) return
              if (row.isDir) {
                void props.controller.tree
                  .toggle(row.path)
                  .then(() => setUi({ treeVersion: getUi().treeVersion + 1 }))
              } else {
                void props.manager.open(row.path, {
                  mode: e.metaKey || e.ctrlKey ? 'replace' : 'split',
                })
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setContextMenu({
                x: e.clientX,
                y: e.clientY,
                target: {
                  kind: row.isDir ? 'folder' : 'file',
                  path: row.path,
                  name: row.name,
                  parentDir: parentDirOf(row.path, os),
                  depth: row.depth,
                },
              })
            }}
          >
            {row.isDir ? (
              <>
                <span className="wb-treecaret">
                  <Icon
                    icon={props.controller.tree.isExpanded(row.path) ? ChevronDown : ChevronRight}
                    size={12}
                  />
                </span>
                <span
                  className="wb-treeicon wb-treeicon-folder"
                  data-filetype="folder"
                  aria-hidden="true"
                >
                  <Icon icon={Folder} size={14} />
                </span>
              </>
            ) : (
              <FileTypeIcon name={row.name} />
            )}
            {isRenaming ? (
              <InlineTreeInput
                key={`rename:${row.path}`}
                initialName={inlineEdit.initialName}
                isDir={row.isDir}
                mode="rename"
                onCommit={(validName) => commitInlineRename(inlineEdit, validName)}
                onCancel={() => setInlineEdit(null)}
              />
            ) : (
              <>
                <span className="wb-treename">{row.name}</span>
                {gitBadge && (
                  <span
                    className={`wb-treegit-badge is-${gitBadge.toLowerCase()}`}
                    data-git-badge={gitBadge}
                    title={t('git.badge.fileStatus', { code: gitBadge })}
                  >
                    {gitBadge}
                  </span>
                )}
                {gitFolderDirty && (
                  <span
                    className="wb-treegit-dot"
                    data-git-folder-dirty="true"
                    title={t('git.badge.folderDirty')}
                    aria-label={t('git.badge.folderDirty')}
                  />
                )}
                {isDirty ? (
                  <span
                    className="wb-treedot wb-treedot-dirty"
                    data-status="dirty"
                    title={t('fileTree.unsaved')}
                    aria-label={t('fileTree.unsaved')}
                  />
                ) : isOpen ? (
                  <span
                    className="wb-treedot wb-treedot-open"
                    data-status="open"
                    title={t('fileTree.openClean')}
                    aria-label={t('fileTree.openClean')}
                  />
                ) : null}
                <button
                  type="button"
                  className={`wb-treecopy${copiedPath === row.path ? ' is-copied' : ''}`}
                  data-tree-action="copy-path"
                  title={t('fileTree.copyPathHint')}
                  aria-label={t('fileTree.copyPathHint')}
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    void triggerQuickCopy(row.path, e.altKey)
                  }}
                >
                  <Icon icon={copiedPath === row.path ? Check : Copy} size={13} />
                </button>
              </>
            )}
          </div>
        </div>
        {createInsideThisFolder && renderInlineCreateRow(createInsideThisFolder)}
      </div>
    )
  }

  return (
    <div
      ref={treeContainerRef}
      className="wb-tree"
      data-testid="filetree-root"
      onContextMenu={(e) => {
        if (!ui.workspaceRoot) return
        e.preventDefault()
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          target: { kind: 'root', rootPath: ui.workspaceRoot },
        })
      }}
    >
      {createAtRoot && renderInlineCreateRow(createAtRoot)}
      {rows.map(renderTreeRow)}
      {contextMenu && (
        <FileTreeContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          os={os}
          target={contextMenu.target}
          clipboard={clipboard}
          onAction={(a) => void handleMenuAction(a)}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  )
}
