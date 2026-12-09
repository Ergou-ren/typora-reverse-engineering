// PDF card commands & default bindings (ADR 0002, ADR 0009).
// Scope `card:pdf` — active only when a PDF card is focused.
// Intentionally imports NO runtime code from `./card` or `pdfjs-dist` so these
// command descriptors can be registered at startup (for the Preferences
// keybindings editor and command palette) while keeping pdf.js lazily loaded.
import type { Binding, Command } from '../../commands/types'
import type { CardInstance } from '../../shell/types'

interface PdfZoomableCard extends CardInstance {
  readonly kind: 'pdf'
  zoomIn(): void
  zoomOut(): void
  zoomFit(): void
}

interface PdfAnnotationSaveableCard extends CardInstance {
  readonly kind: 'pdf'
  saveAnnotationPopover(): boolean
}

interface PdfAnnotationExportableCard extends CardInstance {
  readonly kind: 'pdf'
  exportAnnotations(): void
}

function isPdfZoomable(card: CardInstance | null | undefined): card is PdfZoomableCard {
  return (
    card != null &&
    card.kind === 'pdf' &&
    typeof (card as Partial<PdfZoomableCard>).zoomIn === 'function' &&
    typeof (card as Partial<PdfZoomableCard>).zoomOut === 'function' &&
    typeof (card as Partial<PdfZoomableCard>).zoomFit === 'function'
  )
}

function isPdfAnnotationSaveable(
  card: CardInstance | null | undefined,
): card is PdfAnnotationSaveableCard {
  return (
    card != null &&
    card.kind === 'pdf' &&
    typeof (card as Partial<PdfAnnotationSaveableCard>).saveAnnotationPopover === 'function'
  )
}

function isPdfAnnotationExportable(
  card: CardInstance | null | undefined,
): card is PdfAnnotationExportableCard {
  return (
    card != null &&
    card.kind === 'pdf' &&
    typeof (card as Partial<PdfAnnotationExportableCard>).exportAnnotations === 'function'
  )
}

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
        if (!isPdfZoomable(ctx.card)) return false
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
        if (!isPdfZoomable(ctx.card)) return false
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
        if (!isPdfZoomable(ctx.card)) return false
        ctx.card.zoomFit()
        return true
      },
    },
    {
      id: 'pdf.exportAnnotations',
      title: 'PDF: Export Annotations…',
      titleKey: 'cmd.pdf.exportAnnotations',
      scope: 'card:pdf',
      palette: true,
      keywords: ['pdf', 'annotation', 'export', 'pizhu', 'daochu'],
      run: (ctx) => {
        if (!isPdfAnnotationExportable(ctx.card)) return false
        ctx.card.exportAnnotations()
        return true
      },
    },
    {
      id: 'pdf.annotationSave',
      title: 'PDF: Save Annotation',
      titleKey: 'cmd.pdf.annotationSave',
      scope: 'card:pdf',
      palette: true,
      keywords: ['pdf', 'annotation', 'note', 'save', 'pizhu', 'baocun'],
      run: (ctx) => {
        if (!isPdfAnnotationSaveable(ctx.card)) return false
        return ctx.card.saveAnnotationPopover()
      },
    },
  ]

  const bindings: Binding[] = [
    { key: 'Mod-=', command: 'pdf.zoomIn', scope: 'card:pdf' },
    { key: 'Mod--', command: 'pdf.zoomOut', scope: 'card:pdf' },
    { key: 'Mod-0', command: 'pdf.zoomFit', scope: 'card:pdf' },
    { key: 'Mod-Enter', command: 'pdf.annotationSave', scope: 'card:pdf' },
  ]

  return { commands, bindings }
}
