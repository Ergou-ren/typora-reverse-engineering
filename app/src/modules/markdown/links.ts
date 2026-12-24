// Markdown Cmd/Ctrl+click link resolution and CM6 interaction extension
// (ADR 0009 §2.5). Works in both hybrid and source mode without whole-doc
// walks (uses O(log N) syntaxTree.resolveInner on pointer coordinates only).
import type { EditorState, Extension } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { registerKeyInterceptor } from '../../commands/dispatcher'
import type { PlatformOS } from '../../platform/types'
import { normalizeWindowsVerbatimPath } from '../../platform/windowsPath'
import { linkDefinitionsField, parseLinkOrImageNode } from './linkRefs'

export type LinkDestSource = 'inline' | 'autolink' | 'wikilink'

export interface LinkHit {
  rawDest: string
  source: LinkDestSource
}

export interface ParseLinkOptions {
  os?: PlatformOS
  source?: LinkDestSource
}

export type ParsedLinkTarget =
  | { kind: 'external'; url: string }
  | { kind: 'pdf'; path: string; page?: number }
  | { kind: 'epub'; path: string; spineIndex?: number; cfi?: string }
  | { kind: 'drawing'; path: string }
  | { kind: 'mindmap'; path: string }
  | { kind: 'markdown'; path: string; heading?: string }
  | { kind: 'self-heading'; heading: string }
  | { kind: 'blocked'; reason: 'disallowed-scheme'; scheme: string }
  | { kind: 'unresolved'; reason: string }

const MD_EXTS = new Set(['md', 'markdown'])

function isWindowsDriveAbs(path: string): boolean {
  return /^[a-zA-Z]:[/\\]/.test(path)
}

function isUncPath(path: string): boolean {
  return /^(\/\/|\\\\)[^/\\]+[/\\][^/\\]+/.test(path)
}

function normalizeLocalPath(path: string, os: PlatformOS): string {
  if (os !== 'windows') {
    const isAbs = path.startsWith('/')
    const parts: string[] = []
    for (const p of path.split('/')) {
      if (p === '.' || p === '') continue
      if (p === '..') {
        if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
        else if (!isAbs) parts.push('..')
        continue
      }
      parts.push(p)
    }
    return (isAbs ? '/' : '') + parts.join('/')
  }
  const slashNorm = normalizeWindowsVerbatimPath(path).replace(/\\/g, '/')
  const driveMatch = /^([a-zA-Z]:)(\/|$)/.exec(slashNorm)
  const uncMatch = !driveMatch ? /^(\/\/[^/]+\/[^/]+)(\/|$)/.exec(slashNorm) : null
  const partialUncMatch = !driveMatch && !uncMatch ? /^(\/\/[^/]+)(\/|$)/.exec(slashNorm) : null
  let prefix = ''
  let rest = slashNorm
  let isAbs = false
  if (driveMatch) {
    prefix = driveMatch[1]
    rest = slashNorm.slice(2)
    isAbs = rest.startsWith('/')
  } else if (uncMatch) {
    prefix = uncMatch[1]
    rest = slashNorm.slice(prefix.length)
    isAbs = true
  } else if (partialUncMatch) {
    prefix = partialUncMatch[1]
    rest = slashNorm.slice(prefix.length)
    isAbs = true
  } else {
    isAbs = slashNorm.startsWith('/')
  }
  const parts: string[] = []
  for (const p of rest.split('/')) {
    if (p === '.' || p === '') continue
    if (p === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!isAbs) parts.push('..')
      continue
    }
    parts.push(p)
  }
  if (uncMatch || partialUncMatch) {
    return parts.length > 0 ? `${prefix}/${parts.join('/')}` : `${prefix}/`
  }
  const body = parts.join('/')
  if (prefix) return prefix + (isAbs ? '/' : '') + body
  return (isAbs ? '/' : '') + body
}

function parsePdfPageFragment(fragment: string): number | undefined {
  if (!fragment) return undefined
  const m = /(?:^|&)page=(\d+)(?:&|$)/i.exec(fragment)
  if (!m) return undefined
  const page = Number.parseInt(m[1], 10)
  return Number.isSafeInteger(page) && page >= 1 ? page : undefined
}

function spineIndexFromCfiString(cfi: string): number | undefined {
  let body = cfi.trim()
  if (body.startsWith('epubcfi(') && body.endsWith(')')) {
    body = body.slice('epubcfi('.length, -1).trim()
  }
  const m = /^\/6(?:\[[^\]]*\])?\/(\d+)(?:\[[^\]]*\])?!/.exec(body)
  if (!m) return undefined
  const step = Number.parseInt(m[1], 10)
  if (!Number.isSafeInteger(step) || step < 2 || step % 2 !== 0) return undefined
  return step / 2 - 1
}

function parseEpubFragment(fragment: string): { spineIndex?: number; cfi?: string } {
  if (!fragment) return {}
  let spineIndex: number | undefined
  let cfi: string | undefined
  for (const part of fragment.split('&')) {
    if (!part) continue
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).toLowerCase()
    const rawVal = part.slice(eq + 1)
    if (key === 'spine') {
      if (/^\d+$/.test(rawVal)) {
        const parsed = Number.parseInt(rawVal, 10)
        if (Number.isSafeInteger(parsed) && parsed >= 0) {
          spineIndex = parsed
        }
      }
    } else if (key === 'cfi' && rawVal) {
      try {
        const decoded = decodeURIComponent(rawVal).trim()
        if (decoded && !hasControlChar(decoded)) {
          cfi = decoded
        }
      } catch {
        // Ignore malformed percent-encoding in CFI parameter.
      }
    }
  }
  if (spineIndex === undefined && cfi) {
    spineIndex = spineIndexFromCfiString(cfi)
  }
  return {
    ...(spineIndex !== undefined ? { spineIndex } : {}),
    ...(cfi ? { cfi } : {}),
  }
}

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function decodeHeadingFragment(fragment: string): string | undefined {
  if (!fragment) return undefined
  let decoded = fragment
  try {
    decoded = decodeURIComponent(fragment)
  } catch {
    // Keep raw fragment if percent-encoding is malformed.
  }
  const trimmed = decoded.trim()
  return trimmed && !hasControlChar(trimmed) ? trimmed : undefined
}

const COMMONMARK_DEST_TOKEN_RE =
  /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])|&(?:#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g
const COMMONMARK_ENTITY_RE = /&(?:#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/

let strictEntityDecoder: ((s: string) => string) | null = null
let strictEntityDecoderPromise: Promise<(s: string) => string> | null = null

async function getStrictEntityDecoder(): Promise<(s: string) => string> {
  if (strictEntityDecoder) return strictEntityDecoder
  if (!strictEntityDecoderPromise) {
    strictEntityDecoderPromise = import('entities/decode')
      .then((mod) => {
        strictEntityDecoder = mod.decodeHTMLStrict
        return mod.decodeHTMLStrict
      })
      .catch((err) => {
        strictEntityDecoderPromise = null
        throw err
      })
  }
  return strictEntityDecoderPromise
}

/**
 * Decodes CommonMark backslash escapes and strict HTML character references in
 * an inline link destination (CommonMark §2.4–§2.5). Lazily loads
 * `entities/decode` (`decodeHTMLStrict`) only when a reference is present so
 * neither the export renderer nor the HTML5 entity table enters the startup
 * bundle. Unknown or incomplete names such as `&notit;` remain literal.
 */
export async function decodeCommonMarkLinkDest(raw: string): Promise<string> {
  const decodeEntity = COMMONMARK_ENTITY_RE.test(raw) ? await getStrictEntityDecoder() : null
  return raw.replace(COMMONMARK_DEST_TOKEN_RE, (match, escaped: string | undefined) => {
    if (escaped !== undefined) return escaped
    return decodeEntity ? decodeEntity(match) : match
  })
}

/**
 * Parses and resolves a Markdown link destination against the current document
 * path (`docPath`, or `null` when untitled):
 * - for inline links (`source: 'inline'`, default), decodes CommonMark
 *   backslash escapes and strict HTML entities first; autolinks and bare URLs
 *   (`source: 'autolink'`) are kept literal per CommonMark §6.5
 * - `http:` / `https:` -> `external`
 * - any other URL scheme (`javascript:`, `file:`, `data:`, `mailto:`, …) -> `blocked`
 * - local `.pdf` (optional `#page=N`) -> `pdf`
 * - local `.md` / `.markdown` -> `markdown`
 */
export async function parseMarkdownLinkTarget(
  rawDest: string,
  docPath: string | null,
  osOrOptions: PlatformOS | ParseLinkOptions = 'mac',
): Promise<ParsedLinkTarget> {
  const os: PlatformOS = typeof osOrOptions === 'string' ? osOrOptions : (osOrOptions.os ?? 'mac')
  const source: LinkDestSource =
    typeof osOrOptions === 'string' ? 'inline' : (osOrOptions.source ?? 'inline')

  let d = rawDest.trim()
  if (!d) return { kind: 'unresolved', reason: 'empty destination' }
  if (d.startsWith('<') && d.endsWith('>') && d.length >= 2) {
    d = d.slice(1, -1).trim()
    if (!d) return { kind: 'unresolved', reason: 'empty destination' }
  }
  if (source === 'inline') {
    d = await decodeCommonMarkLinkDest(d)
    if (!d) return { kind: 'unresolved', reason: 'empty destination' }
  }
  if (hasControlChar(d)) {
    return { kind: 'blocked', reason: 'disallowed-scheme', scheme: 'control' }
  }

  // Scheme detection (2+ chars before `:` so Windows drive letters like `C:/` are not schemes).
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]+):/.exec(d)
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase()
    if (scheme === 'http' || scheme === 'https') {
      try {
        // WHATWG `new URL` treats `\` as a path separator for special schemes,
        // whereas CommonMark/export keeps it literal and percent-encodes it.
        const parsed = new URL(d.replace(/\\/g, '%5C'))
        if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host) {
          return { kind: 'external', url: parsed.toString() }
        }
      } catch {
        return { kind: 'unresolved', reason: 'invalid url' }
      }
      return { kind: 'unresolved', reason: 'invalid url' }
    }
    return { kind: 'blocked', reason: 'disallowed-scheme', scheme }
  }

  const hashIdx = d.indexOf('#')
  const rawPath = hashIdx >= 0 ? d.slice(0, hashIdx) : d
  const fragment = hashIdx >= 0 ? d.slice(hashIdx + 1) : ''
  if (!rawPath) {
    const heading = decodeHeadingFragment(fragment)
    if (heading) return { kind: 'self-heading', heading }
    return { kind: 'unresolved', reason: 'empty path' }
  }

  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return { kind: 'unresolved', reason: 'bad percent encoding' }
  }

  let resolved: string
  const isAbsLocal =
    os === 'windows'
      ? isWindowsDriveAbs(decoded) || isUncPath(decoded) || decoded.startsWith('/')
      : decoded.startsWith('/')
  if (isAbsLocal) {
    resolved = normalizeLocalPath(decoded, os)
  } else {
    if (!docPath) return { kind: 'unresolved', reason: 'untitled' }
    const normDoc = normalizeLocalPath(docPath, os)
    const slash = normDoc.lastIndexOf('/')
    const dir = slash >= 0 ? normDoc.slice(0, slash) : ''
    resolved = normalizeLocalPath(`${dir}/${decoded}`, os)
  }

  const dot = resolved.lastIndexOf('.')
  const slash = resolved.lastIndexOf('/')
  const ext = dot > slash && dot >= 0 ? resolved.slice(dot + 1).toLowerCase() : ''

  if (ext === 'pdf') {
    const page = parsePdfPageFragment(fragment)
    return page !== undefined
      ? { kind: 'pdf', path: resolved, page }
      : { kind: 'pdf', path: resolved }
  }
  if (ext === 'epub') {
    const { spineIndex, cfi } = parseEpubFragment(fragment)
    return {
      kind: 'epub',
      path: resolved,
      ...(spineIndex !== undefined ? { spineIndex } : {}),
      ...(cfi ? { cfi } : {}),
    }
  }
  if (ext === 'excalidraw') {
    return { kind: 'drawing', path: resolved }
  }
  if (ext === 'mindmap') {
    return { kind: 'mindmap', path: resolved }
  }
  if (MD_EXTS.has(ext)) {
    const heading = decodeHeadingFragment(fragment)
    return heading
      ? { kind: 'markdown', path: resolved, heading }
      : { kind: 'markdown', path: resolved }
  }
  return { kind: 'unresolved', reason: 'unsupported extension' }
}

/**
 * Extracts the raw Markdown link destination and its syntactic source
 * (`'inline'` vs `'autolink'`) at document offset `pos`, or `null` when `pos`
 * is not inside an inline link, defined reference link, autolink, or GFM bare
 * URL. Excludes images and code blocks/spans.
 *
 * Reference-link lookup reads `linkDefinitionsField` (installed once by
 * `editor.ts` via `linkDefinitionsPlugin`) in O(1) and never falls back to a
 * whole-document tree walk when the field is absent.
 */
export function linkDestAtPos(state: EditorState, pos: number): LinkHit | null {
  if (pos < 0 || pos >= state.doc.length) return null
  const tree = syntaxTree(state)
  let cur: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, 1)
  let urlCandidate: ReturnType<typeof tree.resolveInner> | null = null
  let linkNode: ReturnType<typeof tree.resolveInner> | null = null
  let wikiLinkNode: ReturnType<typeof tree.resolveInner> | null = null
  let autolinkNode: ReturnType<typeof tree.resolveInner> | null = null
  let inLinkReference = false

  while (cur) {
    const name = cur.name
    if (
      name === 'Image' ||
      name === 'FencedCode' ||
      name === 'CodeBlock' ||
      name === 'InlineCode' ||
      name === 'InlineMath' ||
      name === 'BlockMath'
    ) {
      return null
    }
    if (name === 'WikiLink' && !wikiLinkNode) wikiLinkNode = cur
    else if (name === 'Link' && !linkNode) linkNode = cur
    else if (name === 'Autolink' && !autolinkNode) autolinkNode = cur
    else if (name === 'URL' && !urlCandidate) urlCandidate = cur
    else if (name === 'LinkReference') inLinkReference = true
    cur = cur.parent
  }

  if (wikiLinkNode) {
    if (pos >= wikiLinkNode.to) return null
    return {
      rawDest: state.doc.sliceString(wikiLinkNode.from, wikiLinkNode.to),
      source: 'wikilink',
    }
  }

  if (linkNode) {
    if (pos >= linkNode.to) return null
    const parsed = parseLinkOrImageNode(linkNode, state.doc)
    if (!parsed) return null
    if (parsed.kind === 'inline') {
      return parsed.rawDest !== null ? { rawDest: parsed.rawDest, source: 'inline' } : null
    }
    const def = state.field(linkDefinitionsField, false)?.get(parsed.normalizedLabel)
    return def ? { rawDest: def.rawDest, source: 'inline' } : null
  }
  if (autolinkNode) {
    if (pos >= autolinkNode.to) return null
    const url = autolinkNode.getChild('URL')
    const rawDest = url
      ? state.doc.sliceString(url.from, url.to)
      : state.doc.sliceString(autolinkNode.from, autolinkNode.to)
    return { rawDest, source: 'autolink' }
  }
  if (urlCandidate) {
    if (pos >= urlCandidate.to) return null
    return {
      rawDest: state.doc.sliceString(urlCandidate.from, urlCandidate.to),
      source: inLinkReference ? 'inline' : 'autolink',
    }
  }
  return null
}

/**
 * Matches platform `Mod` semantics for opening/hovering Markdown links:
 * - macOS: Cmd (`metaKey`) only — Control+click is the system secondary-click gesture.
 * - Windows / Linux: Ctrl (`ctrlKey`) only.
 */
export function isLinkModifier(
  e: { metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  os: PlatformOS = 'mac',
): boolean {
  if (e.altKey) return false
  return os === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
}

export interface MarkdownLinkOptions {
  onOpenLink: (hit: LinkHit) => void
  os?: PlatformOS
}

/**
 * Extracts a non-empty `href` when `target` is inside a rendered inline or
 * block HTML anchor (`.wb-inline-html a[href], .wb-blockhtml a[href]`) that is
 * still attached to the document (ADR 0013 §2.1).
 */
function renderedHtmlAnchorHref(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  const anchor = target.closest('.wb-inline-html a[href], .wb-blockhtml a[href]')
  if (!anchor || !anchor.isConnected) return null
  const href = anchor.getAttribute('href')
  return href !== null && href.trim() !== '' ? href : null
}

/**
 * CM6 extension enabling Mod+click (Cmd+click on macOS, Ctrl+click on
 * Windows/Linux) to open links in both hybrid and source mode, and showing a
 * pointer cursor while hovering a link with Mod held. Plain clicks remain
 * ordinary cursor placement.
 */
export function markdownLinkExtension(opts: MarkdownLinkOptions): Extension {
  const os: PlatformOS = opts.os ?? 'mac'
  const hoverPlugin = ViewPlugin.fromClass(
    class {
      private lastCoords: { x: number; y: number } | null = null
      private lastTarget: EventTarget | null = null
      private hovering = false
      private readonly onMouseMove: (e: MouseEvent) => void
      private readonly onMouseLeave: () => void
      private readonly onModKey: (e: KeyboardEvent) => void
      private readonly onBlur: () => void
      private readonly unregisterWindowKeyDown: () => void

      constructor(private readonly view: EditorView) {
        this.onMouseMove = (e) => {
          this.lastCoords = { x: e.clientX, y: e.clientY }
          this.lastTarget = e.target
          this.updateHover(isLinkModifier(e, os))
        }
        this.onMouseLeave = () => {
          this.lastCoords = null
          this.lastTarget = null
          this.setHovering(false)
        }
        this.onModKey = (e) => {
          if (e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt') {
            this.updateHover(isLinkModifier(e, os))
          }
        }
        this.onBlur = () => {
          this.setHovering(false)
        }
        view.dom.addEventListener('mousemove', this.onMouseMove)
        view.dom.addEventListener('mouseleave', this.onMouseLeave)
        view.dom.addEventListener('keydown', this.onModKey)
        view.dom.addEventListener('blur', this.onBlur)
        // Observe window-level modifier keydown through the single dispatcher
        // listener (ADR 0002 / guard.test.ts) and window keyup/blur directly
        // so hover state updates even when this editor card is not focused.
        this.unregisterWindowKeyDown = registerKeyInterceptor((e) => {
          this.onModKey(e)
          return false
        })
        window.addEventListener('keyup', this.onModKey, true)
        window.addEventListener('blur', this.onBlur)
      }

      private setHovering(next: boolean): void {
        if (this.hovering === next) return
        this.hovering = next
        this.view.contentDOM.classList.toggle('wb-link-hover-mod', next)
      }

      private updateHover(modHeld: boolean): void {
        if (!modHeld || !this.lastCoords) {
          this.setHovering(false)
          return
        }
        if (renderedHtmlAnchorHref(this.lastTarget) !== null) {
          this.setHovering(true)
          return
        }
        const pos = this.view.posAtCoords(this.lastCoords)
        this.setHovering(pos !== null && linkDestAtPos(this.view.state, pos) !== null)
      }

      destroy(): void {
        this.setHovering(false)
        this.unregisterWindowKeyDown()
        window.removeEventListener('keyup', this.onModKey, true)
        window.removeEventListener('blur', this.onBlur)
        this.view.dom.removeEventListener('mousemove', this.onMouseMove)
        this.view.dom.removeEventListener('mouseleave', this.onMouseLeave)
        this.view.dom.removeEventListener('keydown', this.onModKey)
        this.view.dom.removeEventListener('blur', this.onBlur)
      }
    },
  )

  const clickHandler = EditorView.domEventHandlers({
    click(event) {
      // Never let `<a href>` inside rendered inline or block HTML navigate the
      // webview; return `true` so no downstream CM6 click handler re-handles it.
      if (renderedHtmlAnchorHref(event.target) !== null) {
        event.preventDefault()
        return true
      }
      return false
    },
    mousedown(event, view) {
      if (event.button !== 0 || !isLinkModifier(event, os)) return false
      const htmlHref = renderedHtmlAnchorHref(event.target)
      if (htmlHref !== null) {
        event.preventDefault()
        // DOM `getAttribute('href')` is already HTML-decoded, so pass `'autolink'`
        // to avoid double-decoding entities or eating literal backslashes.
        opts.onOpenLink({ rawDest: htmlHref, source: 'autolink' })
        return true
      }
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      if (pos === null) return false
      const hit = linkDestAtPos(view.state, pos)
      if (!hit) return false
      event.preventDefault()
      opts.onOpenLink(hit)
      return true
    },
  })

  return [hoverPlugin, clickHandler]
}
