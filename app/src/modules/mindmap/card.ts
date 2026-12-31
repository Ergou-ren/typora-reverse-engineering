// Zero-dependency interactive mind map CardInstance (ADR 0021 3A, Issue #208).
// Lazily loaded via `modules/mindmap/module.ts`; zero main-bundle impact.
import './styles.css'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { onLocaleChange, t } from '../../i18n'
import type {
  CardContext,
  CardEvent,
  CardInput,
  CardLocation,
  StructureNode,
  SuspendedState,
} from '../../shell/types'
import type { MindMapActionCard } from './commands'
import { sendMindMapExpandToAgent, sendMindMapOutlineToAgent } from './agentHandoff'
import {
  DEFAULT_MINDMAP_SVG_PALETTE,
  formatMindMapEmbedMarkdown,
  formatMindMapExportFileName,
  mindMapFileStem,
  mindMapToMarkdownOutline,
  renderMindMapToSvg,
  svgStringToPngBytes,
  type MindMapSvgPalette,
} from './convert'
import { computeRelativePath } from '../shared/excerpt'
import {
  computeMindMapLayout,
  findNavigationTarget,
  type LayoutResult,
  type NavDirection,
} from './layout'
import {
  addChild,
  addSibling,
  canRedo,
  canUndo,
  clampMindMapViewportForZoom,
  clampMindMapZoom,
  cloneDocument,
  countNodes,
  createDefaultMindMapDocument,
  createHistory,
  deleteNode,
  documentContentSignature,
  expandAncestors,
  findNode,
  isDescendant,
  MINDMAP_FALLBACK_VIEWPORT_HEIGHT,
  MINDMAP_FALLBACK_VIEWPORT_WIDTH,
  MINDMAP_MIN_MEASURED_SIZE,
  parseMindMapDocument,
  pushHistory,
  redoHistory,
  reparentNode,
  serializeMindMapDocument,
  setLayout,
  toggleCollapse,
  undoHistory,
  updateText,
  zoomViewportAroundCenter,
  type MindMapDocument,
  type MindMapHistory,
  type MindMapNode,
  type MindMapViewport,
} from './model'
import { MindMapCanvasView } from './MindMapCanvasView'

export interface MindMapCardDeps {
  initialDoc?: MindMapDocument
  initialError?: string | null
  svgToPngBytes?: (
    svgText: string,
    width: number,
    height: number,
    scale?: number,
  ) => Promise<Uint8Array>
}

interface MindMapSuspendedState {
  v: 1
  history: MindMapHistory
  viewport: MindMapViewport
  dirty: boolean
  savedSignature: string
}

function isMindMapSuspendedState(raw: unknown): raw is MindMapSuspendedState {
  if (!raw || typeof raw !== 'object') return false
  const s = raw as Partial<MindMapSuspendedState>
  return (
    s.v === 1 &&
    Boolean(s.history?.present?.doc?.root) &&
    typeof s.viewport?.x === 'number' &&
    typeof s.viewport?.y === 'number' &&
    typeof s.viewport?.zoom === 'number' &&
    typeof s.dirty === 'boolean' &&
    typeof s.savedSignature === 'string'
  )
}

function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

function nodeToStructure(node: MindMapNode): StructureNode {
  return {
    title: node.text.trim() || t('mindmap.untitledNode'),
    nodeId: node.id,
    children: node.children.map(nodeToStructure),
  }
}

export class MindMapCard implements MindMapActionCard {
  readonly kind = 'mindmap' as const

  private readonly ctx: CardContext
  private readonly rasterizeSvgToPng: (
    svgText: string,
    width: number,
    height: number,
    scale?: number,
  ) => Promise<Uint8Array>
  private filePath: string | null
  private history: MindMapHistory
  private viewport: MindMapViewport
  private hasFittedInitialViewport = false
  private pendingInitialFit = false
  private editingId: string | null = null
  private editingInitialText = ''
  private savedSignature: string
  private dirtyFlag = false
  private loadError: string | null = null

  private layout: LayoutResult
  private container: HTMLElement | null = null
  private rootEl: HTMLDivElement | null = null
  private reactRoot: Root | null = null
  private unsubLocale: (() => void) | null = null
  private fitRafId: number | null = null
  private fitResizeObserver: ResizeObserver | null = null
  private disposed = false
  private suspended = false
  private readonly listeners = new Set<(e: CardEvent) => void>()

  constructor(ctx: CardContext, input: CardInput, deps: MindMapCardDeps = {}) {
    this.ctx = ctx
    this.rasterizeSvgToPng = deps.svgToPngBytes ?? svgStringToPngBytes
    this.filePath = input.path

    let doc: MindMapDocument
    if (deps.initialError) {
      this.loadError = deps.initialError
      doc = createDefaultMindMapDocument(t('mindmap.defaultRoot'))
    } else if (deps.initialDoc) {
      doc = cloneDocument(deps.initialDoc)
    } else if (typeof input.text === 'string') {
      const parsed = parseMindMapDocument(input.text)
      if (parsed.ok) {
        doc = parsed.doc
      } else {
        this.loadError = parsed.error
        doc = createDefaultMindMapDocument(t('mindmap.defaultRoot'))
      }
    } else {
      doc = createDefaultMindMapDocument(t('mindmap.defaultRoot'))
    }

    this.history = createHistory(doc, doc.root.id)
    this.savedSignature = documentContentSignature(doc)
    this.viewport = doc.viewport ? { ...doc.viewport } : { x: 240, y: 220, zoom: 1 }
    this.hasFittedInitialViewport = Boolean(doc.viewport)
    this.layout = computeMindMapLayout(doc)
  }

  private get doc(): MindMapDocument {
    return this.history.present.doc
  }

  private get selectedId(): string {
    return this.history.present.selectedId
  }

  path(): string | null {
    return this.filePath
  }

  rebindPath(newPath: string): void {
    if (this.disposed || this.filePath === newPath) return
    this.filePath = newPath
    if (this.rootEl) this.rootEl.setAttribute('aria-label', this.title())
    this.emit({ type: 'path' })
    this.emit({ type: 'title' })
  }

  title(): string {
    return this.filePath ? fileBaseName(this.filePath) : t('mindmap.untitled')
  }

  dirty(): boolean {
    return this.dirtyFlag
  }

  getSelectedNodeId(): string {
    return this.selectedId
  }

  getDocument(): MindMapDocument {
    return cloneDocument(this.doc)
  }

  getViewport(): MindMapViewport {
    return { ...this.viewport }
  }

  getLayout(): LayoutResult {
    return this.layout
  }

  isEditingNode(): boolean {
    return this.editingId !== null
  }

  mount(container: HTMLElement): void {
    this.container = container
    if (!this.rootEl) {
      const root = document.createElement('div')
      root.className = 'wb-mindmap-root'
      root.tabIndex = -1
      root.setAttribute('role', 'tree')
      root.setAttribute('aria-label', this.title())
      this.rootEl = root
    }
    container.replaceChildren(this.rootEl)
    if (!this.unsubLocale) {
      this.unsubLocale = onLocaleChange(() => this.render())
    }
    if (!this.hasFittedInitialViewport || this.pendingInitialFit) {
      this.hasFittedInitialViewport = true
      const { measured } = this.measureViewportElement()
      this.applyFitViewport()
      if (measured) {
        this.cancelPendingInitialFit()
      } else {
        this.schedulePendingInitialFit()
      }
    }
    if (!this.suspended) {
      this.render()
    }
  }

  unmount(): void {
    this.clearPendingFitWatchers()
    if (this.unsubLocale) {
      this.unsubLocale()
      this.unsubLocale = null
    }
    this.unmountReact()
    if (this.container) {
      this.container.replaceChildren()
      this.container = null
    }
  }

  focus(): void {
    if (this.editingId) {
      const input = this.rootEl?.querySelector<HTMLInputElement>('.wb-mindmap-node-input')
      if (input) {
        input.focus({ preventScroll: true })
        return
      }
    }
    this.rootEl?.focus({ preventScroll: true })
  }

  structure(): StructureNode[] {
    if (this.loadError) return []
    return [nodeToStructure(this.doc.root)]
  }

  locate(location: CardLocation): void {
    if (this.disposed || this.loadError || !location.nodeId) return
    const target = findNode(this.doc.root, location.nodeId)
    if (!target) return

    const expanded = expandAncestors(this.doc, location.nodeId)
    if (expanded.changed) {
      this.commitModelChange(expanded.doc, location.nodeId)
    } else {
      this.selectNode(location.nodeId)
    }
    this.cancelPendingInitialFit()
    this.centerOnNode(location.nodeId)
    this.render()
    this.focus()
  }

  addChildNode(parentId?: string): boolean {
    if (this.disposed || this.loadError) return false
    const targetParentId = parentId ?? this.selectedId
    const expanded = expandAncestors(this.doc, targetParentId)
    const baseDoc = expanded.changed ? expanded.doc : this.doc
    const res = addChild(baseDoc, targetParentId, t('mindmap.newNode'))
    if (!res.changed) return false
    this.commitModelChange(res.doc, res.selectedId)
    this.ensureNodeInView(res.selectedId)
    this.startEditing(res.selectedId)
    return true
  }

  addSiblingNode(): boolean {
    if (this.disposed || this.loadError) return false
    const res = addSibling(this.doc, this.selectedId, t('mindmap.newNode'))
    if (!res.changed) return false
    this.commitModelChange(res.doc, res.selectedId)
    this.startEditing(res.selectedId)
    return true
  }

  beginEditSelectedNode(): boolean {
    if (this.disposed || this.loadError) return false
    if (!findNode(this.doc.root, this.selectedId)) return false
    this.startEditing(this.selectedId)
    return true
  }

  deleteSelectedNode(): boolean {
    if (this.disposed || this.loadError) return false
    const res = deleteNode(this.doc, this.selectedId)
    if (!res.changed) return false
    this.editingId = null
    this.commitModelChange(res.doc, res.selectedId)
    return true
  }

  navigateSelection(dir: NavDirection): boolean {
    if (this.disposed || this.loadError) return false
    const nextId = findNavigationTarget(this.layout, this.doc, this.selectedId, dir)
    if (!nextId) return false
    this.selectNode(nextId)
    this.ensureNodeInView(nextId)
    this.render()
    return true
  }

  toggleSelectedCollapse(): boolean {
    if (this.disposed || this.loadError) return false
    return this.toggleCollapseById(this.selectedId)
  }

  toggleLayoutMode(): boolean {
    if (this.disposed || this.loadError) return false
    const nextLayout = this.doc.layout === 'right' ? 'balanced' : 'right'
    const res = setLayout(this.doc, nextLayout, this.selectedId)
    if (!res.changed) return false
    this.commitModelChange(res.doc, res.selectedId)
    this.cancelPendingInitialFit()
    this.applyFitViewport()
    this.render()
    return true
  }

  undo(): boolean {
    if (this.disposed || this.loadError || !canUndo(this.history)) return false
    this.editingId = null
    this.history = undoHistory(this.history)
    this.recomputeAfterHistoryMutation()
    return true
  }

  redo(): boolean {
    if (this.disposed || this.loadError || !canRedo(this.history)) return false
    this.editingId = null
    this.history = redoHistory(this.history)
    this.recomputeAfterHistoryMutation()
    return true
  }

  zoomIn(): boolean {
    if (this.disposed || this.loadError) return false
    this.zoomAroundCenter(this.viewport.zoom * 1.15)
    return true
  }

  zoomOut(): boolean {
    if (this.disposed || this.loadError) return false
    this.zoomAroundCenter(this.viewport.zoom / 1.15)
    return true
  }

  zoomFit(): boolean {
    if (this.disposed || this.loadError) return false
    this.cancelPendingInitialFit()
    this.applyFitViewport()
    this.render()
    return true
  }

  async save(): Promise<boolean> {
    if (this.disposed || this.loadError) return false
    if (!this.filePath) {
      return this.saveAs()
    }
    return this.writeToPath(this.filePath)
  }

  async saveAs(): Promise<boolean> {
    if (this.disposed || this.loadError) return false
    const suggestedName = this.filePath
      ? fileBaseName(this.filePath)
      : `${t('mindmap.untitledFileBase')}.mindmap`
    const defaultDirDoc = this.filePath ?? this.ctx.lastMarkdownCardPath?.() ?? null
    let chosen: string | null
    try {
      chosen = await this.ctx.platform.saveExportDialog(
        suggestedName,
        'mindmap',
        defaultDirDoc,
        t('mindmap.saveDialogTitle'),
      )
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.save', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
    if (!chosen || this.disposed) return false
    // Preserve exact dialog-returned path for Rust PathGrant authorization.
    return this.writeToPath(chosen)
  }

  private resolveThemeSvgPalette(): MindMapSvgPalette {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
      return DEFAULT_MINDMAP_SVG_PALETTE
    }
    const styles = getComputedStyle(this.rootEl ?? document.documentElement)
    const pick = (varName: string, fallback: string): string => {
      const val = styles.getPropertyValue(varName).trim()
      return val.length > 0 ? val : fallback
    }
    return {
      bg: pick('--mm-canvas-bg', pick('--surface', DEFAULT_MINDMAP_SVG_PALETTE.bg)),
      surface: pick('--mm-l2-bg', pick('--surface', DEFAULT_MINDMAP_SVG_PALETTE.surface)),
      rootBg: pick('--mm-root-bg', pick('--surface', DEFAULT_MINDMAP_SVG_PALETTE.rootBg)),
      rootBorder: pick(
        '--mm-root-accent',
        pick('--accent', DEFAULT_MINDMAP_SVG_PALETTE.rootBorder),
      ),
      nodeBorder: pick('--mm-l2-border', pick('--line-2', DEFAULT_MINDMAP_SVG_PALETTE.nodeBorder)),
      edgeColor: pick('--mm-edge', pick('--line-2', DEFAULT_MINDMAP_SVG_PALETTE.edgeColor)),
      ink: pick('--mm-root-fg', pick('--ink', DEFAULT_MINDMAP_SVG_PALETTE.ink)),
      badgeBg: pick(
        '--mm-collapse-bg',
        pick('--accent-soft-panel', DEFAULT_MINDMAP_SVG_PALETTE.badgeBg),
      ),
      badgeBorder: pick(
        '--mm-collapse-border',
        pick('--accent', DEFAULT_MINDMAP_SVG_PALETTE.badgeBorder),
      ),
      badgeInk: pick('--mm-collapse-fg', pick('--accent', DEFAULT_MINDMAP_SVG_PALETTE.badgeInk)),
      fontFamily: pick('--font-ui', DEFAULT_MINDMAP_SVG_PALETTE.fontFamily),
    }
  }

  /**
   * Exports the current mind map offline as a standalone vector SVG, writes it
   * into the sibling `assets/` directory of the most recently active Markdown
   * card, and inserts `![stem](assets/stem.svg)` (+ `[编辑导图](rel.mindmap)`
   * when saved) as a single undoable edit (ADR 0021 §2.3, Issue #211).
   */
  async exportSvgToMarkdown(): Promise<boolean> {
    if (this.disposed || this.loadError) return false
    const targetMdPath = this.ctx.lastMarkdownCardPath?.()
    if (targetMdPath === undefined) {
      this.ctx.notify('warning', t('mindmap.embedNoMarkdownCard'))
      return false
    }
    if (targetMdPath === null) {
      this.ctx.notify('warning', t('mindmap.embedUntitledMarkdown'))
      return false
    }
    try {
      const rendered = renderMindMapToSvg(this.doc, this.resolveThemeSvgPalette(), this.layout)
      const bytes = new TextEncoder().encode(rendered.svg)
      const fileName = formatMindMapExportFileName(
        this.filePath,
        'svg',
        t('mindmap.untitledFileBase'),
      )
      const svgRelPath = await this.ctx.platform.importImage(
        targetMdPath,
        bytes,
        fileName,
        'image/svg+xml',
      )
      if (this.disposed) return false

      const sourceRel = this.filePath
        ? computeRelativePath(targetMdPath, this.filePath, this.ctx.platform.os).path
        : null
      const altText = this.filePath
        ? mindMapFileStem(this.filePath, t('mindmap.untitledFileBase'))
        : this.doc.root.text.trim() || t('mindmap.untitledFileBase')
      const snippet = formatMindMapEmbedMarkdown({
        svgRelPath,
        altText,
        sourceRelPath: sourceRel,
        editLinkLabel: t('mindmap.editSourceLink'),
      })

      const inserted = this.ctx.insertIntoLastMarkdownCard?.(snippet, { asBlock: true }) ?? false
      if (!inserted) {
        this.ctx.notify('warning', t('mindmap.embedNoMarkdownCard'))
        return false
      }
      this.ctx.notify('info', t('mindmap.embeddedToMarkdown', { path: svgRelPath }))
      return true
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.export', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
  }

  /** Exports the current mind map offline to a user-chosen `.svg` file. */
  async exportSvgToFile(): Promise<boolean> {
    if (this.disposed || this.loadError) return false
    const suggestedName = formatMindMapExportFileName(
      this.filePath,
      'svg',
      t('mindmap.untitledFileBase'),
    )
    const defaultDirDoc = this.filePath ?? this.ctx.lastMarkdownCardPath?.() ?? null
    let chosen: string | null
    try {
      chosen = await this.ctx.platform.saveExportDialog(
        suggestedName,
        'svg',
        defaultDirDoc,
        t('mindmap.exportSvgTitle'),
      )
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.export', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
    if (!chosen || this.disposed) return false
    try {
      const rendered = renderMindMapToSvg(this.doc, this.resolveThemeSvgPalette(), this.layout)
      await this.ctx.platform.writeTextFile(chosen, rendered.svg)
      if (!this.disposed) {
        this.ctx.notify('info', t('mindmap.exportedFile', { file: fileBaseName(chosen) }))
      }
      return true
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.export', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
  }

  /** Exports the current mind map offline to a 2× Retina `.png` file. */
  async exportPngToFile(): Promise<boolean> {
    if (this.disposed || this.loadError) return false
    const suggestedName = formatMindMapExportFileName(
      this.filePath,
      'png',
      t('mindmap.untitledFileBase'),
    )
    const defaultDirDoc = this.filePath ?? this.ctx.lastMarkdownCardPath?.() ?? null
    let chosen: string | null
    try {
      chosen = await this.ctx.platform.saveExportDialog(
        suggestedName,
        'png',
        defaultDirDoc,
        t('mindmap.exportPngTitle'),
      )
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.export', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
    if (!chosen || this.disposed) return false
    try {
      const rendered = renderMindMapToSvg(this.doc, this.resolveThemeSvgPalette(), this.layout)
      const bytes = await this.rasterizeSvgToPng(rendered.svg, rendered.width, rendered.height, 2)
      await this.ctx.platform.writeBinaryFile(chosen, bytes)
      if (!this.disposed) {
        this.ctx.notify('info', t('mindmap.exportedFile', { file: fileBaseName(chosen) }))
      }
      return true
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.export', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
  }

  /**
   * One-way export to a brand-new untitled Markdown outline card (never
   * overwrites any existing `.md` file, ADR 0021 §2.3, Issue #211).
   */
  async exportToMarkdownOutline(): Promise<boolean> {
    if (this.disposed || this.loadError) return false
    if (!this.ctx.openUntitledMarkdown) return false
    try {
      const md = mindMapToMarkdownOutline(this.doc, 'list')
      await this.ctx.openUntitledMarkdown(md)
      if (!this.disposed) {
        this.ctx.notify('info', t('mindmap.exportedMarkdownOutline'))
      }
      return true
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.export', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
  }

  /**
   * Sends the structured mind map outline + selected node path to the preferred
   * Agent to brainstorm and expand child nodes (Issue #340).
   */
  async askAgentExpandSelectedNode(): Promise<boolean> {
    if (this.disposed || this.loadError) return false
    const { fellBackToRoot } = await sendMindMapExpandToAgent(
      {
        doc: this.doc,
        selectedId: this.selectedId,
        filePath: this.filePath,
      },
      this.ctx.platform,
    )
    if (fellBackToRoot && !this.disposed) {
      this.selectNode(this.doc.root.id)
      this.render()
      this.ctx.notify('info', t('mindmap.agent.fallbackRootHint'))
    }
    return true
  }

  /**
   * Sends the structured mind map outline to the preferred Agent to draft a
   * structured Markdown article outline (Issue #340).
   */
  async askAgentGenerateOutline(): Promise<boolean> {
    if (this.disposed || this.loadError) return false
    await sendMindMapOutlineToAgent(
      {
        doc: this.doc,
        filePath: this.filePath,
      },
      this.ctx.platform,
    )
    return true
  }

  mountBottomBar(el: HTMLElement): () => void {
    const embedBtn = document.createElement('button')
    embedBtn.type = 'button'
    embedBtn.className = 'wb-mindmap-bar-btn wb-mindmap-bar-btn-primary'
    embedBtn.dataset.action = 'embed-markdown'
    embedBtn.addEventListener('click', () => {
      void this.exportSvgToMarkdown()
    })

    const mdBtn = document.createElement('button')
    mdBtn.type = 'button'
    mdBtn.className = 'wb-mindmap-bar-btn'
    mdBtn.dataset.action = 'export-markdown'
    mdBtn.addEventListener('click', () => {
      void this.exportToMarkdownOutline()
    })

    const svgBtn = document.createElement('button')
    svgBtn.type = 'button'
    svgBtn.className = 'wb-mindmap-bar-btn'
    svgBtn.dataset.action = 'export-svg'
    svgBtn.addEventListener('click', () => {
      void this.exportSvgToFile()
    })

    const pngBtn = document.createElement('button')
    pngBtn.type = 'button'
    pngBtn.className = 'wb-mindmap-bar-btn'
    pngBtn.dataset.action = 'export-png'
    pngBtn.addEventListener('click', () => {
      void this.exportPngToFile()
    })

    const dotSep = document.createElement('span')
    dotSep.className = 'wb-mindmap-bar-dot'
    dotSep.setAttribute('aria-hidden', 'true')
    dotSep.textContent = '·'

    const metaEl = document.createElement('span')
    metaEl.className = 'wb-mindmap-bar-meta'

    const spacer = document.createElement('span')
    spacer.className = 'wb-card-titlespace'

    const saveEl = document.createElement('span')
    saveEl.className = 'wb-card-savestate'

    const syncBar = () => {
      const disabled = Boolean(this.loadError)
      embedBtn.textContent = t('mindmap.embedToMarkdownBtn')
      embedBtn.title = t('cmd.mindmap.exportSvgToMarkdown')
      embedBtn.disabled = disabled
      mdBtn.textContent = t('mindmap.exportMarkdownBtn')
      mdBtn.title = t('cmd.mindmap.exportMarkdown')
      mdBtn.disabled = disabled
      svgBtn.textContent = t('mindmap.exportSvgBtn')
      svgBtn.title = t('cmd.mindmap.exportSvg')
      svgBtn.disabled = disabled
      pngBtn.textContent = t('mindmap.exportPngBtn')
      pngBtn.title = t('cmd.mindmap.exportPng')
      pngBtn.disabled = disabled

      if (this.loadError) {
        metaEl.textContent = t('mindmap.errorTitle')
      } else {
        const count = countNodes(this.doc.root)
        const layoutLabel =
          this.doc.layout === 'balanced' ? t('mindmap.layoutBalanced') : t('mindmap.layoutRight')
        metaEl.textContent = `${t('mindmap.nodeCount', { count })} · ${layoutLabel}`
      }
      saveEl.dataset.saveState = this.dirtyFlag ? 'dirty' : 'saved'
      saveEl.textContent = this.dirtyFlag ? t('card.unsaved') : t('card.saved')
    }

    el.replaceChildren(metaEl, saveEl, spacer, embedBtn, dotSep, mdBtn, svgBtn, pngBtn)
    syncBar()
    const unsubCard = this.onChange((ev) => {
      if (ev.type === 'dirty' || ev.type === 'structure' || ev.type === 'path') syncBar()
    })
    const unsubLocale = onLocaleChange(() => syncBar())
    return () => {
      unsubCard()
      unsubLocale()
      el.replaceChildren()
    }
  }

  async snapshot(): Promise<ImageBitmap | null> {
    if (
      this.disposed ||
      this.loadError ||
      typeof document === 'undefined' ||
      typeof createImageBitmap !== 'function'
    ) {
      return null
    }
    try {
      const width = 320
      const height = 200
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx2d = canvas.getContext('2d')
      if (!ctx2d) return null

      const styles = getComputedStyle(this.rootEl ?? document.documentElement)
      const bg =
        styles.getPropertyValue('--mm-canvas-bg').trim() ||
        styles.getPropertyValue('--surface').trim() ||
        '#ffffff'
      const surface =
        styles.getPropertyValue('--mm-l2-bg').trim() ||
        styles.getPropertyValue('--surface').trim() ||
        '#ffffff'
      const line =
        styles.getPropertyValue('--mm-edge').trim() ||
        styles.getPropertyValue('--line-2').trim() ||
        '#cbd5e1'
      const accent =
        styles.getPropertyValue('--mm-root-accent').trim() ||
        styles.getPropertyValue('--accent').trim() ||
        '#3e6387'

      ctx2d.fillStyle = bg
      ctx2d.fillRect(0, 0, width, height)

      const { bounds } = this.layout
      const pad = 20
      const scale = Math.min(
        (width - pad * 2) / Math.max(1, bounds.width),
        (height - pad * 2) / Math.max(1, bounds.height),
        1,
      )
      const tx = width / 2 - (bounds.minX + bounds.width / 2) * scale
      const ty = height / 2 - (bounds.minY + bounds.height / 2) * scale

      ctx2d.save()
      ctx2d.translate(tx, ty)
      ctx2d.scale(scale, scale)

      ctx2d.strokeStyle = line
      ctx2d.lineWidth = Math.max(1.5, 2 / scale)
      for (const edge of this.layout.edges) {
        const dx = Math.abs(edge.x2 - edge.x1)
        const ctrl = Math.max(24, dx * 0.5)
        const cx1 = edge.side === 'right' ? edge.x1 + ctrl : edge.x1 - ctrl
        const cx2 = edge.side === 'right' ? edge.x2 - ctrl : edge.x2 + ctrl
        ctx2d.beginPath()
        ctx2d.moveTo(edge.x1, edge.y1)
        ctx2d.bezierCurveTo(cx1, edge.y1, cx2, edge.y2, edge.x2, edge.y2)
        ctx2d.stroke()
      }

      for (const node of this.layout.nodes) {
        ctx2d.fillStyle = node.depth === 0 ? accent : surface
        ctx2d.strokeStyle = node.depth === 0 ? accent : line
        ctx2d.lineWidth = Math.max(1, 1.5 / scale)
        ctx2d.fillRect(node.x, node.y, node.width, node.height)
        ctx2d.strokeRect(node.x, node.y, node.width, node.height)
      }
      ctx2d.restore()

      return await createImageBitmap(canvas)
    } catch {
      return null
    }
  }

  suspend(): SuspendedState {
    const state: MindMapSuspendedState = {
      v: 1,
      history: {
        past: this.history.past.map((e) => ({
          doc: cloneDocument(e.doc),
          selectedId: e.selectedId,
        })),
        present: {
          doc: cloneDocument(this.history.present.doc),
          selectedId: this.history.present.selectedId,
        },
        future: this.history.future.map((e) => ({
          doc: cloneDocument(e.doc),
          selectedId: e.selectedId,
        })),
        limit: this.history.limit,
      },
      viewport: { ...this.viewport },
      dirty: this.dirtyFlag,
      savedSignature: this.savedSignature,
    }
    this.suspended = true
    this.editingId = null
    this.clearPendingFitWatchers()
    this.unmountReact()
    return state
  }

  resume(state: SuspendedState): void {
    if (this.disposed) return
    if (isMindMapSuspendedState(state)) {
      this.history = {
        past: state.history.past.map((e) => ({
          doc: cloneDocument(e.doc),
          selectedId: e.selectedId,
        })),
        present: {
          doc: cloneDocument(state.history.present.doc),
          selectedId: state.history.present.selectedId,
        },
        future: state.history.future.map((e) => ({
          doc: cloneDocument(e.doc),
          selectedId: e.selectedId,
        })),
        limit: state.history.limit,
      }
      this.viewport = { ...state.viewport }
      this.hasFittedInitialViewport = true
      this.cancelPendingInitialFit()
      this.dirtyFlag = state.dirty
      this.savedSignature = state.savedSignature
      this.layout = computeMindMapLayout(this.doc)
    }
    this.suspended = false
    this.render()
    this.emit({ type: 'dirty' })
    this.emit({ type: 'structure' })
  }

  dispose(): void {
    this.disposed = true
    this.unmount()
    this.listeners.clear()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: CardEvent): void {
    for (const l of this.listeners) l(event)
  }

  private async writeToPath(targetPath: string): Promise<boolean> {
    const docWithViewport: MindMapDocument = {
      ...cloneDocument(this.doc),
      viewport: { ...this.viewport },
    }
    const serialized = serializeMindMapDocument(docWithViewport, { includeViewport: true })
    try {
      await this.ctx.platform.writeTextFile(targetPath, serialized)
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.save', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
    if (this.disposed) return false

    const pathChanged = this.filePath !== targetPath
    this.filePath = targetPath
    this.savedSignature = documentContentSignature(this.doc)
    const wasDirty = this.dirtyFlag
    this.dirtyFlag = false
    if (pathChanged) {
      this.rootEl?.setAttribute('aria-label', this.title())
      this.emit({ type: 'path' })
      this.emit({ type: 'title' })
    }
    if (wasDirty) {
      this.emit({ type: 'dirty' })
    }
    return true
  }

  private commitModelChange(nextDoc: MindMapDocument, nextSelectedId: string): void {
    this.history = pushHistory(this.history, nextDoc, nextSelectedId)
    this.recomputeAfterHistoryMutation()
  }

  private recomputeAfterHistoryMutation(): void {
    this.layout = computeMindMapLayout(this.doc)
    const nextDirty = documentContentSignature(this.doc) !== this.savedSignature
    const dirtyChanged = nextDirty !== this.dirtyFlag
    this.dirtyFlag = nextDirty
    this.render()
    if (dirtyChanged) this.emit({ type: 'dirty' })
    this.emit({ type: 'structure' })
  }

  private selectNode(nodeId: string): void {
    if (this.selectedId === nodeId) return
    this.history = {
      ...this.history,
      present: {
        ...this.history.present,
        selectedId: nodeId,
      },
    }
    this.emit({ type: 'structure' })
  }

  private startEditing(nodeId: string): void {
    const node = findNode(this.doc.root, nodeId)
    if (!node) return
    this.selectNode(nodeId)
    this.editingId = nodeId
    this.editingInitialText = node.text
    this.render()
  }

  private commitEdit(nodeId: string, nextText: string): void {
    this.editingId = null
    const trimmed = nextText.trim()
    const finalText = trimmed.length > 0 ? trimmed : t('mindmap.untitledNode')
    const res = updateText(this.doc, nodeId, finalText)
    if (res.changed) {
      this.commitModelChange(res.doc, nodeId)
    } else {
      this.render()
    }
  }

  private cancelEdit(): void {
    this.editingId = null
    this.render()
  }

  private toggleCollapseById(nodeId: string): boolean {
    const res = toggleCollapse(this.doc, nodeId)
    if (!res.changed) return false
    this.commitModelChange(res.doc, res.selectedId)
    return true
  }

  private canDropTarget(draggedId: string, candidateParentId: string): boolean {
    if (draggedId === this.doc.root.id || draggedId === candidateParentId) return false
    return !isDescendant(this.doc.root, draggedId, candidateParentId)
  }

  private handleReparent(draggedId: string, targetParentId: string): void {
    const res = reparentNode(this.doc, draggedId, targetParentId)
    if (!res.changed) return
    this.commitModelChange(res.doc, res.selectedId)
  }

  private clearPendingFitWatchers(): void {
    if (this.fitRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.fitRafId)
      this.fitRafId = null
    }
    if (this.fitResizeObserver) {
      this.fitResizeObserver.disconnect()
      this.fitResizeObserver = null
    }
  }

  private cancelPendingInitialFit(): void {
    this.pendingInitialFit = false
    this.clearPendingFitWatchers()
  }

  private tryCompletePendingInitialFit(): void {
    if (!this.pendingInitialFit || this.disposed || this.suspended || !this.rootEl) return
    const { measured } = this.measureViewportElement()
    if (!measured) return
    this.cancelPendingInitialFit()
    this.applyFitViewport()
    this.render()
  }

  private schedulePendingInitialFit(): void {
    this.pendingInitialFit = true
    this.clearPendingFitWatchers()
    if (!this.rootEl) return
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        this.tryCompletePendingInitialFit()
      })
      observer.observe(this.rootEl)
      const viewportEl = this.rootEl.querySelector<HTMLElement>('.wb-mindmap-viewport')
      if (viewportEl) observer.observe(viewportEl)
      this.fitResizeObserver = observer
    }
    if (typeof requestAnimationFrame === 'function') {
      this.fitRafId = requestAnimationFrame(() => {
        this.fitRafId = null
        this.tryCompletePendingInitialFit()
      })
    }
  }

  private measureViewportElement(): { width: number; height: number; measured: boolean } {
    const viewportEl = this.rootEl?.querySelector<HTMLElement>('.wb-mindmap-viewport') ?? null
    const vpRect = viewportEl?.getBoundingClientRect()
    if (
      vpRect &&
      vpRect.width > MINDMAP_MIN_MEASURED_SIZE &&
      vpRect.height > MINDMAP_MIN_MEASURED_SIZE
    ) {
      return { width: vpRect.width, height: vpRect.height, measured: true }
    }
    const rootRect = this.rootEl?.getBoundingClientRect()
    if (
      rootRect &&
      rootRect.width > MINDMAP_MIN_MEASURED_SIZE &&
      rootRect.height > MINDMAP_MIN_MEASURED_SIZE
    ) {
      return { width: rootRect.width, height: rootRect.height, measured: true }
    }
    return {
      width: MINDMAP_FALLBACK_VIEWPORT_WIDTH,
      height: MINDMAP_FALLBACK_VIEWPORT_HEIGHT,
      measured: false,
    }
  }

  private viewportSize(): { width: number; height: number } {
    const { width, height } = this.measureViewportElement()
    return { width, height }
  }

  private applyFitViewport(): void {
    const { width, height } = this.viewportSize()
    const { bounds } = this.layout
    const pad = 72
    const fitZoom = clampMindMapZoom(
      Math.min(
        (width - pad * 2) / Math.max(1, bounds.width),
        (height - pad * 2) / Math.max(1, bounds.height),
        1,
      ),
    )
    const cx = bounds.minX + bounds.width / 2
    const cy = bounds.minY + bounds.height / 2
    this.viewport = {
      x: width / 2 - cx * fitZoom,
      y: height / 2 - cy * fitZoom,
      zoom: fitZoom,
    }
  }

  private centerOnNode(nodeId: string): void {
    const ln = this.layout.nodeMap.get(nodeId)
    if (!ln) return
    const { width, height } = this.viewportSize()
    const cx = ln.x + ln.width / 2
    const cy = ln.y + ln.height / 2
    this.viewport = {
      x: width / 2 - cx * this.viewport.zoom,
      y: height / 2 - cy * this.viewport.zoom,
      zoom: this.viewport.zoom,
    }
  }

  private ensureNodeInView(nodeId: string): void {
    const ln = this.layout.nodeMap.get(nodeId)
    if (!ln) return
    const { width, height } = this.viewportSize()
    const margin = 48
    const left = ln.x * this.viewport.zoom + this.viewport.x
    const right = (ln.x + ln.width) * this.viewport.zoom + this.viewport.x
    const top = ln.y * this.viewport.zoom + this.viewport.y
    const bottom = (ln.y + ln.height) * this.viewport.zoom + this.viewport.y

    let nextX = this.viewport.x
    let nextY = this.viewport.y
    if (left < margin) nextX += margin - left
    else if (right > width - margin) nextX -= right - (width - margin)
    if (top < margin) nextY += margin - top
    else if (bottom > height - margin) nextY -= bottom - (height - margin)

    if (nextX !== this.viewport.x || nextY !== this.viewport.y) {
      this.viewport = { ...this.viewport, x: nextX, y: nextY }
    }
  }

  private zoomAroundCenter(targetZoom: number): void {
    this.cancelPendingInitialFit()
    const { width, height } = this.viewportSize()
    const zoomed = zoomViewportAroundCenter(this.viewport, targetZoom, width, height)
    this.viewport = clampMindMapViewportForZoom(zoomed, this.layout.bounds, width, height)
    this.render()
  }

  private unmountReact(): void {
    if (this.reactRoot) {
      this.reactRoot.unmount()
      this.reactRoot = null
    }
  }

  private render(): void {
    if (this.disposed || this.suspended || !this.rootEl) return

    if (this.loadError) {
      this.unmountReact()
      this.rootEl.replaceChildren()
      const errWrap = document.createElement('div')
      errWrap.className = 'wb-mindmap-error'
      const titleEl = document.createElement('div')
      titleEl.className = 'wb-mindmap-error-title'
      titleEl.textContent = t('mindmap.errorTitle')
      const descEl = document.createElement('div')
      descEl.className = 'wb-mindmap-error-desc'
      descEl.textContent = t('mindmap.errorCorrupt', { error: this.loadError })
      errWrap.append(titleEl, descEl)
      this.rootEl.append(errWrap)
      return
    }

    if (!this.reactRoot) {
      this.rootEl.replaceChildren()
      this.reactRoot = createRoot(this.rootEl)
    }

    this.reactRoot.render(
      createElement(MindMapCanvasView, {
        layout: this.layout,
        selectedId: this.selectedId,
        editingId: this.editingId,
        editingInitialText: this.editingInitialText,
        layoutMode: this.doc.layout,
        viewport: this.viewport,
        canUndo: canUndo(this.history),
        canRedo: canRedo(this.history),
        canDropTarget: (draggedId, candidateParentId) =>
          this.canDropTarget(draggedId, candidateParentId),
        onSelectNode: (id) => {
          this.selectNode(id)
          this.render()
        },
        onStartEdit: (id) => this.startEditing(id),
        onCommitEdit: (id, text) => this.commitEdit(id, text),
        onCancelEdit: () => this.cancelEdit(),
        onToggleCollapse: (id) => {
          this.toggleCollapseById(id)
        },
        onReparent: (draggedId, targetParentId) => this.handleReparent(draggedId, targetParentId),
        onViewportChange: (next) => {
          this.cancelPendingInitialFit()
          this.viewport = next
          this.render()
        },
        onAddChild: (parentId) => {
          this.addChildNode(parentId)
        },
        onAddSibling: () => {
          this.addSiblingNode()
        },
        onToggleLayout: () => {
          this.toggleLayoutMode()
        },
        onUndo: () => {
          this.undo()
        },
        onRedo: () => {
          this.redo()
        },
        onZoomIn: () => {
          this.zoomIn()
        },
        onZoomOut: () => {
          this.zoomOut()
        },
        onZoomFit: () => {
          this.zoomFit()
        },
        onAgentExpandNode: () => {
          void this.askAgentExpandSelectedNode()
        },
        onAgentGenerateOutline: () => {
          void this.askAgentGenerateOutline()
        },
        onFocusRoot: () => {
          this.rootEl?.focus({ preventScroll: true })
        },
      }),
    )
  }
}
