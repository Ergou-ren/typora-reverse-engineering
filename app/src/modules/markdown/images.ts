// Pure image destination resolution: markdown URL text → what to do with it.

export type ImageSrc =
  /** Decoded POSIX filesystem path (spaces preserved raw for Rust file reads;
   * callers building a URL — e.g. `platform.localImageUrl` or HTML export's
   * `escapeUrl` — apply URL encoding at the URL boundary). */
  | { kind: 'local'; path: string }
  /** Ready-to-use `https://` URL with raw spaces percent-encoded as `%20`. */
  | { kind: 'remote'; url: string }
  | { kind: 'unresolved'; reason: string }

function normalizePosix(path: string): string {
  const parts = path.split('/')
  const out: string[] = []
  for (const p of parts) {
    if (p === '.' || p === '') {
      if (p === '' && out.length === 0) out.push('')
      continue
    }
    if (p === '..') {
      if (out.length > 1 || (out.length === 1 && out[0] !== '')) out.pop()
      else if (out.length === 0) out.push('..')
      continue
    }
    out.push(p)
  }
  const joined = out.join('/')
  return joined === '' ? '/' : joined
}

/**
 * Resolves an image destination against the document path.
 * - `<angle bracketed>` destinations are unwrapped first
 * - https:// loads remotely; http:// is rejected (never loaded)
 * - file:// and absolute POSIX paths are local
 * - percent-encoding is decoded for local paths
 * - relative paths resolve against the document's directory; untitled
 *   documents can't resolve them
 */
export function resolveImageSrc(dest: string, docPath: string | null): ImageSrc {
  let d = dest.trim()
  if (d.startsWith('<') && d.endsWith('>') && d.length >= 2) {
    d = d.slice(1, -1)
  }
  if (/^https:\/\//i.test(d)) return { kind: 'remote', url: d.replace(/ /g, '%20') }
  if (/^http:\/\//i.test(d)) return { kind: 'unresolved', reason: 'plain http is not loaded' }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(d) && !/^file:\/\//i.test(d)) {
    return { kind: 'unresolved', reason: 'unsupported URL scheme' }
  }
  if (/^file:\/\//i.test(d)) {
    d = d.replace(/^file:\/\/localhost/i, '/').replace(/^file:\/\//i, '/')
  }
  let decoded = d
  try {
    decoded = decodeURIComponent(d)
  } catch {
    return { kind: 'unresolved', reason: 'bad percent encoding' }
  }
  if (decoded.startsWith('/')) return { kind: 'local', path: normalizePosix(decoded) }
  if (!docPath) return { kind: 'unresolved', reason: 'document is untitled' }
  const slash = docPath.lastIndexOf('/')
  const dir = slash >= 0 ? docPath.slice(0, slash) : '/'
  return { kind: 'local', path: normalizePosix(`${dir}/${decoded}`) }
}

// ---- Pure image caption & resize metadata helpers (Issue #61, ADR 0012/0013) ----

export interface ParsedHtmlImg {
  src: string
  alt: string
  title: string | null
  width: string | null
}

const ASCII_PUNCT_ESCAPE_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
}

/** Decodes common HTML character references (named, decimal, and hex). */
export function decodeBasicHtmlEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code === 0 || code > 0x10ffff) return '\ufffd'
      try {
        return String.fromCodePoint(code)
      } catch {
        return '\ufffd'
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? full
  })
}

/** Decodes CommonMark backslash escapes and HTML entities in a title string. */
export function decodeMarkdownTitle(inner: string): string {
  return decodeBasicHtmlEntities(inner.replace(ASCII_PUNCT_ESCAPE_RE, '$1'))
}

/** Parses a Markdown `LinkTitle` token (`"..."`, `'...'`, or `(...)`) into plain text. */
export function parseMarkdownTitle(rawTitle: string): string {
  const inner = rawTitle.length >= 2 ? rawTitle.slice(1, -1) : rawTitle
  return decodeMarkdownTitle(inner)
}

/** Unwraps optional `<angle brackets>` around a Markdown image destination. */
export function unwrapAngleDest(rawDest: string): string {
  const trimmed = rawDest.trim()
  if (trimmed.startsWith('<') && trimmed.endsWith('>') && trimmed.length >= 2) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/** Escapes special HTML attribute characters for double-quoted output. */
export function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Parses a raw HTML snippet iff it consists of a single standalone `<img ...>`
 * tag (optional surrounding whitespace, no other tags or text). Returns null
 * if it is not a single `<img>` tag or lacks a non-empty `src` attribute.
 */
export function parseStandaloneImgTag(raw: string): ParsedHtmlImg | null {
  const s = raw.trim()
  if (!s.startsWith('<') || !s.endsWith('>')) return null
  if (!/^<img(?=[\s/>])/i.test(s)) return null

  const len = s.length
  let i = 4 // right after `<img`
  const attrs = new Map<string, string>()

  while (i < len) {
    while (i < len && /\s/.test(s[i])) i++
    if (i >= len) return null
    if (s[i] === '>') {
      // Must be the very last character — reject trailing text or second tag.
      if (i !== len - 1) return null
      break
    }
    if (s[i] === '/' && i + 1 < len && s[i + 1] === '>') {
      if (i + 1 !== len - 1) return null
      break
    }

    const nameStart = i
    while (i < len && !/[\s=/>"']/.test(s[i])) i++
    if (i === nameStart) return null
    const name = s.slice(nameStart, i).toLowerCase()

    while (i < len && /\s/.test(s[i])) i++
    let value = ''
    if (i < len && s[i] === '=') {
      i++
      while (i < len && /\s/.test(s[i])) i++
      if (i >= len) return null
      const q = s[i]
      if (q === '"' || q === "'") {
        i++
        const valStart = i
        const close = s.indexOf(q, i)
        if (close < 0) return null
        value = decodeBasicHtmlEntities(s.slice(valStart, close))
        i = close + 1
      } else {
        const valStart = i
        while (i < len && !/[\s>]/.test(s[i])) i++
        value = decodeBasicHtmlEntities(s.slice(valStart, i))
      }
    }
    if (!attrs.has(name)) attrs.set(name, value)
  }

  const src = attrs.get('src') ?? ''
  if (!src.trim()) return null
  const alt = attrs.get('alt') ?? ''
  const titleAttr = attrs.get('title')
  const title = titleAttr !== undefined && titleAttr !== '' ? titleAttr : null
  const widthAttr = attrs.get('width')?.trim()
  const width = widthAttr ? widthAttr : null
  return { src, alt, title, width }
}

/**
 * Formats an image as canonical ADR 0013 §2.4 resized HTML:
 * `<img src="src" alt="alt" title="title" width="N">` (or `width="50%"`).
 * Omits `height` so aspect ratio is always preserved; omits empty `alt`/`title`.
 */
export function formatResizedHtmlImg(
  info: { src: string; alt: string; title: string | null },
  widthAttr: string,
): string {
  const parts = [`<img src="${escapeHtmlAttr(info.src)}"`]
  if (info.alt !== '') parts.push(`alt="${escapeHtmlAttr(info.alt)}"`)
  if (info.title !== null && info.title !== '') parts.push(`title="${escapeHtmlAttr(info.title)}"`)
  parts.push(`width="${escapeHtmlAttr(widthAttr)}"`)
  return `${parts.join(' ')}>`
}

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * Formats an image back into standard Markdown `![alt](src "title")`
 * (ADR 0013 §2.4 "原始大小"). Wraps destinations containing whitespace or
 * parentheses in `<...>` (ADR 0012 §2.4).
 */
export function formatOriginalMarkdownImg(info: {
  src: string
  alt: string
  title: string | null
}): string {
  const escapedAlt = info.alt.replace(/([[\]])/g, '\\$1')
  const needsAngles = info.src === '' || /[\s()<>]/.test(info.src) || hasControlChar(info.src)
  const dest = needsAngles ? `<${info.src.replace(/</g, '%3C').replace(/>/g, '%3E')}>` : info.src
  const titlePart =
    info.title !== null && info.title !== ''
      ? ` "${info.title.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
      : ''
  return `![${escapedAlt}](${dest}${titlePart})`
}
