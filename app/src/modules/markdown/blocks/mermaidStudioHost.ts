// Imperative host launcher & SVG export helper for Mermaid Visual Studio
// (ADR 0022, Issue #311). Kept separate from `MermaidVisualStudio.tsx` so
// React Fast Refresh only sees component exports in the `.tsx` module and the
// entire visual studio stays 100% lazily loaded via `dynamic import()`.
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { t } from '../../../i18n'
import { platform } from '../../../platform'
import { notifyError, notifySuccess } from '../../../shell/uiStore'
import { renderMermaid } from '../mermaidrender'
import { sendMermaidDiagramToAgent } from './mermaidAgentHandoff'
import { MermaidVisualStudio } from './MermaidVisualStudio'

function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

/**
 * Renders Mermaid source to SVG and writes it to a user-granted file path via
 * `platform.saveExportDialog` + `platform.writeTextFile`.
 */
export async function exportMermaidSvg(source: string): Promise<boolean> {
  const rendered = await renderMermaid(source)
  if (!rendered.ok || !rendered.svg) {
    notifyError(t('mermaid.exportSvgFailed', { error: rendered.error ?? t('block.mermaidFailed') }))
    return false
  }
  try {
    const chosen = await platform.saveExportDialog(
      'diagram.svg',
      'svg',
      null,
      t('mermaid.exportSvgTitle'),
    )
    if (!chosen) return false
    await platform.writeTextFile(chosen, rendered.svg)
    notifySuccess(t('mermaid.exportedSvg', { file: fileBaseName(chosen) }))
    return true
  } catch (err) {
    notifyError(
      t('mermaid.exportSvgFailed', { error: err instanceof Error ? err.message : String(err) }),
    )
    return false
  }
}

let activeDispose: (() => void) | null = null

export interface OpenMermaidStudioOptions {
  initialSource: string
  docPath?: string | null
  startLine?: number | null
  endLine?: number | null
  onApply: (nextSource: string) => void
  onClose?: () => void
  onAskAgentOptimize?: (source: string) => Promise<void> | void
}

/**
 * Mounts the Mermaid Visual Studio overlay in `document.body` (singleton:
 * opening a new studio cleanly closes any prior instance) and returns a
 * disposer.
 */
export function openMermaidVisualStudio(opts: OpenMermaidStudioOptions): () => void {
  activeDispose?.()

  const host = document.createElement('div')
  host.className = 'wb-ms-portal-host'
  document.body.appendChild(host)

  let root: Root | null = createRoot(host)
  let closed = false

  const close = () => {
    if (closed) return
    closed = true
    if (activeDispose === close) activeDispose = null
    const r = root
    root = null
    r?.unmount()
    host.remove()
    opts.onClose?.()
  }

  activeDispose = close

  root.render(
    createElement(MermaidVisualStudio, {
      initialSource: opts.initialSource,
      onApply: (nextSource) => {
        opts.onApply(nextSource)
        close()
      },
      onClose: close,
      onExportSvg: async (src) => {
        await exportMermaidSvg(src)
      },
      onAskAgentOptimize: async (src) => {
        if (opts.onAskAgentOptimize) {
          await opts.onAskAgentOptimize(src)
        } else {
          await sendMermaidDiagramToAgent({
            source: src,
            docPath: opts.docPath ?? null,
            startLine: opts.startLine ?? null,
            endLine: opts.endLine ?? null,
            origin: 'mermaid-studio',
          })
          close()
        }
      },
    }),
  )

  return close
}
