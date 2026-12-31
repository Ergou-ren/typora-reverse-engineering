// Local terminal card (ADR 0004 §2.3–2.5, ADR 0010 1A+2A+3A, Issue #162).
// Lazily loaded via dynamic `import()` on first terminal creation so startup
// bundle & cold-start time incur zero xterm.js cost.
import { Terminal, type IDisposable, type ITerminalAddon, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { onLocaleChange, t, type Key } from '../../i18n'
import {
  applyTerminalSurfaceToneToDocument,
  getSettings,
  setSettings,
  subscribeSettings,
  TERMINAL_SURFACE_TONES,
  type TerminalSurfaceTone,
} from '../../settings/store'
import type { CardContext, CardEvent, CardInput, CardInstance } from '../../shell/types'
import type { SshTargetInput } from '../../platform/types'
import { sendToAgent } from '../../shell/agentHandoff'
import { getUi, openConfirmDialog, type ConfirmDialogOptions } from '../../shell/uiStore'
import { createDomIcon } from '../../ui/domIcons'
import { formatTerminalOutputBlock } from './ansiStrip'
import { formatSshCardTitle, formatSshSessionTarget } from './sshTarget'
import {
  createPlatformTerminalBackend,
  type TerminalBackend,
  type TerminalOutputEvent,
} from './backend'
import type { TerminalControllableCard } from './commands'
import { classifyTerminalKey, formatBracketedPaste, isSafeWebLinkUrl } from './keyPolicy'
import {
  TerminalContextMenuController,
  type TerminalContextMenuAction,
} from './terminalContextMenu'
import { extractTerminalDiagnosticContext, type TerminalBufferLike } from './terminalDiagnostic'
import {
  readTerminalColorScheme,
  readTerminalSurfaceTone,
  readTerminalTheme,
  resolveTerminalFontFamily,
  subscribeTerminalTheme,
} from './terminalTheme'
import './styles.css'

/** Minimal xterm surface used by TerminalCard (allows faithful fakes in jsdom tests). */
export interface TerminalLike {
  readonly cols: number
  readonly rows: number
  readonly buffer?: {
    readonly active: TerminalBufferLike
  }
  options: {
    theme?: ITheme
    fontFamily?: string
    minimumContrastRatio?: number
  }
  readonly unicode: { activeVersion: string }
  open(parent: HTMLElement): void
  focus(): void
  write(data: string | Uint8Array): void
  clear(): void
  hasSelection(): boolean
  getSelection(): string
  clearSelection(): void
  loadAddon(addon: ITerminalAddon): void
  onData(listener: (data: string) => void): IDisposable
  onTitleChange(listener: (title: string) => void): IDisposable
  onSelectionChange?(listener: () => void): IDisposable
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void
  dispose(): void
}

export interface FitAddonLike extends ITerminalAddon {
  fit(): void
}

export interface TerminalCardDeps {
  backend?: TerminalBackend
  confirmDialog?: (opts: ConfirmDialogOptions) => Promise<boolean>
  createTerminal?: (opts: {
    theme: ITheme
    fontFamily: string
    onWebLink: (event: MouseEvent, uri: string) => void
  }) => { term: TerminalLike; fitAddon: FitAddonLike }
}

/**
 * Click handler for `@xterm/addon-web-links`: requires Cmd/Ctrl+click to prevent
 * accidental navigation and strictly allows only `http:` / `https:` URLs.
 */
export function handleTerminalWebLink(
  event: MouseEvent,
  uri: string,
  openExternalUrl: (url: string) => Promise<void>,
): boolean {
  if (!event.metaKey && !event.ctrlKey) return false
  if (!isSafeWebLinkUrl(uri)) return false
  void openExternalUrl(uri).catch(() => {})
  return true
}

export const TERMINAL_MINIMUM_CONTRAST_RATIO = 4.5

export function defaultCreateTerminal(opts: {
  theme: ITheme
  fontFamily: string
  onWebLink: (event: MouseEvent, uri: string) => void
}): { term: TerminalLike; fitAddon: FitAddonLike } {
  // Decision 1A: xterm.js 6.x built-in DOM renderer ONLY (no WebGL addon, zero CSP changes).
  // Issue #171: enable per-cell WCAG AA minimumContrastRatio so light-theme 256-color/ANSI
  // text stays readable against each cell's actual background while preserving crisp white
  // foregrounds on colored Powerline/p10k segments.
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: opts.fontFamily,
    fontSize: 13,
    lineHeight: 1.35,
    minimumContrastRatio: TERMINAL_MINIMUM_CONTRAST_RATIO,
    scrollback: 5000,
    theme: opts.theme,
  })
  const fitAddon = new FitAddon()
  const unicode11 = new Unicode11Addon()
  const webLinks = new WebLinksAddon((event, uri) => opts.onWebLink(event, uri))
  term.loadAddon(fitAddon)
  term.loadAddon(unicode11)
  term.unicode.activeVersion = '11'
  term.loadAddon(webLinks)
  return { term, fitAddon }
}

export class TerminalCard implements CardInstance, TerminalControllableCard {
  readonly kind = 'terminal' as const

  private ctx: CardContext
  private backend: TerminalBackend
  private confirmDialogFn: (opts: ConfirmDialogOptions) => Promise<boolean>
  private createTerminalFn: NonNullable<TerminalCardDeps['createTerminal']>
  private cwd: string | undefined
  private sshTarget: SshTargetInput | null
  private sessionKindValue: 'local' | 'ssh'
  private sshLabel: string | null
  private shellName: string | null = null

  private container: HTMLElement | null = null
  private rootEl: HTMLElement | null = null
  private exitBarEl: HTMLElement | null = null
  private exitTextEl: HTMLElement | null = null
  private restartBtnEl: HTMLButtonElement | null = null
  private selectionBarEl: HTMLElement | null = null
  private viewportEl: HTMLElement | null = null
  private errorEl: HTMLElement | null = null
  private contextMenu = new TerminalContextMenuController()
  private onViewportContextMenu: ((e: MouseEvent) => void) | null = null

  private term: TerminalLike | null = null
  private fitAddon: FitAddonLike | null = null
  private dataSub: IDisposable | null = null
  private titleSub: IDisposable | null = null
  private selectionSub: IDisposable | null = null
  private unsubTheme: (() => void) | null = null
  private resizeObserver: ResizeObserver | null = null
  private resizeRaf: number | null = null

  private sessionId: string | null = null
  private readyPromise: Promise<string | null> | null = null
  private lastCols = 80
  private lastRows = 24
  private exited = false
  private exitCode: number | null = null
  private disposed = false
  private currentTitle: string
  private listeners = new Set<(event: CardEvent) => void>()
  private uiListeners = new Set<() => void>()

  constructor(ctx: CardContext, input: CardInput, deps: TerminalCardDeps = {}) {
    this.ctx = ctx
    this.cwd = input.cwd
    this.sshTarget = input.sshTarget ?? null
    this.sessionKindValue = this.sshTarget ? 'ssh' : 'local'
    this.sshLabel = this.sshTarget ? formatSshSessionTarget(this.sshTarget) : null
    this.backend = deps.backend ?? createPlatformTerminalBackend(ctx.platform)
    this.confirmDialogFn = deps.confirmDialog ?? openConfirmDialog
    this.createTerminalFn = deps.createTerminal ?? defaultCreateTerminal
    this.currentTitle = this.sshTarget
      ? formatSshCardTitle(this.sshTarget)
      : t('terminal.defaultTitle')
  }

  /** Active PTY session id (exposed for tests & Task 3/4 integrations). */
  getSessionId(): string | null {
    return this.sessionId
  }

  /** Distinguishes local PTY shells from remote SSH sessions (ADR 0018). */
  sessionKind(): 'local' | 'ssh' {
    return this.sessionKindValue
  }

  /** Canonical remote target label (`alias` or `user@host[:port]`), or null for local terminals. */
  sshTargetLabel(): string | null {
    return this.sshLabel
  }

  isExited(): boolean {
    return this.exited
  }

  path(): string | null {
    return null
  }

  title(): string {
    return this.currentTitle
  }

  dirty(): boolean {
    return false
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(type: CardEvent['type']): void {
    for (const l of Array.from(this.listeners)) l({ type })
  }

  private notifyUi(): void {
    for (const fn of Array.from(this.uiListeners)) fn()
  }

  private scheduleFit(): void {
    if (this.disposed) return
    if (this.resizeRaf !== null) return
    if (typeof requestAnimationFrame === 'function') {
      this.resizeRaf = requestAnimationFrame(() => {
        this.resizeRaf = null
        this.fitNow(true)
      })
    } else {
      this.fitNow(true)
    }
  }

  private setTitle(next: string): void {
    const trimmed = next.trim()
    if (!trimmed || trimmed === this.currentTitle) return
    this.currentTitle = trimmed
    this.emit('title')
    this.notifyUi()
  }

  mount(container: HTMLElement): void {
    if (this.disposed) return
    this.container = container
    container.innerHTML = ''

    const initialTone = readTerminalSurfaceTone()
    const root = document.createElement('div')
    root.className = 'wb-terminal'
    root.dataset.cardKind = 'terminal'
    root.dataset.sessionKind = this.sessionKindValue
    root.dataset.termTone = initialTone
    root.dataset.exited = this.exited ? 'true' : 'false'

    const exitBar = document.createElement('div')
    exitBar.className = 'wb-terminal-exitbar'
    exitBar.setAttribute('role', 'status')
    exitBar.hidden = !this.exited

    const exitText = document.createElement('span')
    exitText.className = 'wb-terminal-exitbar-text'

    const exitActions = document.createElement('div')
    exitActions.className = 'wb-terminal-exitbar-actions'

    const restartBtn = document.createElement('button')
    restartBtn.type = 'button'
    restartBtn.className = 'wb-terminal-exitbar-btn wb-terminal-exitbar-primary'
    restartBtn.dataset.terminalAction = 'restart'
    restartBtn.textContent =
      this.sessionKindValue === 'ssh' ? t('terminal.sshReconnect') : t('terminal.restart')
    restartBtn.addEventListener('click', () => {
      void this.restart()
    })

    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'wb-terminal-exitbar-btn wb-terminal-exitbar-close'
    closeBtn.dataset.terminalAction = 'close'
    closeBtn.textContent = t('terminal.close')
    closeBtn.addEventListener('click', () => {
      void this.ctx.requestClose?.()
    })

    exitActions.append(restartBtn, closeBtn)
    exitBar.append(exitText, exitActions)

    const selectionBar = document.createElement('div')
    selectionBar.className = 'wb-terminal-selection-bar'
    selectionBar.setAttribute('role', 'toolbar')
    selectionBar.setAttribute('aria-label', t('terminal.selectionBarAria'))
    selectionBar.hidden = true

    const copySelBtn = document.createElement('button')
    copySelBtn.type = 'button'
    copySelBtn.className = 'wb-terminal-sel-btn'
    copySelBtn.dataset.terminalAction = 'copy-selection'
    copySelBtn.appendChild(createDomIcon('copy', { size: 13 }))
    const copySelLabel = document.createElement('span')
    copySelLabel.textContent = t('terminal.selectionCopy')
    copySelBtn.appendChild(copySelLabel)
    copySelBtn.addEventListener('mousedown', (e) => {
      e.preventDefault() // preserve xterm selection until click fires
      e.stopPropagation()
    })
    copySelBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      void this.copySelection()
    })

    const selDivider = document.createElement('span')
    selDivider.className = 'wb-terminal-sel-divider'
    selDivider.setAttribute('aria-hidden', 'true')

    const insertMdBtn = document.createElement('button')
    insertMdBtn.type = 'button'
    insertMdBtn.className = 'wb-terminal-sel-btn wb-terminal-sel-btn-primary'
    insertMdBtn.dataset.terminalAction = 'insert-markdown'
    insertMdBtn.appendChild(createDomIcon('quote', { size: 13 }))
    const insertMdLabel = document.createElement('span')
    insertMdLabel.textContent = t('terminal.selectionInsertMarkdown')
    insertMdBtn.appendChild(insertMdLabel)
    insertMdBtn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    insertMdBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.insertSelectionToMarkdown()
    })

    selectionBar.append(copySelBtn, selDivider, insertMdBtn)

    const stage = document.createElement('div')
    stage.className = 'wb-terminal-stage'

    const viewport = document.createElement('div')
    viewport.className = 'wb-terminal-viewport'

    this.onViewportContextMenu = (e: MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const rawSel = this.term?.hasSelection() ? this.term.getSelection() : ''
      const hasSelection = rawSel.trim().length > 0
      const canPaste = !this.disposed && !this.exited && Boolean(this.sessionId)
      this.contextMenu.open({
        x: e.clientX,
        y: e.clientY,
        hasSelection,
        canPaste,
        onAction: (action) => this.handleContextMenuAction(action, rawSel),
        onClose: () => this.focus(),
      })
    }
    viewport.addEventListener('contextmenu', this.onViewportContextMenu)

    stage.append(selectionBar, viewport)
    root.append(exitBar, stage)
    container.appendChild(root)

    this.rootEl = root
    this.exitBarEl = exitBar
    this.exitTextEl = exitText
    this.restartBtnEl = restartBtn
    this.selectionBarEl = selectionBar
    this.viewportEl = viewport
    this.errorEl = null

    const theme = readTerminalTheme(document, initialTone)
    const fontFamily = resolveTerminalFontFamily()
    const { term, fitAddon } = this.createTerminalFn({
      theme,
      fontFamily,
      onWebLink: (event, uri) => {
        handleTerminalWebLink(event, uri, (url) => this.ctx.platform.openExternalUrl(url))
      },
    })
    this.term = term
    this.fitAddon = fitAddon

    term.attachCustomKeyEventHandler((ev) => this.handleCustomKey(ev))
    term.open(viewport)

    this.dataSub = term.onData((data) => {
      if (this.disposed || this.exited || !this.sessionId) return
      void this.backend.write(this.sessionId, data).catch(() => {})
    })
    this.titleSub = term.onTitleChange((nextTitle) => {
      this.setTitle(nextTitle)
    })
    this.selectionSub =
      term.onSelectionChange?.(() => {
        this.syncSelectionBar()
      }) ?? null

    this.unsubTheme = subscribeTerminalTheme((nextTheme, nextTone) => {
      if (this.disposed) return
      if (this.rootEl) {
        this.rootEl.dataset.termTone = nextTone
      }
      if (this.term) {
        this.term.options.theme = nextTheme
      }
      this.scheduleFit()
    })

    this.fitNow(false)
    this.installResizeObserver(viewport)

    if (this.sessionId) {
      void this.reattach()
    } else {
      void this.spawnSession()
    }
    this.syncExitBanner()
    this.syncSelectionBar()
  }

  /**
   * Renders the compact pure-paper soft C1 "✦ Diagnose Recent Error" action pill
   * inside the card titlebar (Issue #339, works on both local & SSH terminals).
   */
  mountTitleBarActions(el: HTMLElement): () => void {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'wb-term-diagnose-btn'
    btn.dataset.terminalAction = 'diagnose-error'

    const icon = createDomIcon('sparkles', { size: 12 })
    const label = document.createElement('span')
    label.className = 'wb-term-diagnose-label'
    btn.append(icon, label)

    const stopDragAndPreserveSelection = (e: Event) => {
      e.preventDefault()
      e.stopPropagation()
    }
    btn.addEventListener('pointerdown', (e) => {
      e.stopPropagation()
    })
    btn.addEventListener('mousedown', stopDragAndPreserveSelection)
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      void this.diagnoseRecentError()
    })

    const syncLabel = () => {
      const text = t('terminal.diagnoseRecentError')
      label.textContent = text
      btn.title = t('terminal.diagnoseRecentErrorTip')
      btn.setAttribute('aria-label', text)
    }

    syncLabel()
    el.replaceChildren(btn)
    const unsubLocale = onLocaleChange(syncLabel)
    return () => {
      unsubLocale()
      el.replaceChildren()
    }
  }

  /**
   * Renders the unified 29px card bottom bar (Issue #301):
   * live status dot + local/SSH session status on the left; lightweight Clear
   * button + 3-tone canvas switcher (`default` / `mist` / `slate`) on the right.
   */
  mountBottomBar(el: HTMLElement): () => void {
    const status = document.createElement('div')
    status.className = 'wb-term-bar-status'

    const statusDot = document.createElement('span')
    statusDot.className = 'wb-term-status-dot'
    statusDot.setAttribute('aria-hidden', 'true')

    const statusText = document.createElement('span')
    statusText.className = 'wb-term-status-text'
    status.append(statusDot, statusText)

    const right = document.createElement('div')
    right.className = 'wb-term-bar-right'

    const clearBtn = document.createElement('button')
    clearBtn.type = 'button'
    clearBtn.className = 'wb-term-bar-btn'
    clearBtn.dataset.terminalAction = 'clear'
    clearBtn.addEventListener('click', () => {
      this.clear()
      this.focus()
    })

    const sep = document.createElement('span')
    sep.className = 'wb-term-bar-sep'
    sep.setAttribute('aria-hidden', 'true')
    sep.textContent = '·'

    const tones = document.createElement('div')
    tones.className = 'wb-term-bar-tones'
    tones.setAttribute('role', 'radiogroup')

    const toneLabelKey = (tone: TerminalSurfaceTone): Key => `terminal.surfaceTone.${tone}`
    const selectTone = (tone: TerminalSurfaceTone, focusBtn?: HTMLButtonElement) => {
      applyTerminalSurfaceToneToDocument(tone)
      void setSettings({ 'terminal.surfaceTone': tone })
      focusBtn?.focus()
    }
    const toneBtns: Array<{ tone: TerminalSurfaceTone; btn: HTMLButtonElement }> =
      TERMINAL_SURFACE_TONES.map((tone, idx) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'wb-term-tone-dot'
        btn.dataset.tone = tone
        btn.setAttribute('role', 'radio')
        btn.addEventListener('click', () => selectTone(tone))
        btn.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
            e.preventDefault()
            const nextIdx = (idx + 1) % TERMINAL_SURFACE_TONES.length
            selectTone(TERMINAL_SURFACE_TONES[nextIdx], toneBtns[nextIdx]?.btn)
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
            e.preventDefault()
            const prevIdx =
              (idx - 1 + TERMINAL_SURFACE_TONES.length) % TERMINAL_SURFACE_TONES.length
            selectTone(TERMINAL_SURFACE_TONES[prevIdx], toneBtns[prevIdx]?.btn)
          }
        })
        tones.appendChild(btn)
        return { tone, btn }
      })

    right.append(clearBtn, sep, tones)
    el.replaceChildren(status, right)

    const syncTones = () => {
      const activeTone = getSettings()['terminal.surfaceTone']
      tones.setAttribute('aria-label', t('terminal.surfaceToneGroup'))
      for (const { tone, btn } of toneBtns) {
        const label = t(toneLabelKey(tone))
        const active = tone === activeTone
        btn.title = label
        btn.setAttribute('aria-label', label)
        btn.setAttribute('aria-checked', String(active))
        btn.tabIndex = active ? 0 : -1
      }
    }

    const sync = () => {
      statusDot.dataset.state = this.exited ? 'exited' : 'running'
      if (this.exited) {
        if (this.sessionKindValue === 'ssh') {
          statusText.textContent =
            this.exitCode !== null
              ? t('terminal.barSshDisconnectedCode', { code: this.exitCode })
              : t('terminal.barSshDisconnected')
        } else {
          statusText.textContent =
            this.exitCode !== null
              ? t('terminal.barExitedCode', { code: this.exitCode })
              : t('terminal.barExited')
        }
      } else if (this.sessionKindValue === 'ssh') {
        statusText.textContent = t('terminal.barSshConnected', {
          target: this.sshLabel ?? this.currentTitle,
        })
      } else {
        statusText.textContent = this.shellName
          ? t('terminal.barLocal', { shell: this.shellName })
          : t('terminal.defaultTitle')
      }
      clearBtn.textContent = t('terminal.barClear')
      syncTones()
    }

    sync()
    this.uiListeners.add(sync)
    const unsubToneSettings = subscribeSettings(syncTones)
    const unsubLocale = onLocaleChange(sync)
    return () => {
      this.uiListeners.delete(sync)
      unsubToneSettings()
      unsubLocale()
      el.replaceChildren()
    }
  }

  unmount(): void {
    this.teardownView()
    if (this.container) {
      this.container.innerHTML = ''
      this.container = null
    }
  }

  private teardownView(): void {
    this.contextMenu.close(false)
    if (this.viewportEl && this.onViewportContextMenu) {
      this.viewportEl.removeEventListener('contextmenu', this.onViewportContextMenu)
    }
    this.onViewportContextMenu = null
    if (this.resizeRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.resizeRaf)
      this.resizeRaf = null
    }
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    this.unsubTheme?.()
    this.unsubTheme = null
    this.dataSub?.dispose()
    this.dataSub = null
    this.titleSub?.dispose()
    this.titleSub = null
    this.selectionSub?.dispose()
    this.selectionSub = null
    this.fitAddon?.dispose()
    this.fitAddon = null
    this.term?.dispose()
    this.term = null
    this.rootEl = null
    this.exitBarEl = null
    this.exitTextEl = null
    this.restartBtnEl = null
    this.selectionBarEl = null
    this.viewportEl = null
    this.errorEl = null
  }

  focus(): void {
    this.term?.focus()
  }

  clear(): void {
    this.term?.clear()
    this.syncSelectionBar()
  }

  async copySelection(): Promise<boolean> {
    if (!this.term || !this.term.hasSelection()) return false
    const text = this.term.getSelection()
    if (!text) return false
    const ok = await this.ctx.platform.writeClipboardText(text)
    if (ok) {
      this.term.clearSelection()
      this.syncSelectionBar()
    }
    return ok
  }

  async pasteFromClipboard(): Promise<boolean> {
    if (this.disposed || this.exited || !this.sessionId) return false
    const text = await this.ctx.platform.readClipboardText()
    if (!text) return false
    await this.backend.write(this.sessionId, formatBracketedPaste(text))
    return true
  }

  /**
   * Writes prepared input (from 4A Markdown -> Terminal send) into this
   * session's PTY stdin, waiting for initial spawn completion if freshly opened.
   */
  async sendInput(data: string): Promise<boolean> {
    if (this.disposed || this.exited || !data) return false
    if (!this.sessionId && this.readyPromise) {
      await this.readyPromise
    }
    if (this.disposed || this.exited || !this.sessionId) return false
    await this.backend.write(this.sessionId, data)
    this.focus()
    return true
  }

  /**
   * Strips ANSI/OSC escapes from the active terminal selection, wraps it in a
   * dynamically-sized safe backtick fence, and inserts it into the most recently
   * focused Markdown card as a single undoable edit (ADR 0010 §2.4, Issue #164).
   */
  insertSelectionToMarkdown(): boolean {
    const raw = this.term?.hasSelection() ? this.term.getSelection() : ''
    const block = formatTerminalOutputBlock(raw)
    if (!block) {
      this.ctx.notify('info', t('terminal.insertEmptySelection'))
      return false
    }
    const inserted = this.ctx.insertIntoLastMarkdownCard?.(block, { asBlock: true }) ?? false
    if (!inserted) {
      this.ctx.notify('info', t('terminal.insertNoMarkdownCard'))
      return false
    }
    this.term?.clearSelection()
    this.syncSelectionBar()
    this.ctx.notify('success', t('terminal.insertedToMarkdown'))
    return true
  }

  /**
   * Extracts diagnostic context (active selection first, else up to last 40 non-empty
   * lines from xterm.js active buffer) and routes it into the preferred AI Agent via
   * the unified Agent handoff bus (Issue #339).
   */
  async diagnoseRecentError(opts?: {
    selectionOnly?: boolean
    selectionOverride?: string
  }): Promise<boolean> {
    if (this.disposed) return false
    const selection =
      opts?.selectionOverride !== undefined
        ? opts.selectionOverride
        : this.term?.hasSelection()
          ? this.term.getSelection()
          : ''

    const payload = extractTerminalDiagnosticContext({
      selection,
      buffer: this.term?.buffer?.active ?? null,
      sessionKind: this.sessionKindValue,
      cwd: this.cwd,
      sshTarget: this.sshLabel,
      shellName: this.shellName,
      title: this.currentTitle,
      workspaceRoot: getUi().workspaceRoot,
      exitCode: this.exitCode,
      exited: this.exited,
      selectionOnly: opts?.selectionOnly,
    })

    if (!payload) {
      this.ctx.notify(
        'info',
        opts?.selectionOnly ? t('terminal.diagnoseEmptySelection') : t('terminal.diagnoseEmpty'),
      )
      return false
    }

    await sendToAgent(
      {
        contexts: [payload.attachment],
        prompt: payload.prompt,
        autoSend: true,
        source: payload.source === 'selection' ? 'terminal-selection' : 'terminal-diagnose',
      },
      this.ctx.platform,
    )
    return true
  }

  private handleContextMenuAction(
    action: TerminalContextMenuAction,
    capturedSelection: string,
  ): void {
    switch (action) {
      case 'copy':
        void this.copySelection()
        break
      case 'paste':
        void this.pasteFromClipboard()
        break
      case 'insert-markdown':
        this.insertSelectionToMarkdown()
        break
      case 'diagnose-selection':
        void this.diagnoseRecentError({
          selectionOnly: true,
          selectionOverride: capturedSelection,
        })
        break
      case 'diagnose-recent':
        void this.diagnoseRecentError({
          selectionOverride: capturedSelection,
        })
        break
    }
  }

  /** Reattaches to an existing Rust PTY session and replays its 1 MiB ring buffer. */
  async reattach(): Promise<void> {
    if (this.disposed || !this.sessionId) return
    const sid = this.sessionId
    try {
      const res = await this.backend.attach(sid, (ev) => this.handleOutputEvent(sid, ev))
      if (this.disposed || this.sessionId !== sid) return
      if (res.buffer && res.buffer.length > 0) {
        this.term?.write(res.buffer)
      }
      this.exited = res.exited
      this.exitCode = res.exitCode
      this.syncExitBanner()
      this.fitNow(true)
    } catch (err) {
      this.showError(err instanceof Error ? err.message : String(err))
    }
  }

  async restart(): Promise<void> {
    if (this.disposed) return
    const prevId = this.sessionId
    this.sessionId = null
    if (prevId && !this.exited) {
      await this.backend.kill(prevId).catch(() => {})
    }
    this.exited = false
    this.exitCode = null
    this.clearError()
    this.syncExitBanner()
    this.emit('mode')
    this.term?.clear()
    await this.spawnSession()
    this.focus()
  }

  /**
   * Close protection (ADR 0010 §2.3, Issue #162):
   * - Exited session or idle shell prompt: closes silently without prompt.
   * - Active foreground child process (e.g. build / ssh / vim): prompts via
   *   unified in-app `ConfirmDialog` (`tone: 'danger'`).
   */
  async confirmClose(): Promise<boolean> {
    if (this.disposed || this.exited || !this.sessionId) return true
    let status: { hasForegroundProcess: boolean; processName?: string | null }
    try {
      status = await this.backend.hasForegroundProcess(this.sessionId)
    } catch {
      return true
    }
    if (!status.hasForegroundProcess) return true
    if (this.sessionKindValue === 'ssh') {
      return this.confirmDialogFn({
        title: t('terminal.sshCloseConfirmTitle'),
        message: t('terminal.sshCloseConfirmMessage', {
          target: this.sshLabel ?? this.currentTitle,
        }),
        confirmLabel: t('terminal.sshCloseConfirmAction'),
        cancelLabel: t('dialog.cancel'),
        tone: 'danger',
      })
    }
    const processName = status.processName?.trim()
    return this.confirmDialogFn({
      title: t('terminal.closeConfirmTitle'),
      message: processName
        ? t('terminal.closeConfirmMessageNamed', { process: processName })
        : t('terminal.closeConfirmMessage'),
      confirmLabel: t('terminal.closeConfirmAction'),
      cancelLabel: t('dialog.cancel'),
      tone: 'danger',
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const sid = this.sessionId
    this.sessionId = null
    this.teardownView()
    if (sid) {
      void this.backend.kill(sid).catch(() => {})
    }
    this.listeners.clear()
    this.uiListeners.clear()
  }

  private handleCustomKey(ev: KeyboardEvent): boolean {
    const hasSelection = this.term?.hasSelection() ?? false
    const action = classifyTerminalKey(ev, this.ctx.platform.os, hasSelection)
    if (action === 'pica') {
      // Return false so xterm does NOT consume the event — let it reach Pica's
      // global command dispatcher or native macOS menu accelerator.
      return false
    }
    if (action === 'copy') {
      if (ev.type === 'keydown') {
        ev.preventDefault()
        ev.stopPropagation()
        void this.copySelection()
      }
      return false
    }
    if (action === 'paste') {
      if (ev.type === 'keydown') {
        ev.preventDefault()
        ev.stopPropagation()
        void this.pasteFromClipboard()
      }
      return false
    }
    if (action === 'noop') {
      if (ev.type === 'keydown') {
        ev.preventDefault()
        ev.stopPropagation()
      }
      return false
    }
    return true
  }

  private spawnSession(): Promise<string | null> {
    const cols = Math.max(2, this.term?.cols ?? this.lastCols)
    const rows = Math.max(1, this.term?.rows ?? this.lastRows)
    this.lastCols = cols
    this.lastRows = rows
    // Bind sessionId slot before events arrive so immediate output is never dropped.
    let activeId: string | null = null
    const bufferedBeforeId: TerminalOutputEvent[] = []
    const promise = (async (): Promise<string | null> => {
      try {
        const colorScheme = readTerminalColorScheme()
        const onEv = (ev: TerminalOutputEvent) => {
          if (!activeId) {
            bufferedBeforeId.push(ev)
            return
          }
          this.handleOutputEvent(activeId, ev)
        }
        const info = this.sshTarget
          ? await (this.backend.spawnSsh
              ? this.backend.spawnSsh({ target: this.sshTarget, cols, rows, colorScheme }, onEv)
              : Promise.reject(new Error('SSH terminal backend is unavailable')))
          : await this.backend.spawn({ cwd: this.cwd, cols, rows, colorScheme }, onEv)
        if (this.disposed) {
          void this.backend.kill(info.sessionId).catch(() => {})
          return null
        }
        activeId = info.sessionId
        this.sessionId = info.sessionId
        if (info.cwd) this.cwd = info.cwd
        if (info.sshTarget) this.sshLabel = info.sshTarget
        if (info.shell) {
          const base = info.shell.split(/[\\/]/).filter(Boolean).pop()
          if (base) this.shellName = base
        }
        if (info.title) this.setTitle(info.title)
        for (const ev of bufferedBeforeId) this.handleOutputEvent(activeId, ev)
        this.notifyUi()
        this.fitNow(true)
        return info.sessionId
      } catch (err) {
        if (this.disposed) return null
        const msg = err instanceof Error ? err.message : String(err)
        this.showError(
          this.sshTarget
            ? t('terminal.sshSpawnFailed', { error: msg })
            : t('terminal.spawnFailed', { error: msg }),
        )
        return null
      }
    })()
    this.readyPromise = promise
    return promise
  }

  private handleOutputEvent(sid: string, ev: TerminalOutputEvent): void {
    if (this.disposed || this.sessionId !== sid) return
    if (ev.type === 'data') {
      this.term?.write(ev.data)
      return
    }
    if (ev.type === 'exit') {
      this.exited = true
      this.exitCode = ev.exitCode
      this.syncExitBanner()
      this.emit('mode')
    }
  }

  private syncSelectionBar(): void {
    if (!this.selectionBarEl) return
    const hasSel = Boolean(this.term?.hasSelection() && this.term.getSelection().trim().length > 0)
    this.selectionBarEl.hidden = !hasSel
  }

  private syncExitBanner(): void {
    if (this.rootEl) {
      this.rootEl.dataset.exited = this.exited ? 'true' : 'false'
    }
    this.notifyUi()
    if (!this.exitBarEl || !this.exitTextEl) return
    if (!this.exited) {
      this.exitBarEl.hidden = true
      return
    }
    if (this.restartBtnEl) {
      this.restartBtnEl.textContent =
        this.sessionKindValue === 'ssh' ? t('terminal.sshReconnect') : t('terminal.restart')
    }
    if (this.sessionKindValue === 'ssh') {
      this.exitTextEl.textContent =
        this.exitCode !== null
          ? t('terminal.sshDisconnected', { code: this.exitCode })
          : t('terminal.sshDisconnectedUnknown')
    } else {
      this.exitTextEl.textContent =
        this.exitCode !== null
          ? t('terminal.exited', { code: this.exitCode })
          : t('terminal.exitedUnknown')
    }
    this.exitBarEl.hidden = false
  }

  private showError(message: string): void {
    if (!this.rootEl) return
    if (!this.errorEl) {
      const el = document.createElement('div')
      el.className = 'wb-terminal-error'
      el.setAttribute('role', 'alert')
      this.rootEl.prepend(el)
      this.errorEl = el
    }
    this.errorEl.textContent = message
  }

  private clearError(): void {
    this.errorEl?.remove()
    this.errorEl = null
  }

  private installResizeObserver(viewport: HTMLElement): void {
    if (typeof ResizeObserver === 'undefined') return
    this.resizeObserver = new ResizeObserver(() => {
      this.scheduleFit()
    })
    this.resizeObserver.observe(viewport)
  }

  /** Fits xterm to viewport and syncs changed cols/rows to the PTY backend. */
  fitNow(syncBackend = true): void {
    if (this.disposed || !this.fitAddon || !this.term || !this.viewportEl) return
    // Skip when parked in hidden `.wb-stashhost` (0×0) so PTY dimensions stay intact.
    if (this.viewportEl.clientWidth === 0 && this.viewportEl.clientHeight === 0) return
    try {
      this.fitAddon.fit()
    } catch {
      return
    }
    const cols = this.term.cols
    const rows = this.term.rows
    if (cols < 2 || rows < 1) return
    if (
      syncBackend &&
      this.sessionId &&
      !this.exited &&
      (cols !== this.lastCols || rows !== this.lastRows)
    ) {
      this.lastCols = cols
      this.lastRows = rows
      void this.backend.resize(this.sessionId, cols, rows).catch(() => {})
    }
  }
}
