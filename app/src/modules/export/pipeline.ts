// Export pipeline orchestration (ADR 0006 §2.3): markdown source → a single
// self-contained HTML document string. Deps are injected so the pipeline is
// testable in Node; app wiring happens in exportRun.ts.
import { t } from '../../i18n'
import { renderHtml, type ExportWikiLinkResolution } from './renderHtml'
import type { ParsedWikiLink } from '../markdown/wikilink'
import { unescapeHtml } from './exportDocument'
import { resolveImageSrc } from '../markdown/images'
import type { EmojiNames } from '../markdown/emoji'

export type ExportMode = 'html' | 'embedded' | 'pdf'

export interface ExportDeps {
  /** renderHtml hooks */
  highlight: (code: string, lang: string) => string | null
  renderMath: (tex: string, displayMode: boolean) => string
  /** Shortcode name table; null leaves every `:name:` literal. */
  emojiNames?: EmojiNames | null
  headingId?: (title: string) => string
  /** Optional WikiLink export resolver (ADR 0017 §2.1). */
  resolveWikiLink?: (parsed: ParsedWikiLink) => ExportWikiLinkResolution | null
  /** document path for resolving relative images; null when untitled */
  docPath: string | null
  /** builds a URL the webview can load for a local absolute path (PDF mode) */
  localImageUrl: (path: string) => string | null
  /** reads bytes + mime for a local absolute image path (embedded mode) */
  readLocalImage: (imagePath: string) => Promise<{ bytes: Uint8Array; mime: string } | null>
  /** Sanitizer applied to the rendered body BEFORE the mermaid splice:
   * - PDF export always passes sanitizeForAppDom (enters privileged app DOM).
   * - HTML export passes sanitizeForHtmlExport by default, or undefined when
   *   `export.keepRawHtml` is enabled.
   * Trusted mermaid SVGs (securityLevel strict, may contain <style>) are
   * spliced in afterwards. */
  sanitizeBody?: (html: string) => string
  /** mermaid renderer: source → svg or error */
  renderMermaid: (src: string) => Promise<{ ok: boolean; svg?: string; error?: string }>
}

export interface PipelineResult {
  body: string
  usesMath: boolean
  usesMermaid: boolean
  title: string | null
  /** human-readable warnings, e.g. images that failed to embed */
  warnings: string[]
}

function escapeHtmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const CHUNK = 8192
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

function isRemoteHttps(dest: string): boolean {
  return /^https:\/\//i.test(dest.trim())
}

/**
 * Renders markdown to the body HTML with images and mermaid resolved per
 * mode:
 * - html: destinations stay as written (relative paths work when the file
 *   is saved next to the document)
 * - embedded: local images become data: URIs; https: stays; failures keep
 *   the original destination and produce warnings
 * - pdf: local images use the wbimg: URL so they render in the webview
 */
export async function runPipeline(
  source: string,
  mode: ExportMode,
  deps: ExportDeps,
): Promise<PipelineResult> {
  const warnings: string[] = []

  // Embedded mode is two-pass: collect destinations, fetch them, re-render
  // with the data URIs. The renderHtml hook is synchronous; fetching isn't.
  let embeddedMap: Map<string, string> | null = null
  if (mode === 'embedded') {
    const dests: string[] = []
    renderHtml(source, {
      highlight: deps.highlight,
      renderMath: deps.renderMath,
      emojiNames: deps.emojiNames,
      resolveImage: (dest) => {
        dests.push(dest)
        return dest
      },
    })
    embeddedMap = new Map()
    const unique = [...new Set(dests)]
    await Promise.all(
      unique.map(async (dest) => {
        if (isRemoteHttps(dest)) return // left as written
        const resolved = resolveImageSrc(dest, deps.docPath)
        if (resolved.kind !== 'local') return
        const got = await deps.readLocalImage(resolved.path)
        if (!got) {
          warnings.push(t('export.warnEmbed', { file: dest }))
          return
        }
        embeddedMap!.set(dest, `data:${got.mime};base64,${bytesToBase64(got.bytes)}`)
      }),
    )
  }

  const resolveImage = (dest: string): string => {
    if (mode === 'html') return dest
    if (mode === 'embedded') {
      if (isRemoteHttps(dest)) return dest
      return embeddedMap!.get(dest) ?? dest
    }
    // pdf: local images through the webview-loadable URL
    if (isRemoteHttps(dest)) return dest
    const resolved = resolveImageSrc(dest, deps.docPath)
    if (resolved.kind === 'local') {
      const url = deps.localImageUrl(resolved.path)
      if (url) return url
    }
    return dest
  }

  const rendered = renderHtml(source, {
    highlight: deps.highlight,
    renderMath: deps.renderMath,
    emojiNames: deps.emojiNames,
    resolveImage,
    headingId: deps.headingId,
    resolveWikiLink: deps.resolveWikiLink,
  })

  // Sanitize before the mermaid splice (PDF path — see ExportDeps).
  let body = deps.sanitizeBody ? deps.sanitizeBody(rendered.body) : rendered.body
  // Mermaid post-process: replace placeholder pres with rendered SVG.
  if (rendered.usesMermaid) {
    // Position-based splice: identical mermaid blocks must not cross-replace.
    const re = /<pre class="mermaid">([\s\S]*?)<\/pre>/g
    const matches = [...body.matchAll(re)]
    const pieces: string[] = []
    let pos = 0
    for (const m of matches) {
      const src = unescapeHtml(m[1])
      const result = await deps.renderMermaid(src)
      let replacement: string
      if (result.ok && result.svg) {
        replacement = `<pre class="mermaid">${result.svg}</pre>`
      } else {
        const err = escapeHtmlText(result.error ?? 'unknown error')
        replacement = `<pre class="mermaid">${m[1]}</pre>\n<pre class="mermaid-error">${err}</pre>`
      }
      pieces.push(body.slice(pos, m.index), replacement)
      pos = m.index! + m[0].length
    }
    pieces.push(body.slice(pos))
    body = pieces.join('')
  }

  return {
    body,
    usesMath: rendered.usesMath,
    usesMermaid: rendered.usesMermaid,
    title: rendered.title,
    warnings,
  }
}
