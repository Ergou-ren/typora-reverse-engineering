// Drawing module command declarations (ADR 0002, ADR 0020, Issues #207 & #210).
// Intentionally imports ZERO runtime code from `@excalidraw/excalidraw` so
// `App.tsx` can register drawing commands at startup while keeping Excalidraw
// strictly lazy-loaded.
import type { Binding, Command } from '../../commands/types'
import type { CardInstance } from '../../shell/types'

export interface DrawingExportableCard extends CardInstance {
  readonly kind: 'drawing'
  exportSvgToMarkdown(): Promise<boolean>
  exportSvgToFile(): Promise<boolean>
  exportPngToFile(): Promise<boolean>
}

export function isDrawingExportableCard(
  card: CardInstance | null | undefined,
): card is DrawingExportableCard {
  if (!card || card.kind !== 'drawing') return false
  const candidate = card as Partial<DrawingExportableCard>
  return (
    typeof candidate.exportSvgToMarkdown === 'function' &&
    typeof candidate.exportSvgToFile === 'function' &&
    typeof candidate.exportPngToFile === 'function'
  )
}

export interface DrawingCommandHooks {
  openNewDrawing?: () => void
  exportSvgToMarkdown?: () => void
  exportSvg?: () => void
  exportPng?: () => void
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
    {
      id: 'drawing.exportSvgToMarkdown',
      title: 'Export Drawing SVG to Markdown',
      titleKey: 'cmd.drawing.exportSvgToMarkdown',
      palette: true,
      keywords: [
        'drawing',
        'excalidraw',
        'svg',
        'markdown',
        'embed',
        'huatu',
        'daochu',
        'charu',
        'qianru',
      ],
      scope: 'card:drawing',
      run: () => {
        if (!hooks.exportSvgToMarkdown) return false
        hooks.exportSvgToMarkdown()
        return true
      },
    },
    {
      id: 'drawing.exportSvg',
      title: 'Export Drawing as SVG…',
      titleKey: 'cmd.drawing.exportSvg',
      palette: true,
      keywords: ['drawing', 'excalidraw', 'svg', 'export', 'huatu', 'daochu'],
      scope: 'card:drawing',
      run: () => {
        if (!hooks.exportSvg) return false
        hooks.exportSvg()
        return true
      },
    },
    {
      id: 'drawing.exportPng',
      title: 'Export Drawing as PNG…',
      titleKey: 'cmd.drawing.exportPng',
      palette: true,
      keywords: ['drawing', 'excalidraw', 'png', 'export', 'huatu', 'daochu', 'tupian'],
      scope: 'card:drawing',
      run: () => {
        if (!hooks.exportPng) return false
        hooks.exportPng()
        return true
      },
    },
  ]
  return { commands, bindings: [] }
}
