// Builds the native menu spec from the command registry + binding table, and
// tracks which CM keys are owned by menu accelerators (the webview layers
// skip those so menu accelerators are the sole key path — exactly-once).
import { getCommand, currentTable, toAccelerator, setMenuOwnedKeys } from './commands'
import { platform } from './platform'
import type { MenuItemSpec, MenuSpec } from './platform/types'

function commandItem(owned: Set<string>, commandId: string, titleOverride?: string): MenuItemSpec {
  const cmd = getCommand(commandId)
  const title = titleOverride ?? cmd?.title ?? commandId
  let accelerator: string | null = null
  const entry = currentTable().find((e) => e.command === commandId)
  if (entry) {
    accelerator = toAccelerator(entry.key)
    if (accelerator) owned.add(entry.key)
  }
  return { kind: 'command', id: commandId, title, accelerator }
}

export function buildMenuSpec(): MenuSpec {
  // Keys are only menu-owned when a native menu actually exists — in the
  // browser fallback the menu is a no-op and the webview must handle everything.
  const owned = new Set<string>()
  const item = (id: string, title?: string) => commandItem(owned, id, title)
  const spec: MenuSpec = {
    submenus: [
      {
        title: 'Workbench',
        items: [
          { kind: 'predefined', name: 'about' },
          { kind: 'separator' },
          { kind: 'predefined', name: 'hide' },
          { kind: 'predefined', name: 'hide_others' },
          { kind: 'predefined', name: 'show_all' },
          { kind: 'separator' },
          item('app.quit', 'Quit Workbench'),
        ],
      },
      {
        title: 'File',
        items: [
          item('file.open', 'Open…'),
          item('workspace.openFolder', 'Open Folder…'),
          item('file.save', 'Save'),
          item('file.saveAs', 'Save As…'),
          { kind: 'separator' },
          item('file.exportHtml', 'Export as HTML…'),
          item('file.exportHtmlEmbedded', 'Export as HTML with Embedded Images…'),
          item('file.exportPdf', 'Export as PDF…'),
        ],
      },
      {
        title: 'Edit',
        items: [
          item('editor.undo'),
          item('editor.redo'),
          { kind: 'separator' },
          { kind: 'predefined', name: 'cut' },
          { kind: 'predefined', name: 'copy' },
          { kind: 'predefined', name: 'paste' },
          { kind: 'predefined', name: 'select_all' },
          { kind: 'separator' },
          item('find.open', 'Find…'),
          item('find.replace', 'Find and Replace…'),
          item('find.next', 'Find Next'),
          item('find.previous', 'Find Previous'),
        ],
      },
      {
        title: 'Table',
        items: [
          item('table.insert', 'Insert Table'),
          { kind: 'separator' },
          item('table.insertRowAbove', 'Insert Row Above'),
          item('table.insertRowBelow', 'Insert Row Below'),
          item('table.deleteRow', 'Delete Row'),
          { kind: 'separator' },
          item('table.insertColumnLeft', 'Insert Column Left'),
          item('table.insertColumnRight', 'Insert Column Right'),
          item('table.deleteColumn', 'Delete Column'),
          { kind: 'separator' },
          item('table.moveRowUp', 'Move Row Up'),
          item('table.moveRowDown', 'Move Row Down'),
          item('table.moveColumnLeft', 'Move Column Left'),
          item('table.moveColumnRight', 'Move Column Right'),
          { kind: 'separator' },
          item('table.alignLeft', 'Align Left'),
          item('table.alignCenter', 'Align Center'),
          item('table.alignRight', 'Align Right'),
          item('table.alignNone', 'Clear Alignment'),
          { kind: 'separator' },
          item('table.format', 'Format Table'),
        ],
      },
      {
        title: 'View',
        items: [
          item('editor.toggleSourceMode'),
          item('card.collapse', 'Collapse Card'),
          item('view.toggleSidebar', 'Toggle Sidebar'),
          { kind: 'separator' },
          item('keybindings.openFile', 'Open Keybindings File'),
          item('keybindings.reload', 'Reload Keybindings'),
        ],
      },
      {
        title: 'Window',
        items: [
          { kind: 'predefined', name: 'minimize' },
          { kind: 'predefined', name: 'fullscreen' },
          { kind: 'separator' },
          item('card.close', 'Close Card'),
        ],
      },
    ],
  }
  if (platform.kind === 'tauri') setMenuOwnedKeys(owned)
  return spec
}
