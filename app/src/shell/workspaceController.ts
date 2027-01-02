// Workspace controller: file tree + workspace watch + per-card file watches
// (every open card, refcounted Rust-side) + the external-change flow.
import { t } from '../i18n'
import { loadWorkspaceFiles, scheduleWorkspaceFilesRefresh } from './workspaceFiles'
import { startWorkspaceIndexEvents, syncWorkspaceIndex } from './workspaceIndex'
import { refreshGitStatus, scheduleGitRefresh } from './gitStore'
import { onAntigravityWorkspaceChange } from './antigravityStore'
import { onCodexWorkspaceChange } from './codexStore'
import type { Platform } from '../platform/types'
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'
import { isMarkdownCard } from './markdownGuard'
import { createTreeModel, type TreeModel } from './fileTree'
import { decideExternalChange, inspectDiskChange, type DiskChangeResult } from './externalChanges'
import {
  clearCardNotice,
  getUi,
  openConfirmDialog,
  setCardNotice,
  setUi,
  type NotifyFn,
} from './uiStore'
import { normalizePath } from './cardManager'

export interface WorkspaceControllerDeps {
  platform: Platform
  manager: CardManager
  notify: NotifyFn
  fileExtensions: () => string[]
  /** Cooldown window (ms) for coalescing burst fs-changed events after an immediate leading flush. */
  fsCooldownMs?: number
}

export class WorkspaceController {
  readonly tree: TreeModel
  private deps: WorkspaceControllerDeps
  private watched = new Map<string, string>() // canonical path -> cardId
  private unsubs: (() => void)[] = []
  private reloading = new Set<string>()
  private pendingFsPaths = new Set<string>()
  private fsFlushInFlight = false
  private fsCooldownActive = false
  private fsCooldownTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(deps: WorkspaceControllerDeps) {
    this.deps = deps
    this.tree = createTreeModel((p) => deps.platform.listDir(p, deps.fileExtensions()))
    this.unsubs.push(
      deps.platform.onFsChanged((paths, kinds) => void this.onFsChanged(paths, kinds)),
    )
    if (typeof deps.platform.onMdIndexUpdated === 'function') {
      this.unsubs.push(startWorkspaceIndexEvents(deps.platform))
    }
    this.unsubs.push(deps.manager.onChange(() => void this.syncWatches()))
    this.unsubs.push(deps.manager.onCardEvent(() => void this.syncWatches()))
  }

  dispose(): void {
    this.disposed = true
    if (this.fsCooldownTimer !== null) {
      clearTimeout(this.fsCooldownTimer)
      this.fsCooldownTimer = null
    }
    this.pendingFsPaths.clear()
    this.fsCooldownActive = false
    for (const u of this.unsubs) u()
  }

  /** Refreshes the target directory (or all loaded directories when omitted),
   * workspace file cache, and Markdown index immediately after a file-tree action. */
  async refreshTree(dir?: string): Promise<void> {
    const root = getUi().workspaceRoot
    if (!root) return
    if (dir) {
      await this.tree.refreshDir(dir)
    } else {
      await this.tree.refreshAllLoaded()
    }
    setUi({ treeVersion: getUi().treeVersion + 1 })
    scheduleWorkspaceFilesRefresh()
    if (typeof this.deps.platform.mdIndexSyncWorkspace === 'function') {
      void syncWorkspaceIndex(root, this.deps.platform)
    }
    if (typeof this.deps.platform.gitStatus === 'function') {
      scheduleGitRefresh(root, 120, this.deps.platform)
    }
  }

  async openFolder(): Promise<void> {
    let dir: string | null = null
    try {
      dir = await this.deps.platform.openFolderDialog(t('dialog.openFolder'))
    } catch (e) {
      console.warn('[workspace] open folder', e)
      return
    }
    if (!dir) return
    await this.setRoot(dir)
  }

  async setRoot(dir: string | null): Promise<void> {
    if (dir) {
      try {
        dir = await this.deps.platform.canonicalizePath(dir)
      } catch {
        /* best effort */
      }
    }
    this.tree.reset(dir)
    setUi({ workspaceRoot: dir, treeVersion: getUi().treeVersion + 1 })
    void onAntigravityWorkspaceChange(dir, this.deps.platform)
    if (typeof this.deps.platform.codexDisconnect === 'function') {
      void onCodexWorkspaceChange(dir, this.deps.platform)
    }
    if (dir) {
      try {
        await this.deps.platform.watchWorkspace(dir)
      } catch (e) {
        console.warn('[workspace] watch', e)
      }
      await this.tree.refreshDir(dir)
      setUi({ treeVersion: getUi().treeVersion + 1 })
      void loadWorkspaceFiles(dir, this.deps.platform)
      if (typeof this.deps.platform.mdIndexSyncWorkspace === 'function') {
        void syncWorkspaceIndex(dir, this.deps.platform)
      }
      if (typeof this.deps.platform.gitStatus === 'function') {
        void refreshGitStatus(dir, this.deps.platform)
      }
    } else {
      void syncWorkspaceIndex(null, this.deps.platform)
      void refreshGitStatus(null, this.deps.platform)
    }
  }

  /** Every open card's file gets its own (refcounted) watch; cards that
   * went away get unwatched. */
  private async syncWatches(): Promise<void> {
    const os = this.deps.platform.os
    const want = new Map<string, string>()
    for (const card of this.deps.manager.cards) {
      const p = card.path()
      if (!p) continue
      try {
        const canon = normalizePath(await this.deps.platform.canonicalizePath(p), os)
        want.set(canon, this.deps.manager.cardId(card))
      } catch {
        want.set(normalizePath(p, os), this.deps.manager.cardId(card))
      }
    }
    for (const [path] of this.watched) {
      if (!want.has(path)) {
        this.watched.delete(path)
        try {
          await this.deps.platform.unwatchFile(path)
        } catch {
          /* best effort */
        }
      }
    }
    for (const [path, cardId] of want) {
      if (!this.watched.has(path)) {
        this.watched.set(path, cardId)
        try {
          await this.deps.platform.watchFile(path)
        } catch (e) {
          console.warn('[workspace] watch file', e)
        }
      }
    }
  }

  private cardsForPath(canon: string): CardInstance[] {
    const os = this.deps.platform.os
    const matches: CardInstance[] = []
    const seen = new Set<CardInstance>()
    const watchedId = this.watched.get(canon)
    if (watchedId) {
      const watchedCard = this.deps.manager.byId(watchedId)
      if (watchedCard) {
        matches.push(watchedCard)
        seen.add(watchedCard)
      }
    }
    for (const card of this.deps.manager.cards) {
      if (seen.has(card)) continue
      const p = card.path()
      if (p && normalizePath(p, os) === canon) {
        matches.push(card)
        seen.add(card)
      }
    }
    return matches
  }

  private async onFsChanged(paths: string[], _kinds: string[]): Promise<void> {
    if (this.disposed || paths.length === 0) return

    // 1. Coalesce tree / workspace-file / Git refreshes across burst fs-changed events
    //    (leading-edge immediate when idle; trailing single flush after burst cooldown).
    for (const p of paths) this.pendingFsPaths.add(p)
    if (!this.fsFlushInFlight && !this.fsCooldownActive) {
      void this.flushPendingWorkspaceRefresh()
    }

    // 2. Keep open-card external-change / conflict detection immediate (O(open cards)).
    const os = this.deps.platform.os
    const unique = Array.from(new Set(paths.map((p) => normalizePath(p, os))))
    for (const canon of unique) {
      if (this.disposed) return
      const cards = this.cardsForPath(canon)
      for (const card of cards) {
        if (!isMarkdownCard(card) || !card.path()) continue
        let disk: DiskChangeResult
        try {
          disk = await inspectDiskChange(this.deps.platform, canon)
        } catch {
          continue
        }
        const action = decideExternalChange(disk.status, card.dirtyExact())
        if (action.kind === 'none') continue
        if (action.kind === 'reload') {
          await this.reloadInPlace(card)
          continue
        }
        const id = this.deps.manager.cardId(card)
        if (typeof card.setExternalConflict === 'function') {
          card.setExternalConflict(action.notice, disk.fingerprint)
        }
        setCardNotice(id, action.notice)
      }
    }
  }

  private async flushPendingWorkspaceRefresh(): Promise<void> {
    if (this.disposed || this.fsFlushInFlight || this.pendingFsPaths.size === 0) return
    this.fsFlushInFlight = true
    const batch = Array.from(this.pendingFsPaths)
    this.pendingFsPaths.clear()

    try {
      scheduleWorkspaceFilesRefresh(400, this.deps.platform)
      const root = getUi().workspaceRoot
      if (root) {
        await this.tree.refreshForChangedPaths(batch)
        if (this.disposed) return
        setUi({ treeVersion: getUi().treeVersion + 1 })
        if (typeof this.deps.platform.gitStatus === 'function') {
          scheduleGitRefresh(root, 260, this.deps.platform)
        }
      }
    } finally {
      this.fsFlushInFlight = false
      if (!this.disposed) {
        const cooldownMs = this.deps.fsCooldownMs ?? 150
        if (cooldownMs > 0) {
          this.fsCooldownActive = true
          if (this.fsCooldownTimer !== null) clearTimeout(this.fsCooldownTimer)
          this.fsCooldownTimer = setTimeout(() => {
            this.fsCooldownTimer = null
            this.fsCooldownActive = false
            if (!this.disposed && this.pendingFsPaths.size > 0) {
              void this.flushPendingWorkspaceRefresh()
            }
          }, cooldownMs)
        } else if (this.pendingFsPaths.size > 0) {
          void this.flushPendingWorkspaceRefresh()
        }
      }
    }
  }

  async reloadInPlace(card: CardInstance): Promise<void> {
    if (!isMarkdownCard(card)) return
    const id = this.deps.manager.cardId(card)
    const path = card.path()
    if (this.reloading.has(id) || !path) return
    this.reloading.add(id)
    try {
      const caretLine = card.view.state.doc.lineAt(card.view.state.selection.main.head).number
      const text = await this.deps.platform.readTextFile(path)
      card.load(text, path)
      const line = Math.min(caretLine, card.view.state.doc.lines)
      const pos = card.view.state.doc.line(line).from
      card.view.dispatch({ selection: { anchor: pos } })
      card.locate({ line })
      this.deps.notify('success', t('toast.reloadedFromDisk'))
      clearCardNotice(id)
    } catch (e) {
      console.warn('[workspace] reload', e)
    } finally {
      this.reloading.delete(id)
    }
  }

  async noticeReload(cardId?: string): Promise<void> {
    const targetId = cardId ?? getUi().notice?.cardId ?? null
    if (!targetId) return
    const card = this.deps.manager.byId(targetId)
    if (!card) {
      clearCardNotice(targetId)
      return
    }
    if (isMarkdownCard(card) && card.dirtyExact()) {
      const confirmed = await openConfirmDialog({
        title: t('notice.reloadConfirmTitle'),
        message: t('notice.reloadConfirmMessage'),
        confirmLabel: t('notice.reloadConfirmAction'),
        tone: 'danger',
      })
      if (!confirmed) return
    }
    await this.reloadInPlace(card)
  }

  noticeKeepMine(cardId?: string): void {
    const targetId = cardId ?? getUi().notice?.cardId ?? null
    if (!targetId) return
    const card = this.deps.manager.byId(targetId)
    if (card && isMarkdownCard(card) && typeof card.acceptKeepMine === 'function') {
      card.acceptKeepMine()
    }
    clearCardNotice(targetId)
  }

  noticeDismiss(cardId?: string): void {
    const targetId = cardId ?? getUi().notice?.cardId ?? null
    if (!targetId) return
    const card = this.deps.manager.byId(targetId)
    if (card && isMarkdownCard(card) && typeof card.acceptKeepMine === 'function') {
      card.acceptKeepMine()
    }
    clearCardNotice(targetId)
  }
}
