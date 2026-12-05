// PDF export (ADR 0006 §2.4): inject the export document into a hidden
// print root, wait for fonts/images, call window.print() — the user picks
// "Save as PDF" in the system print panel — and clean up afterwards.
import { buildPdfHtml } from './exportRun'
import type { EditorView } from '@codemirror/view'

const PRINT_TIMEOUT_MS = 8000
const CLEANUP_FALLBACK_MS = 60000

function waitForImages(root: HTMLElement, timeoutMs: number): Promise<void> {
  const imgs = Array.from(root.querySelectorAll('img'))
  const each = imgs.map(
    (img) =>
      new Promise<void>((resolve) => {
        if (img.complete) return resolve()
        const done = () => resolve()
        img.addEventListener('load', done, { once: true })
        img.addEventListener('error', done, { once: true })
      }),
  )
  return Promise.race([
    Promise.all(each).then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ])
}

/** Runs the print flow. Errors propagate to the caller for the status bar. */
export async function printPdf(view: EditorView, docPath: string | null): Promise<void> {
  const { html } = await buildPdfHtml(view, docPath)

  // Extract body content and CSS from the built document.
  const cssMatch = /<style>\n?([\s\S]*?)\n?<\/style>/.exec(html)
  const bodyMatch = /<article class="wb-export">([\s\S]*?)<\/article>/.exec(html)
  const css = cssMatch ? cssMatch[1] : ''
  const body = bodyMatch ? bodyMatch[1] : html

  // @page cannot nest inside @media in all engines — hoist it out (it is
  // print-only anyway, so it is harmless unwrapped).
  let hoist = ''
  const scoped = css.replace(/@page\s*\{[^}]*\}/g, (m) => {
    hoist += m + '\n'
    return ''
  })
  const root = document.createElement('div')
  root.id = 'wb-print-root'
  const style = document.createElement('style')
  // The whole export CSS is scoped inside @media print so it can never
  // affect the app on screen; visibility rules flip only for printing.
  style.textContent =
    '#wb-print-root { display: none; }\n' +
    hoist +
    '@media print {\n' +
    scoped +
    '\n' +
    '  body.wb-printing .wb-app { display: none !important; }\n' +
    '  body.wb-printing #wb-print-root { display: block !important; }\n' +
    '  body.wb-printing #wb-print-root article.wb-export { max-width: none; }\n' +
    '}\n'
  const article = document.createElement('article')
  article.className = 'wb-export'
  // The pipeline already sanitized the document-derived body (before the
  // mermaid splice, so trusted diagram SVGs keep their <style>); do not
  // sanitize again here or the diagrams would lose their styling. CSP is
  // the second line of defense.
  article.innerHTML = body
  root.append(style, article)

  document.body.append(root)
  document.body.classList.add('wb-printing')

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    document.body.classList.remove('wb-printing')
    root.remove()
    window.removeEventListener('afterprint', cleanup)
  }
  window.addEventListener('afterprint', cleanup)
  // Fallback: if afterprint never fires (cancel path on some platforms),
  // clean up after a generous timeout.
  setTimeout(cleanup, CLEANUP_FALLBACK_MS)

  try {
    await document.fonts.ready
    await waitForImages(root, PRINT_TIMEOUT_MS)
  } catch {
    // Fonts/images failing must not block printing.
  }
  window.print()
}
