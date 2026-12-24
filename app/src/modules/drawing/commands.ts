// Drawing module command declarations (ADR 0002, ADR 0020, Issue #207).
// Intentionally imports ZERO runtime code from `@excalidraw/excalidraw` so
// `App.tsx` can register `drawing.new` in the command palette at startup while
// keeping Excalidraw strictly lazy-loaded.
import type { Binding, Command } from '../../commands/types'

export interface DrawingCommandHooks {
  openNewDrawing?: () => void
}

export function drawingCommands(hooks: DrawingCommandHooks = {}): {
  commands: Command[]
  bindings: Binding[]
} {
  const commands: Command[] = [
    {
      id: 'drawing.new',
      title: 'New Drawing',
      titleKey: 'cmd.drawing.new',
      palette: true,
      keywords: ['drawing', 'excalidraw', 'huatu', 'baiban', 'canvas', 'xinjian', 'new'],
      scope: 'global',
      run: () => {
        if (!hooks.openNewDrawing) return false
        hooks.openNewDrawing()
        return true
      },
    },
  ]
  return { commands, bindings: [] }
}
