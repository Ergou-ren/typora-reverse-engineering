// Pure Excalidraw SVG/PNG export and Markdown embedding formatters (ADR 0020 2A, Issue #210).
// Intentionally imports ZERO runtime code from `@excalidraw/excalidraw` so unit
// tests run fast and startup bundle stays unaffected.
import type { PlatformOS } from '../../platform/types'
import { imageMarkdown } from '../markdown/imageImport'
import {
  computeRelativePath,
  escapeMarkdownLinkLabel,
  fileBaseName,
  formatMarkdownLinkDest,
} from '../shared/excerpt'

/**
 * Extracts a clean file stem (without `.excalidraw`) for exported asset names
 * and Markdown alt text, or `null` when untitled.
 */
export function drawingFileStem(drawingPath: string | null, os: PlatformOS = 'mac'): string | null {
  if (!drawingPath) return null
  const base = fileBaseName(drawingPath, os)
  const stripped = base.replace(/\.excalidraw$/i, '').trim()
  return stripped || null
}

/**
 * Computes the export file name (`<stem>.<ext>` or `drawing-YYYYMMDD-HHmmss.<ext>`
 * in local time for untitled drawings).
 */
export function formatDrawingExportFileName(
  drawingPath: string | null,
  ext: 'svg' | 'png',
  os: PlatformOS = 'mac',
  now: Date = new Date(),
): string {
  const stem = drawingFileStem(drawingPath, os)
  if (stem) return `${stem}.${ext}`
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `drawing-${stamp}.${ext}`
}

export interface FormatDrawingEmbedOptions {
  /** Relative image path returned by `platform.importImage` (e.g. `assets/arch.svg`). */
  svgRelPath: string
  /** Source `.excalidraw` file path, or `null` when untitled. */
  drawingPath: string | null
  /** Target Markdown document path (must be saved/authorized). */
  targetMarkdownPath: string
  /** Localized label for the edit-source link (e.g. `编辑原图` / `Edit Drawing`). */
  editLinkLabel: string
  os?: PlatformOS
}

/**
 * Formats standard CommonMark image + optional source `.excalidraw` jump-back
 * link per ADR 0020 Decision 2A:
 * - Standard `![stem](assets/stem.svg)` so ADR 0006 HTML/PDF export and external
 *   Markdown tools render crisp vector SVG with zero dialect lock-in.
 * - When the drawing is saved on disk, appends a clean relative link
 *   `[编辑原图](rel/path/to/stem.excalidraw)` that opens/focuses the DrawingCard
 *   on Cmd/Ctrl+Click via `CardManager.openLink`.
 */
export function formatDrawingEmbedMarkdown(opts: FormatDrawingEmbedOptions): string {
  const os = opts.os ?? 'mac'
  const stem = drawingFileStem(opts.drawingPath, os)
  const imageLine = imageMarkdown(opts.svgRelPath, stem ?? '')
  if (!opts.drawingPath) {
    return imageLine
  }
  const rel = computeRelativePath(opts.targetMarkdownPath, opts.drawingPath, os)
  const dest = formatMarkdownLinkDest(rel.path)
  const label = escapeMarkdownLinkLabel(opts.editLinkLabel)
  return `${imageLine}\n[${label}](${dest})`
}

/**
 * Serializes an `SVGSVGElement` returned by Excalidraw's offline `exportToSvg`
 * into a standalone UTF-8 XML SVG document suitable for disk writing, `wbimg:`
 * rendering, and ADR 0006 HTML/PDF export.
 */
export function serializeSvgElement(svgEl: SVGSVGElement): string {
  if (!svgEl.getAttribute('xmlns')) {
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  }
  let raw: string
  if (typeof XMLSerializer !== 'undefined') {
    raw = new XMLSerializer().serializeToString(svgEl)
  } else {
    raw = svgEl.outerHTML
  }
  if (!raw.startsWith('<?xml')) {
    raw = `<?xml version="1.0" encoding="UTF-8"?>\n${raw}`
  }
  return raw.endsWith('\n') ? raw : `${raw}\n`
}

/**
 * Converts an HTMLCanvasElement into raw PNG bytes using `canvas.toBlob` +
 * `FileReader` (never `fetch(blob:)`, preserving strict `connect-src 'self'` CSP).
 */
export function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to encode PNG blob from canvas'))
        return
      }
      const reader = new FileReader()
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          resolve(new Uint8Array(reader.result))
        } else {
          reject(new Error('Unexpected FileReader result while encoding PNG'))
        }
      }
      reader.onerror = () => {
        reject(reader.error ?? new Error('FileReader failed while encoding PNG'))
      }
      reader.readAsArrayBuffer(blob)
    }, 'image/png')
  })
}
