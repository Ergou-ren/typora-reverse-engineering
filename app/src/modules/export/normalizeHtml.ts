// HTML normalizer for spec conformance testing (not part of the runtime).
// Both expected and actual HTML go through the same normalization, so
// systematic artifacts cancel out; what remains must be a real difference:
//   - attribute order is sorted
//   - entities in text and attribute values are decoded
//   - void element forms unified (<br> vs <br />)
//   - whitespace between tags is dropped when it contains a newline
//     (block-level formatting whitespace), single spaces kept
import { decodeHTML } from 'entities'

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'wbr'])

export function normalizeHtml(html: string): string {
  const out: string[] = []
  let i = 0
  let textBuf = ''
  const flushText = () => {
    if (textBuf.length === 0) return
    out.push('T:' + decodeHTML(textBuf))
    textBuf = ''
  }
  while (i < html.length) {
    if (html[i] === '<') {
      const gt = html.indexOf('>', i)
      if (gt < 0) {
        textBuf += html.slice(i)
        break
      }
      // Comments are dropped.
      if (html.startsWith('<!--', i)) {
        const end = html.indexOf('-->', i)
        if (end < 0) break
        i = end + 3
        continue
      }
      flushText()
      const raw = html.slice(i + 1, gt)
      const closing = raw.startsWith('/')
      const selfClose = raw.endsWith('/')
      const body = raw.replace(/^\//, '').replace(/\/$/, '')
      const nameM = /^\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(body)
      const name = nameM ? nameM[1].toLowerCase() : ''
      if (closing) {
        out.push('</' + name + '>')
      } else {
        // Parse attributes.
        const attrs: string[] = []
        const attrRe = /([a-zA-Z_:][a-zA-Z0-9_:.-]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
        const attrSrc = body.slice(nameM ? nameM[0].length : 0)
        let m
        while ((m = attrRe.exec(attrSrc))) {
          const aname = m[1].toLowerCase()
          const val = m[2] === undefined ? '' : (m[3] ?? m[4] ?? m[5] ?? '')
          attrs.push(aname + '=' + JSON.stringify(decodeHTML(val)))
        }
        attrs.sort()
        const sc = selfClose || VOID.has(name)
        out.push('<' + name + (attrs.length ? ' ' + attrs.join(' ') : '') + (sc ? '/>' : '>'))
      }
      i = gt + 1
    } else {
      textBuf += html[i]
      i++
    }
  }
  flushText()
  // Re-tokenize with tag context: whitespace inside pre/textarea/script/
  // style is significant and never dropped.
  const tokens = out.join('\0').split('\0')
  const kept: string[] = []
  const stack: string[] = []
  const inVerbatim = () =>
    stack.some((t) => t === 'pre' || t === 'textarea' || t === 'script' || t === 'style')
  for (const tok of tokens) {
    if (tok.startsWith('T:')) {
      const body = tok.slice(2)
      const blankWithNewline = /^[ \t]*\n[ \t\n]*$/.test(body) || /^[ \t\n]*\n[ \t]*$/.test(body)
      if (!(blankWithNewline && !inVerbatim())) kept.push(tok)
      continue
    }
    const tagM = /^<\/?([a-z0-9-]+)/.exec(tok)
    if (tagM) {
      if (tok.startsWith('</')) {
        const idx = stack.lastIndexOf(tagM[1])
        if (idx >= 0) stack.splice(idx, 1)
      } else if (!tok.endsWith('/>')) {
        stack.push(tagM[1])
      }
    }
    kept.push(tok)
  }
  return kept.join('\0').replace(/^\0+|\0+$/g, '')
}
