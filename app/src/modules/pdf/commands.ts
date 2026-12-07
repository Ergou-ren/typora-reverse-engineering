// PDF card commands & default bindings (ADR 0002, ADR 0009).
// Scope `card:pdf` — active only when a PDF card is focused.
import type { Binding, Command } from '../../commands/types'
import { isPdfCard } from './card'

export function pdfCommands(): { commands: Command[]; bindings: Binding[] } {
  const commands: Command[] = [
    {
      id: 'pdf.zoomIn',
      title: 'PDF: Zoom In',
      titleKey: 'cmd.pdf.zoomIn',
      scope: 'card:pdf',
      palette: true,
      keywords: ['pdf', 'zoom', 'fangda', 'in'],
      run: (ctx) => {
        if (!isPdfCard(ctx.card)) return false
        ctx.card.zoomIn()
        return true
      },
    },
    {
      id: 'pdf.zoomOut',
      title: 'PDF: Zoom Out',
      titleKey: 'cmd.pdf.zoomOut',
      scope: 'card:pdf',
      palette: true,
      keywords: ['pdf', 'zoom', 'suoxiao', 'out'],
      run: (ctx) => {
        if (!isPdfCard(ctx.card)) return false
        ctx.card.zoomOut()
        return true
      },
    },
    {
      id: 'pdf.zoomFit',
      title: 'PDF: Fit Width / Page',
      titleKey: 'cmd.pdf.zoomFit',
      scope: 'card:pdf',
      palette: true,
      keywords: ['pdf', 'zoom', 'fit', 'shihe'],
      run: (ctx) => {
        if (!isPdfCard(ctx.card)) return false
        ctx.card.zoomFit()
        return true
      },
    },
  ]

  const bindings: Binding[] = [
    { key: 'Mod-=', command: 'pdf.zoomIn', scope: 'card:pdf' },
    { key: 'Mod--', command: 'pdf.zoomOut', scope: 'card:pdf' },
    { key: 'Mod-0', command: 'pdf.zoomFit', scope: 'card:pdf' },
  ]

  return { commands, bindings }
}
