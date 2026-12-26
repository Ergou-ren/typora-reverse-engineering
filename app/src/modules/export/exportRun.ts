// App wiring for export: real deps (lazy katex/mermaid, platform image
// loading), the save dialog, and the three export commands. The heavy
// pieces load lazily on first export — startup cost is unaffected.
import { t } from '../../i18n'
import type { EditorView } from '@codemirror/view'
import { platform } from '../../platform'
import { prepareHighlight } from './highlight'
import { runPipeline, type ExportMode, type ExportDeps } from './pipeline'
import { buildExportDocument, exportTitle } from './exportDocument'
import { sanitizeForAppDom, sanitizeForHtmlExport } from './sanitize'
import { buildExportCss } from './exportCss'
import { getSettings } from '../../settings/store'
import { loadEmojiNames } from '../markdown/emoji'
import {
  exportHeadingId,
  relativeExportWikiHref,
  resolveWikiLinkTarget,
} from '../markdown/wikilink'
import { getWorkspaceFiles } from '../../shell/workspaceFiles'
import { getUi } from '../../shell/uiStore'

async function makeRenderMath(): Promise<(tex: string, displayMode: boolean) => string> {
  const katex = (await import('katex')).default
  return (tex, displayMode) =>
    katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      // Literal value of --code-invalid in tokens.css: inline styles in the
      // exported file should not depend on our variables resolving early.
      errorColor: '#b03428',
    })
}

async function makeDeps(source: string, docPath: string | null): Promise<ExportDeps> {
  const [highlight, renderMath, { renderMermaid }, emojiNames] = await Promise.all([
    prepareHighlight(source),
    makeRenderMath(),
    import('../markdown/mermaidrender'),
    loadEmojiNames(),
  ])
  // Mirror DOMPurify's clobbering check on an inert document. The live
  // editor DOM must not change the IDs chosen by two separate exports.
  const doc = document.createElement('template').content.ownerDocument
  const form = doc.createElement('form')
  const headingId = (title: string) => {
    const id = exportHeadingId(title)
    return id in doc || id in form ? `h:${id}` : id
  }
  return {
    headingId,
    highlight,
    renderMath,
    emojiNames,
    docPath,
    localImageUrl: (path) => platform.localImageUrl(path),
    readLocalImage: async (imagePath) => {
      if (!docPath) return null
      try {
        return await platform.readDocImage(docPath, imagePath)
      } catch {
        return null
      }
    },
    renderMermaid,
    resolveWikiLink: (parsed) => {
      if (!parsed.target && parsed.heading) {
        const slug = headingId(parsed.heading)
        return { href: slug ? `#${slug}` : null, label: parsed.displayText }
      }
      const res = resolveWikiLinkTarget(parsed, {
        docPath,
        workspaceFiles: getWorkspaceFiles(),
        workspaceRoot: getUi().workspaceRoot,
        os: platform.os,
      })
      if (res.status === 'resolved') {
        return {
          href: relativeExportWikiHref(docPath, res.path, res.heading, platform.os, headingId),
          label: parsed.displayText,
        }
      }
      return { href: null, label: parsed.displayText }
    },
  }
}

function fileStemOf(path: string | null): string | null {
  if (!path) return null
  const base = path.split('/').pop() ?? path
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

export interface ExportOutcome {
  ok: boolean
  message?: string
}

export function htmlExportSanitizer(keepRawHtml: boolean): ((html: string) => string) | undefined {
  return keepRawHtml ? undefined : sanitizeForHtmlExport
}

/** Full export flow: build the document, ask for a path, write it. Returns
 * a status message on success. */
export async function exportToHtml(
  view: EditorView,
  docPath: string | null,
  mode: ExportMode,
): Promise<ExportOutcome> {
  const source = view.state.doc.toString()
  const deps = await makeDeps(source, docPath)
  deps.sanitizeBody = htmlExportSanitizer(getSettings()['export.keepRawHtml'])
  const result = await runPipeline(source, mode, deps)
  const title = exportTitle(result.title, result.body, fileStemOf(docPath))
  const css = await buildExportCss(result.usesMath, {
    palette: getSettings()['theme.palette'],
  })
  const document_ = buildExportDocument({ body: result.body, title, css })

  const stem = fileStemOf(docPath) ?? 'Untitled'
  const path = await platform.saveExportDialog(
    `${stem}.html`,
    'html',
    docPath,
    t('dialog.exportHtml'),
  )
  if (!path) return { ok: false }
  await platform.writeTextFile(path, document_)
  const warnings = result.warnings.length ? ` (${result.warnings.join('; ')})` : ''
  return { ok: true, message: t('export.done', { file: path.split('/').pop() ?? '', warnings }) }
}

/** Builds the print-ready HTML string for PDF export (same pipeline, pdf
 * image mode). */
export async function buildPdfHtml(
  view: EditorView,
  docPath: string | null,
): Promise<{ html: string; warnings: string[] }> {
  const source = view.state.doc.toString()
  const deps = await makeDeps(source, docPath)
  // The body enters the privileged app DOM: sanitize before the mermaid
  // splice so diagrams keep their (trusted) <style> elements.
  deps.sanitizeBody = sanitizeForAppDom
  const result = await runPipeline(source, 'pdf', deps)
  const title = exportTitle(result.title, result.body, fileStemOf(docPath))
  const css = await buildExportCss(result.usesMath, {
    followSystemDark: false,
    palette: getSettings()['theme.palette'],
  })
  return { html: buildExportDocument({ body: result.body, title, css }), warnings: result.warnings }
}
