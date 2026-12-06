// Shell-level command registrations (global scope): file open/save/export,
// keybindings file, window close, app quit. Registered once at startup;
// they operate on the focused card through the card manager.
import { registerCommand } from '../commands/registry'
import { platform } from '../platform'
import type { CardManager } from './cardManager'
import { shelfSwitcherApi } from './shelf/switcherApi'
import type { MarkdownCard } from '../modules/markdown/card'

export interface ShellCommandHooks {
  manager: () => CardManager
  showError: (msg: string) => void
  openFolder?: () => void
  runBench?: () => void
  toggleSidebar?: () => void
  togglePalette?: () => void
  focusSearch?: () => void
}

export function registerShellCommands(hooks: ShellCommandHooks): void {
  const focused = (): MarkdownCard | null => hooks.manager().focused

  registerCommand({
    id: 'file.open',
    title: 'Open',
    palette: true,
    keywords: ['dakai', 'open'],
    scope: 'global',
    run: () => {
      void (async () => {
        try {
          const path = await platform.openMarkdownDialog()
          if (path) await hooks.manager().open(path)
        } catch (e) {
          hooks.showError(`Open failed: ${e instanceof Error ? e.message : String(e)}`)
        }
      })()
      return true
    },
  })
  registerCommand({
    id: 'file.save',
    title: 'Save',
    palette: true,
    keywords: ['baocun', 'save'],
    scope: 'global',
    run: () => {
      void focused()?.save()
      return true
    },
  })
  registerCommand({
    id: 'file.saveAs',
    title: 'Save As',
    palette: true,
    keywords: ['lingcun', 'saveas'],
    scope: 'global',
    run: () => {
      void focused()?.saveAs()
      return true
    },
  })

  // Export commands lazy-import the whole export pipeline (katex, language
  // packs, mermaid) on first use so startup cost is unaffected.
  const registerExport = (id: string, title: string, mode: 'html' | 'embedded' | 'pdf'): void => {
    registerCommand({
      id,
      title,
      scope: 'global',
      run: () => {
        void (async () => {
          const card = focused()
          if (!card) return
          try {
            if (mode === 'pdf') {
              const { printPdf } = await import('../modules/export/exportPrint')
              await printPdf(card.view, card.filePath)
            } else {
              const { exportToHtml } = await import('../modules/export/exportRun')
              const outcome = await exportToHtml(card.view, card.filePath, mode)
              if (outcome.ok && outcome.message) hooks.showError(outcome.message)
            }
          } catch (e) {
            hooks.showError(`Export: ${e instanceof Error ? e.message : String(e)}`)
          }
        })()
        return true
      },
    })
  }
  registerExport('file.exportHtml', 'Export as HTML…', 'html')
  registerExport('file.exportHtmlEmbedded', 'Export as HTML with Embedded Images…', 'embedded')
  registerExport('file.exportPdf', 'Export as PDF…', 'pdf')

  registerCommand({
    id: 'keybindings.openFile',
    title: 'Open Keybindings File',
    scope: 'global',
    run: () => {
      void (async () => {
        try {
          const path = await platform.openKeybindingsFile()
          await hooks.manager().open(path)
        } catch (e) {
          hooks.showError(`Keybindings: ${e instanceof Error ? e.message : String(e)}`)
        }
      })()
      return true
    },
  })
  registerCommand({
    id: 'keybindings.reload',
    title: 'Reload Keybindings',
    scope: 'global',
    run: () => {
      void import('../commands').then((m) => m.reloadKeybindings())
      return true
    },
  })

  registerCommand({
    id: 'workspace.openFolder',
    title: 'Open Folder…',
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
    palette: true,
    keywords: ['cebianlan', 'sidebar'],
    scope: 'global',
    run: () => {
      hooks.toggleSidebar?.()
      return true
    },
  })

  registerCommand({
    id: 'card.collapse',
    title: 'Collapse Card',
    palette: true,
    keywords: ['zhedie', 'collapse', 'shouqi'],
    scope: 'global',
    run: () => {
      const m = hooks.manager()
      if (m.focused) void m.collapse(m.focused)
      return true
    },
  })

  registerCommand({
    id: 'dev.bench',
    title: 'Dev: Run Typing Bench',
    scope: 'global',
    run: () => {
      hooks.runBench?.()
      return true
    },
  })

  registerCommand({
    id: 'shelf.next',
    title: 'Shelf: Next Card',
    scope: 'global',
    run: () => {
      shelfSwitcherApi.next(false)
      return true
    },
  })

  registerCommand({
    id: 'shelf.previous',
    title: 'Shelf: Previous Card',
    scope: 'global',
    run: () => {
      shelfSwitcherApi.next(true)
      return true
    },
  })

  registerCommand({
    id: 'palette.toggle',
    title: 'Command Palette',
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
    palette: true,
    keywords: ['sousuo', 'search', 'find', 'chazhao'],
    scope: 'global',
    run: () => {
      hooks.focusSearch?.()
      return true
    },
  })

  registerCommand({
    id: 'card.close',
    title: 'Close Card',
    palette: true,
    keywords: ['guanbi', 'close'],
    scope: 'global',
    run: () => {
      void hooks.manager().closeFocusedOrWindow()
      return true
    },
  })
  registerCommand({
    id: 'app.quit',
    title: 'Quit Workbench',
    scope: 'global',
    run: () => {
      void hooks.manager().confirmLeave('quit')
      return true
    },
  })
}
