import type { Binding } from './types'

export const coreDefaultBindings: Binding[] = [
  { key: 'Mod-o', command: 'file.open' },
  { key: 'Mod-s', command: 'file.save' },
  { key: 'Mod-Shift-s', command: 'file.saveAs' },
  { key: 'Mod-w', command: 'window.close' },
  { key: 'Mod-q', command: 'app.quit' },
  { key: 'Mod-Shift-o', command: 'workspace.openFolder' },
  { key: 'Mod-\\', command: 'view.toggleSidebar' },
]
