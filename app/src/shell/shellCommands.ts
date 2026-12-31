// Shell-level command registrations (global scope): file open/save/export,
// keybindings file, window close, app quit. Registered once at startup;
// they operate on the focused card through the card manager.
import { registerCommand } from '../commands/registry'
import { t } from '../i18n'
import { platform } from '../platform'
import type { CardManager } from './cardManager'
import { shelfSwitcherApi } from './shelf/switcherApi'
import type { CardInstance } from './types'
import { isMarkdownCard } from './markdownGuard'
import { getUi, notify, setUi, toggleRightSidebar, type NotifyFn } from './uiStore'

function registerSharedFindCommands(): void {
  registerCommand({
    id: 'find.open',
    title: 'Find…',
    titleKey: 'cmd.find.open',
    scope: 'global',
    widgetSafe: true,
    run: (ctx) => ctx.card?.find?.open() ?? false,
  })
  registerCommand({
    id: 'find.next',
    title: 'Find Next',
    titleKey: 'cmd.find.next',
    scope: 'global',
    widgetSafe: true,
    run: (ctx) => ctx.card?.find?.next() ?? false,
  })
  registerCommand({
    id: 'find.previous',
    title: 'Find Previous',
    titleKey: 'cmd.find.previous',
    scope: 'global',
    widgetSafe: true,
    run: (ctx) => ctx.card?.find?.previous() ?? false,
  })
}

// These descriptors have no window dependencies, so register them when this
// module loads. The Preferences window shares the bundle and must list them
// in the keybindings editor even though it never mounts the workbench shell.
registerSharedFindCommands()

// Preferences enumerates commands without mounting the workbench window.
let newDocumentManager: ShellCommandHooks['manager'] | undefined
registerCommand({
  id: 'file.new',
  title: 'New Markdown Document',
  titleKey: 'sidebar.newDocument',
  palette: true,
  keywords: ['xinjian', 'new', 'wendang', 'markdown'],
  scope: 'global',
  run: async () => Boolean(await newDocumentManager?.().openUntitled()),
})

export interface ShellCommandHooks {
  manager: () => CardManager
  notify: NotifyFn
  openFolder?: () => void
  runBench?: () => void
  toggleSidebar?: () => void
  toggleRightSidebar?: () => void
  toggleFocusMode?: () => void
  togglePalette?: () => void
  focusSearch?: () => void
  openSessionsPanel?: () => void
  toggleAgentPanel?: () => void
  switchAgentEngine?: () => void
  openAntigravityPanel?: () => void
  newAntigravitySession?: () => void
  checkForUpdates?: () => void
}

export function registerShellCommands(hooks: ShellCommandHooks): void {
  newDocumentManager = hooks.manager
  const focused = (): CardInstance | null => hooks.manager().focused

  registerCommand({
    id: 'file.open',
    title: 'Open',
    titleKey: 'cmd.file.open',
    palette: true,
    keywords: ['dakai', 'open'],
    scope: 'global',
    run: () => {
      void (async () => {
        try {
          const path = await platform.openMarkdownDialog(t('dialog.openFile'))
          if (path) await hooks.manager().open(path)
        } catch (e) {
          hooks.notify(
            'error',
            t('error.open', { error: e instanceof Error ? e.message : String(e) }),
          )
        }
      })()
      return true
    },
  })
  registerCommand({
    id: 'file.save',
    title: 'Save',
    titleKey: 'cmd.file.save',
    palette: true,
    keywords: ['baocun', 'save'],
    scope: 'global',
    run: () => {
      void focused()?.save?.()
      return true
    },
  })
  registerCommand({
    id: 'file.saveAs',
    title: 'Save As',
    titleKey: 'cmd.file.saveAs',
    palette: true,
    keywords: ['lingcun', 'saveas'],
    scope: 'global',
    run: () => {
      const card = focused()
      if (isMarkdownCard(card)) void card.saveAs()
      else void card?.saveAs?.()
      return true
    },
  })

  // Export commands lazy-import the whole export pipeline (katex, language
  // packs, mermaid) on first use so startup cost is unaffected.
  const registerExport = (
    id: string,
    title: string,
    mode: 'html' | 'embedded' | 'pdf',
    titleKey: import('../i18n').Key,
  ): void => {
    registerCommand({
      id,
      title,
      titleKey,
      scope: 'global',
      run: () => {
        void (async () => {
          const card = focused()
          if (!isMarkdownCard(card)) return
          try {
            if (mode === 'pdf') {
              const { printPdf } = await import('../modules/export/exportPrint')
              await printPdf(card.view, card.path())
            } else {
              const { exportToHtml } = await import('../modules/export/exportRun')
              const outcome = await exportToHtml(card.view, card.path(), mode)
              if (outcome.ok && outcome.message) hooks.notify('success', outcome.message)
            }
          } catch (e) {
            hooks.notify(
              'error',
              t('error.export', { error: e instanceof Error ? e.message : String(e) }),
            )
          }
        })()
        return true
      },
    })
  }
  registerExport('file.exportHtml', 'Export as HTML…', 'html', 'cmd.file.exportHtml')
  registerExport(
    'file.exportHtmlEmbedded',
    'Export as HTML with Embedded Images…',
    'embedded',
    'cmd.file.exportHtmlEmbedded',
  )
  registerExport('file.exportPdf', 'Export as PDF…', 'pdf', 'cmd.file.exportPdf')

  registerCommand({
    id: 'metadata.exportAllAnnotations',
    title: 'Export All PDF Annotations…',
    titleKey: 'cmd.metadata.exportAllAnnotations',
    scope: 'global',
    palette: true,
    keywords: ['pdf', 'annotation', 'export', 'pizhu', 'daochu'],
    run: () => {
      void (async () => {
        try {
          const payload = await platform.metadataExportAnnotations(null)
          const target = await platform.saveExportDialog(
            'workbench-annotations.json',
            'json',
            null,
            t('dialog.exportAnnotations'),
          )
          if (!target) return
          await platform.writeTextFile(target, `${JSON.stringify(payload, null, 2)}\n`)
          hooks.notify('success', t('export.done', { file: target, warnings: '' }))
        } catch (e) {
          hooks.notify(
            'error',
            t('error.annotations', { error: e instanceof Error ? e.message : String(e) }),
          )
        }
      })()
      return true
    },
  })

  registerCommand({
    id: 'metadata.importAnnotations',
    title: 'Import PDF Annotations…',
    titleKey: 'cmd.metadata.importAnnotations',
    scope: 'global',
    palette: true,
    keywords: ['pdf', 'annotation', 'import', 'pizhu', 'daoru'],
    run: () => {
      void (async () => {
        try {
          const path = await platform.openJsonDialog(t('dialog.importAnnotations'))
          if (!path) return
          const json = await platform.readTextFile(path)
          const result = await platform.metadataImportAnnotations(json)
          await platform.emitAppEvent('metadata-annotations-imported', result)
          hooks.notify(
            'success',
            t('annotations.importResult', {
              imported: result.imported,
              pending: result.pending,
            }),
          )
        } catch (e) {
          hooks.notify(
            'error',
            t('error.annotations', { error: e instanceof Error ? e.message : String(e) }),
          )
        }
      })()
      return true
    },
  })

  registerCommand({
    id: 'keybindings.openFile',
    title: 'Open Keybindings File',
    titleKey: 'cmd.keybindings.openFile',
    scope: 'global',
    run: () => {
      void (async () => {
        try {
          const path = await platform.openKeybindingsFile()
          await hooks.manager().open(path)
        } catch (e) {
          hooks.notify(
            'error',
            t('error.keybindings', { error: e instanceof Error ? e.message : String(e) }),
          )
        }
      })()
      return true
    },
  })
  registerCommand({
    id: 'keybindings.reload',
    title: 'Reload Keybindings',
    titleKey: 'cmd.keybindings.reload',
    scope: 'global',
    run: () => {
      void import('../commands').then((m) => m.reloadKeybindings())
      return true
    },
  })

  registerCommand({
    id: 'workspace.openFolder',
    title: 'Open Folder…',
    titleKey: 'cmd.workspace.openFolder',
    palette: true,
    keywords: ['dakai', 'folder', 'wenjianjia'],
    scope: 'global',
    run: () => {
      hooks.openFolder?.()
      return true
    },
  })
  registerCommand({
    id: 'view.toggleSidebar',
    title: 'Toggle Sidebar',
    titleKey: 'cmd.view.toggleSidebar',
    palette: true,
    keywords: ['cebianlan', 'sidebar'],
    scope: 'global',
    run: () => {
      hooks.toggleSidebar?.()
      return true
    },
  })
  registerCommand({
    id: 'view.toggleRightSidebar',
    title: 'Toggle Right Sidebar',
    titleKey: 'cmd.view.toggleRightSidebar',
    palette: true,
    keywords: ['youce', 'cebianlan', 'right', 'sidebar', 'dock'],
    scope: 'global',
    run: () => {
      if (hooks.toggleRightSidebar) hooks.toggleRightSidebar()
      else toggleRightSidebar()
      return true
    },
  })
  registerCommand({
    id: 'view.focusMode',
    title: 'Focus Mode',
    titleKey: 'cmd.view.focusMode',
    palette: true,
    keywords: ['focus', 'zhuanzhu', 'zhuanzhumoshi', 'zen'],
    scope: 'global',
    run: () => {
      hooks.toggleFocusMode?.()
      return true
    },
  })

  registerCommand({
    id: 'card.collapse',
    title: 'Collapse Card',
    titleKey: 'cmd.card.collapse',
    palette: true,
    keywords: ['zhedie', 'collapse', 'shouqi'],
    scope: 'global',
    run: () => {
      const m = hooks.manager()
      if (m.focused) {
        if (getUi().focusMode) setUi({ focusMode: false })
        void m.collapse(m.focused)
      }
      return true
    },
  })

  registerCommand({
    id: 'dev.bench',
    title: 'Dev: Run Typing Bench',
    titleKey: 'cmd.dev.bench',
    scope: 'global',
    run: () => {
      hooks.runBench?.()
      return true
    },
  })

  registerCommand({
    id: 'shelf.next',
    title: 'Shelf: Next Card',
    titleKey: 'cmd.shelf.next',
    scope: 'global',
    run: () => {
      if (getUi().focusMode) {
        notify('info', t('focus.shelfDisabled'))
        return true
      }
      shelfSwitcherApi.next(false)
      return true
    },
  })

  registerCommand({
    id: 'shelf.previous',
    title: 'Shelf: Previous Card',
    titleKey: 'cmd.shelf.previous',
    scope: 'global',
    run: () => {
      if (getUi().focusMode) {
        notify('info', t('focus.shelfDisabled'))
        return true
      }
      shelfSwitcherApi.next(true)
      return true
    },
  })

  registerCommand({
    id: 'palette.toggle',
    title: 'Command Palette',
    titleKey: 'cmd.palette.toggle',
    palette: true,
    keywords: ['mingling', 'palette', 'minglingmianban'],
    scope: 'global',
    run: () => {
      hooks.togglePalette?.()
      return true
    },
  })

  registerCommand({
    id: 'search.focus',
    title: 'Search in Workspace',
    titleKey: 'cmd.search.focus',
    palette: true,
    keywords: ['sousuo', 'search', 'find', 'chazhao'],
    scope: 'global',
    run: () => {
      hooks.focusSearch?.()
      return true
    },
  })

  registerCommand({
    id: 'search.returnToCard',
    title: 'Return to Document from Search',
    titleKey: 'cmd.search.returnToCard',
    scope: 'module:search',
    run: () => {
      const card = focused()
      if (!card || !document.activeElement?.matches('.wb-searchinput')) return false
      card.focus()
      return true
    },
  })

  registerCommand({
    id: 'sidebar.sessions',
    title: 'Open Sessions Panel',
    titleKey: 'cmd.sidebar.sessions',
    palette: true,
    keywords: ['sessions', 'huihua', 'terminal', 'zhongduan', 'sidebar'],
    scope: 'global',
    run: () => {
      hooks.openSessionsPanel?.()
      return true
    },
  })

  registerCommand({
    id: 'agent.togglePanel',
    title: 'Toggle Agent Panel',
    titleKey: 'cmd.agent.togglePanel',
    palette: true,
    keywords: ['agent', 'ai', 'antigravity', 'codex', 'zhushou', 'sidebar'],
    scope: 'global',
    run: () => {
      hooks.toggleAgentPanel?.()
      return true
    },
  })

  registerCommand({
    id: 'agent.switchEngine',
    title: 'Agent: Switch Engine',
    titleKey: 'cmd.agent.switchEngine',
    palette: true,
    keywords: ['agent', 'switch', 'engine', 'antigravity', 'codex', 'qiehuan', 'yinqing'],
    scope: 'global',
    run: () => {
      hooks.switchAgentEngine?.()
      return true
    },
  })

  registerCommand({
    id: 'antigravity.openPanel',
    title: 'Open Antigravity CLI Panel',
    titleKey: 'cmd.antigravity.openPanel',
    palette: true,
    keywords: ['antigravity', 'agy', 'acp', 'ai', 'agent', 'sidebar'],
    scope: 'global',
    run: () => {
      hooks.openAntigravityPanel?.()
      return true
    },
  })

  registerCommand({
    id: 'antigravity.newSession',
    title: 'Antigravity: New Session',
    titleKey: 'cmd.antigravity.newSession',
    palette: true,
    keywords: ['antigravity', 'agy', 'acp', 'session', 'new', 'xinjian'],
    scope: 'global',
    run: () => {
      hooks.newAntigravitySession?.()
      return true
    },
  })

  registerCommand({
    id: 'dailyNotes.openToday',
    title: "Open Today's Note",
    titleKey: 'cmd.dailyNotes.openToday',
    palette: true,
    keywords: ['daily', 'today', 'riji', 'jinri', 'note'],
    scope: 'global',
    run: () => {
      void hooks.manager().openDailyNote()
      return true
    },
  })
  registerCommand({
    id: 'calendar.open',
    title: 'Open Calendar',
    titleKey: 'cmd.calendar.open',
    palette: true,
    keywords: ['calendar', 'rili', 'date', 'month'],
    scope: 'global',
    run: () => {
      void hooks.manager().openCalendar()
      return true
    },
  })
  registerCommand({
    id: 'card.close',
    title: 'Close Card',
    titleKey: 'cmd.card.close',
    palette: true,
    keywords: ['guanbi', 'close'],
    scope: 'global',
    run: () => {
      void hooks.manager().closeFocusedOrWindow()
      return true
    },
  })
  registerCommand({
    id: 'app.preferences',
    title: 'Preferences…',
    titleKey: 'cmd.app.preferences',
    scope: 'global',
    palette: true,
    keywords: ['preferences', 'settings', 'pianshe', 'shezhi', 'xuanxiang'],
    run: () => {
      void platform.openPreferences(t('prefs.title'))
      return true
    },
  })
  registerCommand({
    id: 'app.checkForUpdates',
    title: 'Check for Updates…',
    titleKey: 'cmd.app.checkForUpdates',
    scope: 'global',
    palette: true,
    keywords: ['update', 'updates', 'upgrade', 'gengxin', 'jiancha', 'shengji'],
    run: () => {
      hooks.checkForUpdates?.()
      return true
    },
  })
  registerCommand({
    id: 'app.quit',
    title: 'Quit Pica',
    titleKey: 'cmd.app.quit',
    scope: 'global',
    run: () => {
      void hooks.manager().confirmLeave('quit')
      return true
    },
  })
}
