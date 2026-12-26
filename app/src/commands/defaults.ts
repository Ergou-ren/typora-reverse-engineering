import type { Binding } from './types'

export const coreDefaultBindings: Binding[] = [
  { key: 'Mod-n', command: 'file.new' },
  { key: 'Mod-o', command: 'file.open' },
  { key: 'Mod-s', command: 'file.save' },
  { key: 'Mod-Shift-s', command: 'file.saveAs' },
  { key: 'Mod-w', command: 'card.close' },
  { key: 'Ctrl-Tab', command: 'shelf.next' },
  { key: 'Ctrl-Shift-Tab', command: 'shelf.previous' },
  { key: 'Mod-q', command: 'app.quit' },
  { key: 'Mod-,', command: 'app.preferences' },
  { key: 'Mod-Shift-o', command: 'workspace.openFolder' },
  { key: 'Mod-\\', command: 'view.toggleSidebar' },
  { key: 'Mod-.', command: 'view.focusMode' },
  { key: 'Mod-k', command: 'palette.toggle' },
  { key: 'Mod-Shift-f', command: 'search.focus' },
  { key: 'Escape', command: 'search.returnToCard', scope: 'module:search' },
  { key: 'Mod-f', command: 'find.open' },
  { key: 'Mod-g', command: 'find.next' },
  { key: 'Mod-Shift-g', command: 'find.previous' },
]
