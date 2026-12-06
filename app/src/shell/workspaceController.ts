// Workspace controller: owns the file-tree model, the workspace watch, the
// per-open-file watches, and the external-change flow (reload / notice).
// Created once by the shell with the card manager; everything injectable.
import type { Platform } from '../platform/types'
import type { CardManager } from './cardManager'
import type { MarkdownCard } from '../modules/markdown/card'
import { createTreeModel, type TreeModel } from './fileTree'
import { decideExternalChange } from './externalChanges'
import { getUi, setUi } from './uiStore'
import { normalizePath } from './cardManager'

export interface WorkspaceControllerDeps {
  platform: Platform
  manager: CardManager
  showStatus: (msg: string) => void
  /** Extensions the tree lists — from the module registry. */
  fileExtensions: () => string[]
}

export class WorkspaceController {
  readonly tree: TreeModel
  private deps: WorkspaceControllerDeps
  private watchedPath: string | null = null
  private unsubs: (() => void)[] = []
  private reloading = false

  constructor(deps: WorkspaceControllerDeps) {
    this.deps = deps
    this.tree = createTreeModel((p) => deps.platform.listDir(p, deps.fileExtensions()))
    this.unsubs.push(
      deps.platform.onFsChanged((paths, kinds) => void this.onFsChanged(paths, kinds)),
    )
    // Card path changes (open/replace/save-as) move the document watch.
    this.unsubs.push(deps.manager.onChange(() => void this.syncWatch()))
  }

  dispose(): void {
    for (const u of this.unsubs) u()
  }

  /** Open Folder… flow: dialog grants the dir, the workspace watch and the
   * tree reset follow. */
  async openFolder(): Promise<void> {
    let dir: string | null = null
    try {
      dir = await this.deps.platform.openFolderDialog()
    } catch (e) {
      setUi({ notice: null })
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
        // best effort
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
    }
  }

  private focused(): MarkdownCard | null {
    return this.deps.manager.focused
  }

  /** Keeps exactly one document watch: the focused card's current path. */
  private async syncWatch(): Promise<void> {
    const path = this.focused()?.filePath ?? null
    const canon = path ? normalizePath(path) : null
    if (canon === this.watchedPath) return
    const old = this.watchedPath
    this.watchedPath = canon
    if (old) {
      try {
        await this.deps.platform.unwatchFile(old)
      } catch {
        /* best effort */
      }
    }
    if (canon) {
      try {
        await this.deps.platform.watchFile(canon)
      } catch (e) {
        console.warn('[workspace] watch file', e)
      }
    }
    // A document replace invalidates any notice about the old file.
    setUi({ notice: null })
  }

  private async onFsChanged(paths: string[], _kinds: string[]): Promise<void> {
    // 1. Tree refresh (directories containing the changed paths).
    if (getUi().workspaceRoot) {
      await this.tree.refreshForChangedPaths(paths)
      setUi({ treeVersion: getUi().treeVersion + 1 })
    }
    // 2. Open-document external change.
    const card = this.focused()
    const filePath = card?.filePath
    if (!card || !filePath) return
    const canon = normalizePath(filePath)
    const hit = paths.some((p) => normalizePath(p) === canon)
    if (!hit) return
    let disk: 'unchanged' | 'changed' | 'deleted'
    try {
      disk = await this.deps.platform.checkDiskChange(canon)
    } catch {
      return
    }
    const action = decideExternalChange(disk, card.dirty())
    if (action.kind === 'none') return
    if (action.kind === 'reload') {
      await this.reloadInPlace(card)
      return
    }
    setUi({ notice: { kind: action.notice } })
  }

  /** Reload keeping the caret line + scroll position approximately. */
  async reloadInPlace(card: MarkdownCard): Promise<void> {
    if (this.reloading || !card.filePath) return
    this.reloading = true
    try {
      const caretLine = card.view.state.doc.lineAt(card.view.state.selection.main.head).number
      const text = await this.deps.platform.readTextFile(card.filePath)
      card.load(text, card.filePath)
      const line = Math.min(caretLine, card.view.state.doc.lines)
      const pos = card.view.state.doc.line(line).from
      card.view.dispatch({ selection: { anchor: pos } })
      card.locate({ line })
      this.deps.showStatus('Reloaded from disk')
      setUi({ notice: null })
    } catch (e) {
      console.warn('[workspace] reload', e)
    } finally {
      this.reloading = false
    }
  }

  /** Notice-bar buttons. */
  async noticeReload(): Promise<void> {
    const card = this.focused()
    if (card) await this.reloadInPlace(card)
  }

  noticeKeepMine(): void {
    // Nothing changes on disk; the next save overwrites through the normal
    // save path (and its fingerprint makes our own write invisible).
    setUi({ notice: null })
  }

  noticeDismiss(): void {
    setUi({ notice: null })
  }
}
