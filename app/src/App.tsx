// Thin shell (ADR 0004): renders the title strip, sidebar and the Stage.
// The Stage owns card chrome and layout; cards own their document logic;
// open/close decisions live in the card manager. Transient messages are
// toasts at the bottom center of the stage — there is no global status bar.
import { t, overrideLocale, onLocaleChange } from './i18n'
import { stats } from './perf/stats'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { markdownCommands } from './modules/markdown/commands'
import { pdfCommands } from './modules/pdf/commands'
import { epubCommands } from './modules/epub/commands'
import { terminalCommands } from './modules/terminal/commands'
import { tasksCommands } from './modules/tasks/commands'
import { drawingCommands, isDrawingExportableCard } from './modules/drawing/commands'
import { tableCommands } from './modules/table/commands'
import { mindmapCommands } from './modules/mindmap/commands'
import { gitCommands } from './modules/git/commands'
import { getGitState, refreshGitStatus } from './shell/gitStore'
import { requestAgentCommitMessage, requestAgentReviewFileDiff } from './shell/gitAgentHandoff'
import { createAntigravitySession } from './shell/antigravityStore'
import { codexCommands } from './shell/codexCommands'
import { agentHandoffCommands } from './shell/agentHandoffCommands'
import { recordLastActiveAgent } from './shell/agentHandoff'
import { EditorContextMenu } from './shell/EditorContextMenu'
import { connectCodex, createCodexThread, disconnectCodex } from './shell/codexStore'
import { startTasksStore } from './modules/tasks/taskStore'
import { platform } from './platform'
import { welcomeDocument } from './i18n/welcome'
import { getStatus, setStatus, subscribeStatus } from './store'
import { nextPaint, logPerf } from './perf'
import {
  initCommandsSync,
  loadUserKeybindings,
  setDebugCommands,
  registerModule,
  runCommand,
  activeScopes,
  subscribeTable,
  cmdLog,
  setFocusedCardScope,
} from './commands'
import { registerKeyInterceptor } from './commands/dispatcher'
import { installPlainInputUndoTracker } from './commands/plainInputUndo'
import { buildMenuSpec, dispatchMenuCommand, syncFocusModeMenuChecked } from './menu'
import { wireSettings } from './settings/wire'
import { subscribeSettings, getSettings, motionScale } from './settings/store'
import { CardManager } from './shell/cardManager'
import { registerModule as registerShellModule } from './shell/modules'
import { markdownModuleDefinition } from './modules/markdown/module'
import { registerShellCommands } from './shell/shellCommands'
import { runTypingBench } from './perf/bench'
import { WorkspaceController } from './shell/workspaceController'
import { UpdaterController } from './shell/updaterController'
import { RightSidebar, Sidebar } from './shell/Sidebar'
import { resolveTerminalCwd } from './shell/terminalCwd'
import { Stage } from './shell/stage/Stage'
import {
  activateAgentPanel,
  activateSidebarPanel,
  getUi,
  notify,
  openSshDialog,
  setUi,
  subscribeUi,
  toggleRightSidebar,
} from './shell/uiStore'
import {
  formatTopbarTooltip,
  resolveTopbarShortcut,
  resolveTopbarWorkspaceTitle,
} from './shell/topBar'
import { Icon, Maximize2, Minimize2, PanelLeft, Search } from './ui/Icon'
import {
  createFocusModeEscapeInterceptor,
  focusModeBannerText,
  toggleFocusMode,
} from './shell/focusMode'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { createConfirmDialogKeyInterceptor } from './ui/confirmDialogKeys'
import { SshConnectDialog } from './shell/SshConnectDialog'
import { createSshDialogKeyInterceptor } from './shell/sshConnectDialogKeys'
import type { SshTargetInput } from './platform/types'
import { listSupportedExtensions } from './shell/modules'
import { Palette } from './shell/palette/Palette'
import { restoreWorkbenchSession } from './shell/session/restore'
import { startSessionSaver } from './shell/session/save'
import { currentTable, formatKey, type Scope } from './commands'
import type { CardInstance } from './shell/types'
import { isMarkdownCard } from './shell/markdownGuard'

// The markdown module is needed at startup — statically registered.
registerShellModule({
  id: 'markdown',
  fileExtensions: ['md', 'markdown'],
  definition: markdownModuleDefinition(),
})

// The PDF reader module is lazily loaded the first time a PDF is opened
// (ADR 0004 §2.1, ADR 0009): startup bundle and time stay unaffected.
registerShellModule({
  id: 'pdf',
  fileExtensions: ['pdf'],
  load: () => import('./modules/pdf/module').then((m) => m.pdfModuleDefinition()),
})

// The EPUB reader module is lazily loaded on first `.epub` open (ADR 0004 §2.1, ADR 0016).
registerShellModule({
  id: 'epub',
  fileExtensions: ['epub'],
  load: () => import('./modules/epub/module').then((m) => m.epubModuleDefinition()),
})

// Markdown module commands/bindings: the toggle reads the focused card at
// invocation time, so registration can happen once at module load.
let managerRef: CardManager | null = null
let saverRef: ReturnType<typeof startSessionSaver> | null = null
function focusedCard(): CardInstance | null {
  return managerRef?.focused ?? null
}

function openNewTerminal(opts?: { mode?: 'split' | 'replace'; cwd?: string }): void {
  const manager = managerRef
  if (!manager) return
  const cwd =
    opts?.cwd ??
    resolveTerminalCwd({
      focusedCardPath: manager.focused?.path(),
      workspaceRoot: getUi().workspaceRoot,
      os: platform.os,
    })
  void manager.openKind('terminal', { cwd }, opts)
}

function openNewSshConnection(target: SshTargetInput, opts?: { mode?: 'split' | 'replace' }): void {
  const manager = managerRef
  if (!manager) return
  void manager.openKind('terminal', { sshTarget: target }, opts)
}

const terminalHooks = {
  openTerminal: () => {
    openNewTerminal()
  },
  openNewSsh: () => {
    openSshDialog({ mode: 'connect' })
  },
}

// The local terminal module is lazily loaded on first terminal open (ADR 0004 §2.1, ADR 0010).
registerShellModule({
  id: 'terminal',
  load: () =>
    import('./modules/terminal/module').then((m) => m.terminalModuleDefinition({}, terminalHooks)),
})

const tasksHooks = {
  openTasks: () => {
    void managerRef?.openKind('tasks')
  },
}

// The singleton Tasks tool card is lazily loaded on first open (ADR 0004 §2.2, ADR 0017 §2.4).
registerShellModule({
  id: 'tasks',
  load: () => import('./modules/tasks/module').then((m) => m.tasksModuleDefinition({}, tasksHooks)),
})

// The singleton Calendar tool card is lazily loaded on first open (ADR 0004 §2.2, ADR 0017 §2.4).
registerShellModule({
  id: 'calendar',
  load: () => import('./modules/calendar/module').then((m) => m.calendarModuleDefinition()),
})

const tableHooks = {
  openNewCsv: (opts?: { mode?: 'split' | 'replace' }) => {
    void managerRef?.openKind('table', { path: null }, opts)
  },
}

// CSV / Excel table card is lazily loaded on first `.csv`/`.tsv`/`.xlsx`/`.xls`/`.ods`
// open or `table.newCsv` so startup bundle size and cold start stay unaffected (ADR 0019).
registerShellModule({
  id: 'table',
  fileExtensions: ['csv', 'tsv', 'xlsx', 'xls', 'ods'],
  load: () => import('./modules/table/module').then((m) => m.tableModuleDefinition()),
})

const drawingHooks = {
  openNewDrawing: (opts?: { mode?: 'split' | 'replace' }) => {
    void managerRef?.openKind('drawing', { path: null }, opts)
  },
  exportSvgToMarkdown: () => {
    const c = focusedCard()
    if (isDrawingExportableCard(c)) void c.exportSvgToMarkdown()
  },
  exportSvg: () => {
    const c = focusedCard()
    if (isDrawingExportableCard(c)) void c.exportSvgToFile()
  },
  exportPng: () => {
    const c = focusedCard()
    if (isDrawingExportableCard(c)) void c.exportPngToFile()
  },
}

// Excalidraw drawing card is lazily loaded on first `.excalidraw` open or
// `drawing.new` so startup bundle size and cold start stay unaffected (ADR 0020).
registerShellModule({
  id: 'drawing',
  fileExtensions: ['excalidraw'],
  load: () =>
    import('./modules/drawing/module').then((m) => m.drawingModuleDefinition({}, drawingHooks)),
})

const mindmapHooks = {
  openNewMindMap: (opts?: { mode?: 'split' | 'replace' }) => {
    void managerRef?.openKind('mindmap', { path: null }, opts)
  },
  fromMarkdown: () => {
    const manager = managerRef
    if (!manager) return
    const focused = manager.focused
    const source =
      focused && isMarkdownCard(focused)
        ? focused
        : manager.lastMarkdownCard && isMarkdownCard(manager.lastMarkdownCard)
          ? manager.lastMarkdownCard
          : null
    if (!source) {
      notify('warning', t('mindmap.fromMarkdownNoDoc'))
      return
    }
    const markdownText = source.view.state.doc.toString()
    const rawTitle = source
      .title()
      .replace(/\.(?:md|markdown)$/i, '')
      .trim()
    const fallbackTitle = rawTitle || t('mindmap.defaultRoot')
    void Promise.all([import('./modules/mindmap/convert'), import('./modules/mindmap/model')])
      .then(async ([{ markdownHeadingsToMindMap }, { serializeMindMapDocument }]) => {
        const { doc, headingCount } = markdownHeadingsToMindMap(markdownText, fallbackTitle)
        const serialized = serializeMindMapDocument(doc, { includeViewport: false })
        await manager.openKind('mindmap', { path: null, text: serialized }, { mode: 'split' })
        if (headingCount === 0) {
          notify('info', t('mindmap.fromMarkdownNoHeadings'))
        } else {
          notify('info', t('mindmap.fromMarkdownCreated', { count: headingCount }))
        }
      })
      .catch((err) => {
        notify(
          'error',
          t('error.export', { error: err instanceof Error ? err.message : String(err) }),
        )
      })
  },
}

// Mind map card is lazily loaded on first `.mindmap` open or `mindmap.new`
// so startup bundle size and cold start stay unaffected (ADR 0021).
registerShellModule({
  id: 'mindmap',
  fileExtensions: ['mindmap'],
  load: () =>
    import('./modules/mindmap/module').then((m) => m.mindmapModuleDefinition({}, mindmapHooks)),
})

const gitHooks = {
  openPanel: () => {
    activateSidebarPanel('git')
    const root = getUi().workspaceRoot
    if (root) void refreshGitStatus(root, platform)
  },
  refresh: async () => {
    const root = getUi().workspaceRoot
    if (root) await refreshGitStatus(root, platform)
  },
  stageAll: async () => {
    const root = getUi().workspaceRoot
    if (!root) return
    try {
      await platform.gitStage(root, [])
      await refreshGitStatus(root, platform)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err))
    }
  },
  unstageAll: async () => {
    const root = getUi().workspaceRoot
    if (!root) return
    try {
      await platform.gitUnstage(root, [])
      await refreshGitStatus(root, platform)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err))
    }
  },
  fetch: async () => {
    const root = getUi().workspaceRoot
    if (!root) return
    try {
      const res = await platform.gitFetch(root)
      await refreshGitStatus(root, platform)
      notify('success', res.summary)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err))
    }
  },
  pull: async () => {
    const root = getUi().workspaceRoot
    if (!root) return
    try {
      const res = await platform.gitPull(root)
      await refreshGitStatus(root, platform)
      notify('success', res.summary)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err))
    }
  },
  push: async () => {
    const root = getUi().workspaceRoot
    if (!root) return
    try {
      const res = await platform.gitPush(root)
      await refreshGitStatus(root, platform)
      notify('success', res.summary)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err))
    }
  },
  generateCommitMessage: async () => {
    const root = getUi().workspaceRoot
    if (!root) {
      notify('info', t('git.agent.noChangesForCommit'))
      return
    }
    const existing = getGitState()
    const status =
      existing.workspaceRoot === root && existing.status
        ? existing.status
        : await refreshGitStatus(root, platform)
    await requestAgentCommitMessage({ workspaceRoot: root, status, plat: platform })
  },
  reviewActiveDiff: async () => {
    const card = focusedCard() as
      | (ReturnType<typeof focusedCard> & {
          diffTarget?: () => { workspaceRoot: string; relPath: string; staged: boolean }
        })
      | null
    if (!card || card.kind !== 'git-diff' || typeof card.diffTarget !== 'function') {
      notify('info', t('git.agent.noActiveDiffCard'))
      return
    }
    const target = card.diffTarget()
    if (!target.workspaceRoot || !target.relPath) {
      notify('info', t('git.agent.noActiveDiffCard'))
      return
    }
    await requestAgentReviewFileDiff({ ...target, plat: platform })
  },
}

// Git Diff card is lazily loaded on first diff open (ADR 0023, Issue #318).
registerShellModule({
  id: 'git-diff',
  load: () => import('./modules/git/module').then((m) => m.gitModuleDefinition(gitHooks)),
})
const md = markdownCommands({
  getMode: () => {
    const c = focusedCard()
    return isMarkdownCard(c) ? c.mode : 'hybrid'
  },
  onToggleMode: () => {
    const c = focusedCard()
    if (isMarkdownCard(c)) c.toggleMode()
  },
  onToggleSplitMode: () => {
    const c = focusedCard()
    if (isMarkdownCard(c)) c.toggleSplitMode()
  },
  onCycleSplitLayout: () => {
    const c = focusedCard()
    if (isMarkdownCard(c)) c.cycleSplitLayout()
  },
})
registerModule(md.commands, md.bindings)
// Register lightweight PDF & EPUB command descriptors at startup so the
// Preferences keybindings editor always lists them without eagerly loading
// pdf.js or the EPUB reader card.
const pdfCmds = pdfCommands()
registerModule(pdfCmds.commands, pdfCmds.bindings)
const epubCmds = epubCommands()
registerModule(epubCmds.commands, epubCmds.bindings)
const terminalCmds = terminalCommands(terminalHooks)
registerModule(terminalCmds.commands, terminalCmds.bindings)
const tasksCmds = tasksCommands(tasksHooks)
registerModule(tasksCmds.commands, tasksCmds.bindings)
const drawingCmds = drawingCommands(drawingHooks)
registerModule(drawingCmds.commands, drawingCmds.bindings)
const tableCmds = tableCommands(tableHooks)
registerModule(tableCmds.commands, tableCmds.bindings)
const mindmapCmds = mindmapCommands(mindmapHooks)
registerModule(mindmapCmds.commands, mindmapCmds.bindings)
const gitCmds = gitCommands(gitHooks)
registerModule(gitCmds.commands, gitCmds.bindings)
const codexCmds = codexCommands({
  togglePanel: () => {
    const cur = getUi()
    if (cur.rightRailOrder.includes('agent')) {
      if (
        cur.rightSidebarOpen &&
        cur.rightSidebarPanel === 'agent' &&
        cur.activeAgentEngine === 'codex'
      ) {
        setUi({ rightSidebarOpen: false })
      } else {
        recordLastActiveAgent('codex')
        activateAgentPanel('codex')
      }
      return
    }
    if (cur.sidebarOpen && cur.sidebarPanel === 'agent' && cur.activeAgentEngine === 'codex') {
      setUi({ sidebarOpen: false })
    } else {
      recordLastActiveAgent('codex')
      activateAgentPanel('codex')
    }
  },
  newThread: async () => {
    recordLastActiveAgent('codex')
    activateAgentPanel('codex')
    const root = getUi().workspaceRoot
    if (!root) return
    await createCodexThread(root, platform)
  },
  connect: async () => {
    recordLastActiveAgent('codex')
    activateAgentPanel('codex')
    const root = getUi().workspaceRoot
    if (!root) return
    await connectCodex(root, platform)
  },
  disconnect: async () => {
    await disconnectCodex(platform)
  },
})
registerModule(codexCmds.commands, codexCmds.bindings)
const agentHandoffCmds = agentHandoffCommands({
  getManager: () => managerRef,
  platform,
})
registerModule(agentHandoffCmds.commands, agentHandoffCmds.bindings)

export default function App() {
  const [shell, setShell] = useState<{
    manager: CardManager
    controller: WorkspaceController
    updater: UpdaterController
  } | null>(null)
  const [debugPerf, setDebugPerf] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [, localeRerender] = useState(0)
  const paletteFocusReturn = useRef<HTMLElement | null>(null)
  const status = useSyncExternalStore(subscribeStatus, getStatus)
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const keyTable = useSyncExternalStore(subscribeTable, currentTable)
  const focusMode = ui.focusMode
  useSyncExternalStore(
    (cb) => shell?.manager.onChange(cb) ?? (() => {}),
    () => shell?.manager.focused ?? null,
  )

  const paletteOpenRef = useRef(false)
  useEffect(() => {
    let destroyed = false
    let uninstallDispatcher: (() => void) | null = null
    let uninstallPlainInputUndo: (() => void) | null = null
    let unregisterDialogKey: (() => void) | null = null
    let unregisterSshDialogKey: (() => void) | null = null
    let unregisterFocusEsc: (() => void) | null = null
    let unsubscribeTable: (() => void) | null = null
    let unsubscribeMenu: (() => void) | null = null
    let unsubscribeClose: (() => void) | null = null
    let unsubscribeBlur: (() => void) | null = null
    let unsubscribeManager: (() => void) | null = null
    let unsubscribeMenuScope: (() => void) | null = null
    let unsubscribeMenuUi: (() => void) | null = null
    let unsubscribeCardEvents: (() => void) | null = null
    let unsubscribeLocale: (() => void) | null = null

    const onWindowError = (e: ErrorEvent) => {
      if (e.error instanceof Error && e.error.stack) {
        notify('error', `uncaught: ${e.message} :: ${e.error.stack.slice(0, 600)}`)
      } else {
        notify('error', `uncaught: ${e.message}`)
      }
    }
    const onUnhandledRejection = (e: PromiseRejectionEvent) =>
      notify(
        'error',
        `rejection: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`,
      )

    const manager = new CardManager({
      platform,
      notify,
      onOpened: (_path, bytes, ms) => {
        logPerf('open', `${bytes}B`, `${ms}ms`)
        setStatus({ openMs: ms, openBytes: bytes })
      },
      beforeFinishLeave: () => saverRef?.flush(),
    })
    managerRef = manager

    const controller = new WorkspaceController({
      platform,
      manager,
      notify,
      fileExtensions: listSupportedExtensions,
    })
    manager.controller = {
      noticeReload: (cardId) => controller.noticeReload(cardId),
      noticeKeepMine: (cardId) => controller.noticeKeepMine(cardId),
    }
    const updater = new UpdaterController({
      platform,
      prepareForRestart: () => manager.prepareForRestart(),
      notify,
      t,
    })
    const stopTasks = startTasksStore(manager, platform, notify)
    // oxlint-disable-next-line -- shell objects exist only inside the mounted effect
    setShell({ manager, controller, updater })

    // Title strip / native edited dot follow the cards' events. The native
    // dot is on when ANY card is dirty.
    let lastNativeTitle: string | null = null
    let lastNativeDirty: boolean | null = null
    const pushCardState = () => {
      if (!manager.stageTree && getUi().focusMode) setUi({ focusMode: false })
      const card = manager.focused
      setFocusedCardScope(card ? (`card:${card.kind}` as Scope) : null)
      const anyDirty = manager.anyDirty()
      if (!card) {
        setStatus({ fileName: null, dirty: false, words: 0 })
        if (lastNativeTitle !== t('card.untitled') || lastNativeDirty !== anyDirty) {
          lastNativeTitle = t('card.untitled')
          lastNativeDirty = anyDirty
          void platform.setDocumentState(t('card.untitled'), anyDirty).catch(() => {})
        }
        return
      }
      setStatus({
        fileName: card.path() ? card.title() : null,
        dirty: card.dirty(),
        words: isMarkdownCard(card) ? card.wordCount : 0,
        mode: isMarkdownCard(card) ? card.mode : 'hybrid',
      })
      if (lastNativeTitle !== card.title() || lastNativeDirty !== anyDirty) {
        lastNativeTitle = card.title()
        lastNativeDirty = anyDirty
        void platform.setDocumentState(card.title(), anyDirty).catch(() => {})
      }
    }
    unsubscribeManager = manager.onChange(pushCardState)
    unsubscribeCardEvents = manager.onCardEvent(pushCardState)

    registerShellCommands({
      manager: () => manager,
      notify,
      runBench: () => {
        if (isMarkdownCard(manager.focused)) {
          stats.reset()
          void runTypingBench(manager.focused)
        }
      },
      openFolder: () => void controller.openFolder(),
      toggleSidebar: () => {
        const ui = getUi()
        if (ui.sidebarRailOrder.length === 0) return
        if (ui.focusMode) setUi({ focusMode: false, sidebarOpen: true })
        else setUi({ sidebarOpen: !ui.sidebarOpen })
      },
      toggleRightSidebar: () => {
        toggleRightSidebar()
      },
      toggleFocusMode: () => {
        toggleFocusMode(manager)
      },
      togglePalette: () => {
        if (!paletteOpenRef.current) {
          paletteFocusReturn.current = document.activeElement as HTMLElement | null
        }
        paletteOpenRef.current = !paletteOpenRef.current
        setPaletteOpen(paletteOpenRef.current)
      },
      focusSearch: () => {
        activateSidebarPanel('search', { focusSearch: true })
      },
      openSessionsPanel: () => {
        activateSidebarPanel('sessions')
      },
      toggleAgentPanel: () => {
        const cur = getUi()
        if (cur.rightRailOrder.includes('agent')) {
          if (cur.rightSidebarOpen && cur.rightSidebarPanel === 'agent') {
            setUi({ rightSidebarOpen: false })
          } else {
            activateAgentPanel()
          }
          return
        }
        if (cur.sidebarOpen && cur.sidebarPanel === 'agent') {
          setUi({ sidebarOpen: false })
        } else {
          activateAgentPanel()
        }
      },
      switchAgentEngine: () => {
        const next = getUi().activeAgentEngine === 'antigravity' ? 'codex' : 'antigravity'
        recordLastActiveAgent(next)
        activateAgentPanel(next)
      },
      openAntigravityPanel: () => {
        recordLastActiveAgent('antigravity')
        activateAgentPanel('antigravity')
      },
      newAntigravitySession: () => {
        recordLastActiveAgent('antigravity')
        activateAgentPanel('antigravity')
        const root = getUi().workspaceRoot
        if (root) void createAntigravitySession(root, platform)
      },
      checkForUpdates: () => {
        void updater.checkForUpdates({ manual: true })
      },
    })

    uninstallDispatcher = initCommandsSync(() => ({
      editor: isMarkdownCard(manager.focused) ? manager.focused.activeEditor() : null,
      card: manager.focused,
    }))
    unregisterDialogKey = registerKeyInterceptor(createConfirmDialogKeyInterceptor())
    unregisterSshDialogKey = registerKeyInterceptor(createSshDialogKeyInterceptor())
    unregisterFocusEsc = registerKeyInterceptor(
      createFocusModeEscapeInterceptor({ isPaletteOpen: () => paletteOpenRef.current }),
    )

    void (async () => {
      await wireSettings()
      // slow motion ×3 applies to CSS-driven transitions through a var
      const applyMotionVar = () => {
        document.documentElement.style.setProperty(
          '--wb-motion-scale',
          String(motionScale(getSettings()['motion.slow'])),
        )
      }
      applyMotionVar()
      const unsubSettings = subscribeSettings(applyMotionVar)
      void unsubSettings // lives for the app's lifetime
      const unbindWritten = platform.onAppEvent('keybindings-written', () => {
        void import('./commands').then((m) => m.reloadKeybindings())
      })
      void unbindWritten
      const dev = await platform.devConfig()
      if (destroyed) return
      if (dev.lang) overrideLocale(dev.lang)
      setDebugCommands(dev.debugCommands)
      setDebugPerf(dev.debugCommands || dev.bench)
      if (dev.mode) manager.initialMode = dev.mode

      // Session restore (ADR 0004 §2.8): skipped entirely when dev
      // overrides are set. The focused card loads before first paint; the
      // rest stream in behind it.
      let restored = false
      const devOverride = Boolean(dev.openPath || dev.workspace)
      if (!devOverride) {
        try {
          restored = await restoreWorkbenchSession(platform, controller, manager)
        } catch (e) {
          console.warn('[session] restore', e)
        }
      }
      if (dev.debugCommands && dev.openPath?.toLowerCase().endsWith('.pty-smoke')) {
        void import('./platform/terminalSmoke').then((m) => m.runTerminalPtySmoke(dev.openPath!))
        return
      }
      if (!restored) {
        const card = dev.openPath
          ? await manager.open(dev.openPath, { mode: 'split' })
          : await manager.openUntitled(welcomeDocument())
        if (!card) return
      }
      if (dev.workspace) void controller.setRoot(dev.workspace)

      // Start the debounced session saver only after restore — saving
      // during restore would write a half-populated layout.
      saverRef = startSessionSaver(manager, platform)

      pushCardState()

      let menuReady = false
      let lastMenuCardKind: string | null = manager.focused?.kind ?? null
      const installMenu = () => {
        lastMenuCardKind = manager.focused?.kind ?? null
        void platform.setMenu(buildMenuSpec()).catch((e) => console.warn('[menu]', e))
      }
      unsubscribeTable = subscribeTable(() => {
        if (menuReady) installMenu()
      })
      unsubscribeLocale = onLocaleChange(() => {
        if (menuReady) installMenu()
        localeRerender((n) => n + 1)
      })
      // Registered after `pushCardState` so `activeScopes()` already reflects
      // the newly focused card kind before rebuilding menu accelerators.
      unsubscribeMenuScope = manager.onChange(() => {
        if (!menuReady) return
        const nextKind = manager.focused?.kind ?? null
        if (nextKind !== lastMenuCardKind) installMenu()
      })
      unsubscribeMenuUi = syncFocusModeMenuChecked()
      installMenu()
      menuReady = true

      window.addEventListener('error', onWindowError)
      window.addEventListener('unhandledrejection', onUnhandledRejection)

      uninstallPlainInputUndo = installPlainInputUndoTracker()
      unsubscribeMenu = platform.onMenuCommand((id) => {
        const view = isMarkdownCard(manager.focused) ? manager.focused.activeEditor() : null
        if (dispatchMenuCommand(id, { editor: view, card: manager.focused })) cmdLog(id, 'menu')
      })

      unsubscribeClose = platform.onCloseRequested((kind) => {
        void manager.confirmLeave(kind)
      })

      unsubscribeBlur = platform.onWindowBlur(() => {
        for (const c of manager.cards) {
          if (isMarkdownCard(c)) c.flushRecoveryNow()
          else void c.flush?.()
        }
      })

      void loadUserKeybindings()

      await nextPaint()
      if (!destroyed) {
        manager.focused?.focus()
        const ms = Math.round(await platform.startupElapsedMs())
        logPerf('startup-to-editable', `${ms}ms`)
        setStatus({ startupMs: ms })
      }

      await manager.recoverOrphans(() => destroyed)

      if (!destroyed && !dev.bench) {
        updater.scheduleStartupCheck()
      }

      if (dev.bench && isMarkdownCard(manager.focused)) {
        stats.reset()
        const statsTimer = setInterval(() => {
          setStatus({ bench: stats.line() })
        }, 700)
        try {
          await runTypingBench(manager.focused)
        } finally {
          clearInterval(statsTimer)
        }
      }
    })()

    return () => {
      destroyed = true
      unsubscribeMenu?.()
      uninstallPlainInputUndo?.()
      unsubscribeClose?.()
      unsubscribeBlur?.()
      window.removeEventListener('error', onWindowError)
      window.removeEventListener('unhandledrejection', onUnhandledRejection)
      unsubscribeTable?.()
      unregisterDialogKey?.()
      unregisterSshDialogKey?.()
      unregisterFocusEsc?.()
      uninstallDispatcher?.()
      unsubscribeManager?.()
      unsubscribeMenuScope?.()
      unsubscribeMenuUi?.()
      unsubscribeCardEvents?.()
      unsubscribeLocale?.()
      saverRef?.dispose()
      saverRef = null
      stopTasks()
      updater.dispose()
      controller.dispose()
      for (const c of manager.cards) c.dispose()
      managerRef = null
    }
  }, [])

  const focused = shell?.manager.focused ?? null
  const focusBanner = focusMode ? focusModeBannerText(keyTable, platform.os) : null
  const workspaceTitle = resolveTopbarWorkspaceTitle({
    workspaceRoot: ui.workspaceRoot,
    focusedTitle: focused?.title() ?? null,
    appName: t('menu.app'),
  })
  const sidebarShortcut = resolveTopbarShortcut(keyTable, 'view.toggleSidebar', platform.os)
  const paletteShortcut = resolveTopbarShortcut(keyTable, 'palette.toggle', platform.os)
  const focusShortcut = resolveTopbarShortcut(keyTable, 'view.focusMode', platform.os)
  const runTopbarCommand = (commandId: string) => {
    const focusedNow = shell?.manager.focused ?? null
    void runCommand(
      commandId,
      {
        editor: isMarkdownCard(focusedNow) ? focusedNow.activeEditor() : null,
        card: focusedNow,
      },
      activeScopes(),
    )
  }
  return (
    <div className={focusMode ? 'wb-app wb-focus-mode' : 'wb-app'}>
      <div className="wb-titlestrip" data-tauri-drag-region data-os={platform.os}>
        <span className="wb-titlestrip-left">
          <button
            type="button"
            className="wb-topbar-btn"
            data-topbar-action="toggle-sidebar"
            aria-label={t('cmd.view.toggleSidebar')}
            aria-pressed={ui.sidebarOpen && !focusMode}
            title={formatTopbarTooltip(t('cmd.view.toggleSidebar'), sidebarShortcut)}
            onClick={() => runTopbarCommand('view.toggleSidebar')}
          >
            <Icon icon={PanelLeft} size={15} />
          </button>
          {!focusBanner && <span className="wb-titlestrip-name">{workspaceTitle}</span>}
        </span>
        {focusBanner && (
          <span className="wb-titlestrip-name wb-titlestrip-focus">{focusBanner}</span>
        )}
        <span className="wb-titlestrip-right">
          <button
            type="button"
            className="wb-topbar-cmdpill"
            data-topbar-action="command-palette"
            aria-label={t('cmd.palette.toggle')}
            title={formatTopbarTooltip(t('cmd.palette.toggle'), paletteShortcut)}
            onClick={() => runTopbarCommand('palette.toggle')}
          >
            <Icon icon={Search} size={12} />
            {paletteShortcut && <kbd className="wb-topbar-kbd">{paletteShortcut}</kbd>}
          </button>
          <button
            type="button"
            className={focusMode ? 'wb-topbar-btn active' : 'wb-topbar-btn'}
            data-topbar-action="focus-mode"
            aria-label={t('cmd.view.focusMode')}
            aria-pressed={focusMode}
            title={formatTopbarTooltip(t('cmd.view.focusMode'), focusShortcut)}
            onClick={() => runTopbarCommand('view.focusMode')}
          >
            <Icon icon={focusMode ? Minimize2 : Maximize2} size={14} />
          </button>
        </span>
      </div>
      <div className="wb-body">
        {shell && (
          <Sidebar
            controller={shell.controller}
            manager={shell.manager}
            onNewTerminal={() => openNewTerminal()}
            onOpenTerminalInDir={(dir) => openNewTerminal({ cwd: dir })}
            onConnectSsh={(target) => openNewSshConnection(target)}
            onNewSsh={() => openSshDialog({ mode: 'connect' })}
            onUpdateAction={() => void shell.updater.triggerButtonAction()}
          />
        )}
        <div className="wb-stage">
          {shell && <Stage manager={shell.manager} />}
          {debugPerf && (
            <div className="wb-perfline">
              {status.cmdLog && <span>{status.cmdLog} </span>}
              {status.bench && <span>{status.bench} </span>}
              {status.openMs !== null && (
                <span>
                  open {status.openBytes}B {status.openMs}ms{' '}
                </span>
              )}
              {status.startupMs !== null && <span>startup {status.startupMs}ms</span>}
            </div>
          )}
        </div>
        {shell && (
          <RightSidebar
            controller={shell.controller}
            manager={shell.manager}
            onNewTerminal={() => openNewTerminal()}
            onOpenTerminalInDir={(dir) => openNewTerminal({ cwd: dir })}
            onConnectSsh={(target) => openNewSshConnection(target)}
            onNewSsh={() => openSshDialog({ mode: 'connect' })}
          />
        )}
      </div>
      {shell && paletteOpen && (
        <Palette
          manager={shell.manager}
          onClose={() => {
            paletteOpenRef.current = false
            setPaletteOpen(false)
            paletteFocusReturn.current?.focus?.()
          }}
          runCommand={(id) => {
            const focusedNow = shell.manager.focused
            void runCommand(
              id,
              {
                editor: isMarkdownCard(focusedNow) ? focusedNow.activeEditor() : null,
                card: focusedNow,
              },
              activeScopes(),
            )
          }}
          shortcutFor={(commandId) => {
            const entry = currentTable().find((e) => e.command === commandId)
            return entry ? formatKey(entry.key, platform.os) : null
          }}
          actions={{
            newCsv: (opts) => tableHooks.openNewCsv(opts),
            newDrawing: (opts) => drawingHooks.openNewDrawing(opts),
            newTerminal: (opts) => openNewTerminal(opts),
            connectSsh: (target, opts) => openNewSshConnection(target, opts),
            newSsh: () => openSshDialog({ mode: 'connect' }),
            openPanel: (panel) => activateSidebarPanel(panel),
          }}
        />
      )}
      <SshConnectDialog
        platform={platform}
        onConnect={(target) => openNewSshConnection(target)}
        onSaved={(name) => notify('success', t('ssh.bookmarkSaved', { name }))}
      />
      {shell && <EditorContextMenu manager={shell.manager} platform={platform} />}
      <ConfirmDialog />
    </div>
  )
}
