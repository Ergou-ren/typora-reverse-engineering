// DrawingCard (ADR 0020, Issue #207): lazy-loaded offline Excalidraw `.excalidraw`
// canvas card with 4-theme sync, atomic save/save-as, bitmap snapshot, shelf
// hibernation preserving viewport & dirty state, and ADR 0002 shortcut isolation.
import { getLocale, onLocaleChange, t } from '../../i18n'
import { subscribeSettings } from '../../settings/store'
import type {
  CardContext,
  CardEvent,
  CardInput,
  CardInstance,
  CardLocation,
  StructureNode,
  SuspendedState,
} from '../../shell/types'
import {
  mountDefaultDrawingSurface,
  type DrawingSurfaceFactory,
  type ExcalidrawApiLike,
  type ExcalidrawLangCode,
  type ExcalidrawTheme,
  type MountedDrawingSurface,
} from './surface'
import {
  computeSceneSignature,
  createEmptyExcalidrawScene,
  ensureExcalidrawAssetPath,
  extractSceneFrames,
  parseExcalidrawScene,
  sanitizeExcalidrawAppState,
  serializeExcalidrawScene,
  type ExcalidrawSceneData,
} from './scene'
import { formatDrawingEmbedMarkdown, formatDrawingExportFileName } from './embed'

export interface DrawingCardDeps {
  /** Test seam: custom surface factory (defaults to offline React Excalidraw). */
  mountSurface?: DrawingSurfaceFactory
  /** Optional pre-parsed scene (loaded by module `create` or tests). */
  initialScene?: ExcalidrawSceneData
  /** Optional initial parse/load error message. */
  initialError?: string | null
  /** Optional initial dirty state. */
  initialDirty?: boolean
}

interface DrawingSuspendedState {
  v: 1
  scene: ExcalidrawSceneData
  dirty: boolean
  savedSignature: string
}

function fileBaseName(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function readCurrentDrawingTheme(): ExcalidrawTheme {
  if (typeof document === 'undefined') return 'light'
  const attr = document.documentElement.getAttribute('data-theme')?.toLowerCase() ?? ''
  return attr === 'dark' || attr === 'nord' ? 'dark' : 'light'
}

function readCurrentDrawingLang(): ExcalidrawLangCode {
  return getLocale() === 'zh' ? 'zh-CN' : 'en'
}

function cloneScene(scene: ExcalidrawSceneData, includeViewport = true): ExcalidrawSceneData {
  return {
    type: 'excalidraw',
    version: scene.version,
    source: scene.source,
    elements: scene.elements.map((el) => ({ ...el })),
    appState: sanitizeExcalidrawAppState(scene.appState, includeViewport),
    files: { ...scene.files },
  }
}

function isDrawingSuspendedState(state: unknown): state is DrawingSuspendedState {
  if (typeof state !== 'object' || state === null) return false
  const s = state as Record<string, unknown>
  return (
    s.v === 1 && typeof s.scene === 'object' && s.scene !== null && typeof s.dirty === 'boolean'
  )
}

function elementsAndFilesKey(
  elements: readonly Record<string, unknown>[],
  files: Record<string, unknown>,
): string {
  const elParts: string[] = []
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i]
    if (el.isDeleted === true) continue
    elParts.push(`${String(el.id ?? i)}:${String(el.version ?? 0)}:${String(el.versionNonce ?? 0)}`)
  }
  return JSON.stringify({ e: elParts, f: Object.keys(files).sort() })
}

export class DrawingCard implements CardInstance {
  readonly kind = 'drawing' as const

  private readonly ctx: CardContext
  private readonly mountSurfaceFn: DrawingSurfaceFactory
  private filePath: string | null
  private scene: ExcalidrawSceneData
  private loadError: string | null
  private savedSignature: string
  private initialElementsKey: string
  private awaitingInitialSync: boolean
  private dirtyFlag: boolean
  private frameSig = ''

  private root: HTMLDivElement | null = null
  private surfaceHost: HTMLDivElement | null = null
  private errorEl: HTMLDivElement | null = null
  private surface: MountedDrawingSurface | null = null
  private api: ExcalidrawApiLike | null = null
  private theme: ExcalidrawTheme = readCurrentDrawingTheme()
  private langCode: ExcalidrawLangCode = readCurrentDrawingLang()

  private themeObserver: MutationObserver | null = null
  private unsubSettings: (() => void) | null = null
  private unsubLocale: (() => void) | null = null
  private suspended = false
  private disposed = false

  private readonly listeners = new Set<(event: CardEvent) => void>()

  constructor(ctx: CardContext, input: CardInput, deps: DrawingCardDeps = {}) {
    this.ctx = ctx
    this.mountSurfaceFn = deps.mountSurface ?? mountDefaultDrawingSurface
    this.filePath = input.path
    this.loadError = deps.initialError ?? null

    if (deps.initialScene) {
      this.scene = cloneScene(deps.initialScene)
    } else if (typeof input.text === 'string') {
      const parsed = parseExcalidrawScene(input.text)
      if (parsed.ok) {
        this.scene = parsed.scene
      } else {
        this.scene = createEmptyExcalidrawScene()
        this.loadError = parsed.error
      }
    } else {
      this.scene = createEmptyExcalidrawScene()
    }

    this.savedSignature = computeSceneSignature(
      this.scene.elements,
      this.scene.appState,
      this.scene.files,
    )
    this.initialElementsKey = elementsAndFilesKey(this.scene.elements, this.scene.files)
    this.awaitingInitialSync = !deps.initialDirty
    this.dirtyFlag = Boolean(deps.initialDirty)
    this.frameSig = JSON.stringify(extractSceneFrames(this.scene.elements))
  }

  path(): string | null {
    return this.filePath
  }

  rebindPath(newPath: string): void {
    if (this.disposed || this.filePath === newPath) return
    this.filePath = newPath
    this.emit({ type: 'path' })
    this.emit({ type: 'title' })
  }

  title(): string {
    if (!this.filePath) return t('drawing.untitled')
    return fileBaseName(this.filePath)
  }

  dirty(): boolean {
    return this.dirtyFlag
  }

  /** Exposed for tests & B2 integration. */
  getScene(): ExcalidrawSceneData {
    return cloneScene(this.scene)
  }

  /** Exposed for tests. */
  getTheme(): ExcalidrawTheme {
    return this.theme
  }

  /** Exposed for tests. */
  isSurfaceMounted(): boolean {
    return this.surface !== null
  }

  structure(): StructureNode[] {
    if (this.loadError) return []
    return extractSceneFrames(this.scene.elements).map((frame) => ({
      title: frame.title,
      fragment: frame.id,
    }))
  }

  locate(location: CardLocation): void {
    if (!location.fragment || !this.api?.scrollToContent) return
    const target = this.scene.elements.find(
      (el) => el.id === location.fragment && el.isDeleted !== true,
    )
    if (target) {
      this.api.scrollToContent(target, { fitToContent: true, animate: true })
    }
  }

  mount(container: HTMLElement): void {
    if (this.disposed) return
    ensureExcalidrawAssetPath()

    if (!this.root) {
      const root = document.createElement('div')
      root.className = 'wb-drawing-root'
      root.tabIndex = -1

      const surfaceHost = document.createElement('div')
      surfaceHost.className = 'wb-drawing-surface'

      const errorEl = document.createElement('div')
      errorEl.className = 'wb-drawing-status wb-drawing-error'
      errorEl.hidden = true

      root.append(errorEl, surfaceHost)
      this.root = root
      this.surfaceHost = surfaceHost
      this.errorEl = errorEl
    }

    if (this.root.parentElement !== container) {
      container.appendChild(this.root)
    }

    this.attachWatchers()

    if (this.loadError) {
      this.renderError(this.loadError)
      return
    }

    if (this.suspended) {
      return
    }

    if (!this.surface) {
      this.mountActiveSurface()
    }
  }

  unmount(): void {
    this.root?.remove()
  }

  focus(): void {
    const inner = this.root?.querySelector<HTMLElement>('.excalidraw')
    ;(inner ?? this.root)?.focus({ preventScroll: true })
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
      : `${t('drawing.untitledFileBase')}.excalidraw`
    const defaultDirDoc = this.filePath ?? this.ctx.lastMarkdownCardPath?.() ?? null
    let chosen: string | null
    try {
      chosen = await this.ctx.platform.saveExportDialog(
        suggestedName,
        'excalidraw',
        defaultDirDoc,
        t('drawing.saveDialogTitle'),
      )
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.save', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
    if (!chosen || this.disposed) return false
    // Preserve the exact dialog-returned path so Rust PathGrant verification
    // always succeeds even when saving outside the workspace root.
    return this.writeToPath(chosen)
  }

  /**
   * Exports the current drawing offline as SVG, writes it into the sibling
   * `assets/` folder of the most recently active Markdown card, and inserts
   * `![stem](assets/stem.svg)` (+ relative `.excalidraw` link back when saved)
   * as a single undoable edit (ADR 0020 2A, Issue #210).
   */
  async exportSvgToMarkdown(): Promise<boolean> {
    if (this.disposed || this.loadError || !this.surface) return false
    this.syncLatestFromApi()
    if (!this.hasVisibleElements()) {
      this.ctx.notify('warning', t('drawing.exportEmpty'))
      return false
    }
    const targetMdPath = this.ctx.lastMarkdownCardPath?.()
    if (targetMdPath === undefined) {
      this.ctx.notify('warning', t('drawing.embedNoMarkdownCard'))
      return false
    }
    if (targetMdPath === null) {
      this.ctx.notify('warning', t('drawing.embedUntitledMarkdown'))
      return false
    }
    try {
      const svgText = await this.surface.exportSvg(this.scene, this.theme)
      if (!svgText || this.disposed) {
        if (!this.disposed) this.ctx.notify('warning', t('drawing.exportEmpty'))
        return false
      }
      const fileName = formatDrawingExportFileName(this.filePath, 'svg', this.ctx.platform.os)
      const svgBytes = new TextEncoder().encode(svgText)
      const svgRelPath = await this.ctx.platform.importImage(
        targetMdPath,
        svgBytes,
        fileName,
        'image/svg+xml',
      )
      if (this.disposed) return false
      const markdown = formatDrawingEmbedMarkdown({
        svgRelPath,
        drawingPath: this.filePath,
        targetMarkdownPath: targetMdPath,
        editLinkLabel: t('drawing.editSourceLink'),
        os: this.ctx.platform.os,
      })
      const inserted = this.ctx.insertIntoLastMarkdownCard?.(markdown, { asBlock: true }) ?? false
      if (!inserted) {
        this.ctx.notify('warning', t('drawing.embedNoMarkdownCard'))
        return false
      }
      this.ctx.notify('success', t('drawing.embeddedToMarkdown', { path: svgRelPath }))
      return true
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.export', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
  }

  /** Exports the current drawing offline as a standalone `.svg` file via Save dialog. */
  async exportSvgToFile(): Promise<boolean> {
    if (this.disposed || this.loadError || !this.surface) return false
    this.syncLatestFromApi()
    if (!this.hasVisibleElements()) {
      this.ctx.notify('warning', t('drawing.exportEmpty'))
      return false
    }
    try {
      const svgText = await this.surface.exportSvg(this.scene, this.theme)
      if (!svgText || this.disposed) {
        if (!this.disposed) this.ctx.notify('warning', t('drawing.exportEmpty'))
        return false
      }
      const suggested = formatDrawingExportFileName(this.filePath, 'svg', this.ctx.platform.os)
      const defaultDirDoc = this.filePath ?? this.ctx.lastMarkdownCardPath?.() ?? null
      const chosen = await this.ctx.platform.saveExportDialog(
        suggested,
        'svg',
        defaultDirDoc,
        t('drawing.exportSvgTitle'),
      )
      if (!chosen || this.disposed) return false
      await this.ctx.platform.writeTextFile(chosen, svgText)
      this.ctx.notify('success', t('drawing.exportedFile', { file: fileBaseName(chosen) }))
      return true
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.export', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
  }

  /** Exports the current drawing offline as a `.png` file via Save dialog. */
  async exportPngToFile(): Promise<boolean> {
    if (this.disposed || this.loadError || !this.surface) return false
    this.syncLatestFromApi()
    if (!this.hasVisibleElements()) {
      this.ctx.notify('warning', t('drawing.exportEmpty'))
      return false
    }
    try {
      const pngBytes = await this.surface.exportPng(this.scene, this.theme)
      if (!pngBytes || pngBytes.length === 0 || this.disposed) {
        if (!this.disposed) this.ctx.notify('warning', t('drawing.exportEmpty'))
        return false
      }
      const suggested = formatDrawingExportFileName(this.filePath, 'png', this.ctx.platform.os)
      const defaultDirDoc = this.filePath ?? this.ctx.lastMarkdownCardPath?.() ?? null
      const chosen = await this.ctx.platform.saveExportDialog(
        suggested,
        'png',
        defaultDirDoc,
        t('drawing.exportPngTitle'),
      )
      if (!chosen || this.disposed) return false
      await this.ctx.platform.writeBinaryFile(chosen, pngBytes)
      this.ctx.notify('success', t('drawing.exportedFile', { file: fileBaseName(chosen) }))
      return true
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.export', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
  }

  mountBottomBar(el: HTMLElement): () => void {
    const embedBtn = document.createElement('button')
    embedBtn.type = 'button'
    embedBtn.className = 'wb-drawing-bar-btn wb-drawing-bar-btn-primary'
    embedBtn.dataset.action = 'export-svg-to-md'
    embedBtn.addEventListener('click', () => {
      void this.exportSvgToMarkdown()
    })

    const svgBtn = document.createElement('button')
    svgBtn.type = 'button'
    svgBtn.className = 'wb-drawing-bar-btn'
    svgBtn.dataset.action = 'export-svg'
    svgBtn.addEventListener('click', () => {
      void this.exportSvgToFile()
    })

    const pngBtn = document.createElement('button')
    pngBtn.type = 'button'
    pngBtn.className = 'wb-drawing-bar-btn'
    pngBtn.dataset.action = 'export-png'
    pngBtn.addEventListener('click', () => {
      void this.exportPngToFile()
    })

    const spacer = document.createElement('span')
    spacer.className = 'wb-card-titlespace'

    const saveEl = document.createElement('span')
    saveEl.className = 'wb-card-savestate'

    const syncBar = () => {
      const disabled = Boolean(this.loadError)
      embedBtn.textContent = t('drawing.embedToMarkdownBtn')
      embedBtn.title = t('cmd.drawing.exportSvgToMarkdown')
      embedBtn.disabled = disabled
      svgBtn.textContent = t('drawing.exportSvgBtn')
      svgBtn.title = t('cmd.drawing.exportSvg')
      svgBtn.disabled = disabled
      pngBtn.textContent = t('drawing.exportPngBtn')
      pngBtn.title = t('cmd.drawing.exportPng')
      pngBtn.disabled = disabled
      saveEl.dataset.saveState = this.dirtyFlag ? 'dirty' : 'saved'
      saveEl.textContent = this.dirtyFlag ? t('card.unsaved') : t('card.saved')
    }

    el.replaceChildren(embedBtn, svgBtn, pngBtn, spacer, saveEl)
    syncBar()
    const unsubCard = this.onChange((ev) => {
      if (ev.type === 'dirty' || ev.type === 'path') syncBar()
    })
    const unsubLocale = onLocaleChange(() => syncBar())
    return () => {
      unsubCard()
      unsubLocale()
      el.replaceChildren()
    }
  }

  async snapshot(): Promise<ImageBitmap | null> {
    if (this.disposed || this.loadError || !this.surface) return null
    try {
      this.syncLatestFromApi()
      return await this.surface.exportBitmap(this.scene, this.theme)
    } catch {
      return null
    }
  }

  suspend(): SuspendedState {
    this.syncLatestFromApi()
    const state: DrawingSuspendedState = {
      v: 1,
      scene: cloneScene(this.scene),
      dirty: this.dirtyFlag,
      savedSignature: this.savedSignature,
    }
    this.suspended = true
    this.unmountActiveSurface()
    return state
  }

  resume(state: SuspendedState): void {
    if (this.disposed) return
    if (isDrawingSuspendedState(state)) {
      this.scene = cloneScene(state.scene)
      this.dirtyFlag = state.dirty
      this.savedSignature = state.savedSignature
      this.initialElementsKey = elementsAndFilesKey(this.scene.elements, this.scene.files)
      this.awaitingInitialSync = !state.dirty
    }
    this.suspended = false
    if (!this.loadError && this.surfaceHost) {
      this.unmountActiveSurface()
      this.mountActiveSurface()
    }
    this.emit({ type: 'dirty' })
    this.emit({ type: 'structure' })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.detachWatchers()
    this.unmountActiveSurface()
    this.root?.remove()
    this.root = null
    this.surfaceHost = null
    this.errorEl = null
    this.listeners.clear()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private hasVisibleElements(): boolean {
    return this.scene.elements.some((el) => el.isDeleted !== true)
  }

  private emit(event: CardEvent): void {
    for (const listener of Array.from(this.listeners)) {
      listener(event)
    }
  }

  private syncLatestFromApi(): void {
    if (!this.api) return
    const elements = this.api.getSceneElements?.()
    const appState = this.api.getAppState?.()
    const files = this.api.getFiles?.()
    if (elements) {
      this.scene = {
        ...this.scene,
        elements: elements.map((el) => ({ ...el })),
        appState: appState ? { ...this.scene.appState, ...appState } : this.scene.appState,
        files: files ? { ...files } : this.scene.files,
      }
    }
  }

  private async writeToPath(targetPath: string): Promise<boolean> {
    this.syncLatestFromApi()
    const json = serializeExcalidrawScene(this.scene)
    try {
      await this.ctx.platform.writeTextFile(targetPath, json)
    } catch (err) {
      this.ctx.notify(
        'error',
        t('error.save', { error: err instanceof Error ? err.message : String(err) }),
      )
      return false
    }
    if (this.disposed) return true
    const pathChanged = targetPath !== this.filePath
    const wasDirty = this.dirtyFlag
    this.filePath = targetPath
    this.savedSignature = computeSceneSignature(
      this.scene.elements,
      this.scene.appState,
      this.scene.files,
    )
    this.initialElementsKey = elementsAndFilesKey(this.scene.elements, this.scene.files)
    this.awaitingInitialSync = false
    this.dirtyFlag = false
    if (pathChanged) {
      this.emit({ type: 'path' })
      this.emit({ type: 'title' })
    }
    if (wasDirty) {
      this.emit({ type: 'dirty' })
    }
    return true
  }

  private mountActiveSurface(): void {
    if (!this.surfaceHost || this.disposed) return
    if (this.errorEl) this.errorEl.hidden = true
    ensureExcalidrawAssetPath()
    this.theme = readCurrentDrawingTheme()
    this.langCode = readCurrentDrawingLang()
    this.surface = this.mountSurfaceFn(this.surfaceHost, {
      initialScene: cloneScene(this.scene),
      theme: this.theme,
      langCode: this.langCode,
      onSceneChange: (elements, appState, files) =>
        this.handleSceneChange(elements, appState, files),
      onApiReady: (api) => {
        this.api = api
      },
    })
  }

  private unmountActiveSurface(): void {
    this.api = null
    if (this.surface) {
      this.surface.unmount()
      this.surface = null
    }
  }

  private handleSceneChange(
    elements: readonly Record<string, unknown>[],
    appState: Record<string, unknown>,
    files: Record<string, unknown>,
  ): void {
    if (this.disposed || this.suspended) return
    this.scene = {
      ...this.scene,
      elements: elements.map((el) => ({ ...el })),
      appState: {
        ...this.scene.appState,
        ...appState,
      },
      files: { ...files },
    }

    const nextSig = computeSceneSignature(
      this.scene.elements,
      this.scene.appState,
      this.scene.files,
    )
    if (this.awaitingInitialSync) {
      this.awaitingInitialSync = false
      const currentKey = elementsAndFilesKey(this.scene.elements, this.scene.files)
      if (currentKey === this.initialElementsKey) {
        this.savedSignature = nextSig
      }
    }

    const nextDirty = nextSig !== this.savedSignature
    if (nextDirty !== this.dirtyFlag) {
      this.dirtyFlag = nextDirty
      this.emit({ type: 'dirty' })
    }

    const nextFrames = JSON.stringify(extractSceneFrames(this.scene.elements))
    if (nextFrames !== this.frameSig) {
      this.frameSig = nextFrames
      this.emit({ type: 'structure' })
    }
  }

  private renderError(message: string): void {
    if (!this.errorEl) return
    this.unmountActiveSurface()
    this.errorEl.hidden = false
    this.errorEl.replaceChildren()

    const titleEl = document.createElement('div')
    titleEl.className = 'wb-drawing-error-title'
    titleEl.textContent = t('drawing.errorTitle')

    const descEl = document.createElement('div')
    descEl.className = 'wb-drawing-error-desc'
    descEl.textContent = t('drawing.errorCorrupt', { error: message })

    this.errorEl.append(titleEl, descEl)
  }

  private syncAppearance(): void {
    if (this.disposed) return
    const nextTheme = readCurrentDrawingTheme()
    const nextLang = readCurrentDrawingLang()
    const themeChanged = nextTheme !== this.theme
    const langChanged = nextLang !== this.langCode
    if (!themeChanged && !langChanged) return
    this.theme = nextTheme
    this.langCode = nextLang
    this.surface?.updateProps({ theme: nextTheme, langCode: nextLang })
    if (themeChanged) {
      this.api?.updateScene?.({ appState: { theme: nextTheme } })
    }
    if (langChanged && !this.filePath) {
      this.emit({ type: 'title' })
    }
  }

  private attachWatchers(): void {
    if (!this.unsubSettings) {
      this.unsubSettings = subscribeSettings(() => this.syncAppearance())
    }
    if (!this.unsubLocale) {
      this.unsubLocale = onLocaleChange(() => this.syncAppearance())
    }
    if (
      !this.themeObserver &&
      typeof MutationObserver !== 'undefined' &&
      typeof document !== 'undefined'
    ) {
      this.themeObserver = new MutationObserver(() => this.syncAppearance())
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-palette'],
      })
    }
  }

  private detachWatchers(): void {
    this.unsubSettings?.()
    this.unsubSettings = null
    this.unsubLocale?.()
    this.unsubLocale = null
    this.themeObserver?.disconnect()
    this.themeObserver = null
  }
}
