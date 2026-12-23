// Workspace controller: file tree + workspace watch + per-card file watches
// (every open card, refcounted Rust-side) + the external-change flow.
import { t } from '../i18n'
import { loadWorkspaceFiles, scheduleWorkspaceFilesRefresh } from './workspaceFiles'
import { startWorkspaceIndexEvents, syncWorkspaceIndex } from './workspaceIndex'
import type { Platform } from '../platform/types'
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'
import { isMarkdownCard } from './markdownGuard'
import { createTreeModel, type TreeModel } from './fileTree'
import { decideExternalChange } from './externalChanges'
import { getUi, openConfirmDialog, setUi, type NotifyFn } from './uiStore'
import { normalizePath } from './cardManager'

export interface WorkspaceControllerDeps {
  platform: Platform
  manager: CardManager
  notify: NotifyFn
  fileExtensions: () => string[]
}

export class WorkspaceController {
  readonly tree: TreeModel
  private deps: WorkspaceControllerDeps
  private watched = new Map<string, string>() // canonical path -> cardId
  private unsubs: (() => void)[] = []
  private reloading = new Set<string>()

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
    for (const u of this.unsubs) u()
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
    if (dir) {
      try {
        await this.deps.platform.watchWorkspace(dir)
      } catch (e) {
        console.warn('[workspace] watch', e)
      }
      await this.tree.refreshDir(dir)
      setUi({ treeVersion: getUi().treeVersion + 1 })
      void loadWorkspaceFiles(dir)
      if (typeof this.deps.platform.mdIndexSyncWorkspace === 'function') {
        void syncWorkspaceIndex(dir, this.deps.platform)
      }
    } else {
      void syncWorkspaceIndex(null, this.deps.platform)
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

  private cardForPath(canon: string): CardInstance | null {
    const os = this.deps.platform.os
    for (const card of this.deps.manager.cards) {
      const p = card.path()
      if (p && normalizePath(p, os) === canon) return card
    }
    return null
  }

  private async onFsChanged(paths: string[], _kinds: string[]): Promise<void> {
    scheduleWorkspaceFilesRefresh()
    if (getUi().workspaceRoot) {
      await this.tree.refreshForChangedPaths(paths)
      setUi({ treeVersion: getUi().treeVersion + 1 })
    }
    const os = this.deps.platform.os
    const unique = Array.from(new Set(paths.map((p) => normalizePath(p, os))))
    for (const canon of unique) {
      const card = this.cardForPath(canon)
      if (!card || !isMarkdownCard(card) || !card.path()) continue
      let disk: 'unchanged' | 'changed' | 'deleted'
      try {
        disk = await this.deps.platform.checkDiskChange(canon)
      } catch {
        continue
      }
      const action = decideExternalChange(disk, card.dirtyExact())
      if (action.kind === 'none') continue
      if (action.kind === 'reload') {
        await this.reloadInPlace(card)
        continue
      }
      setUi({ notice: { kind: action.notice, cardId: this.deps.manager.cardId(card) } })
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
      if (getUi().notice?.cardId === id) setUi({ notice: null })
    } catch (e) {
      console.warn('[workspace] reload', e)
    } finally {
      this.reloading.delete(id)
    }
  }

  async noticeReload(): Promise<void> {
    const n = getUi().notice
    if (!n?.cardId) return
    const card = this.deps.manager.byId(n.cardId)
    if (!card) return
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

  noticeKeepMine(): void {
    setUi({ notice: null })
  }

  noticeDismiss(): void {
    setUi({ notice: null })
  }
}
