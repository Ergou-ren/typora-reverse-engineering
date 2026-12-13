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
