// Lazy KaTeX rendering with a bounded cache. The katex library and its CSS
// load on first use (dynamic import — separate Vite chunk); until then raw
// TeX is shown styled as code. `throwOnError: false` renders KaTeX's own
// error output for invalid input. When loading finishes, `onReady` fires so
// the editor can dispatch a rebuild effect.
const CACHE_LIMIT = 500
const cache = new Map<string, string>() // key: `${displayMode}:${tex}` → html

interface Katex {
  renderToString(
    tex: string,
    options?: { throwOnError?: boolean; displayMode?: boolean; errorColor?: string },
  ): string
}

let katexPromise: Promise<Katex> | null = null
let katexModule: Katex | null = null
let readyFired = false
const readyCallbacks: (() => void)[] = []

function loadKatex(): Promise<Katex> {
  if (katexPromise) return katexPromise
  {
    const p = Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(
      ([k]) => k.default,
    )
    katexPromise = p
    p.then((k) => {
      katexModule = k
      if (!readyFired) {
        readyFired = true
        for (const cb of readyCallbacks.splice(0)) cb()
      }
    })
  }
  return katexPromise
}

/** Registers a one-shot callback fired when KaTeX first becomes ready. */
export function onKatexReady(cb: () => void): void {
  if (readyFired) cb()
  else readyCallbacks.push(cb)
}

export function katexLoaded(): boolean {
  return readyFired
}

function renderHtml(katex: Katex, tex: string, displayMode: boolean): string {
  const key = `${displayMode ? 1 : 0}:${tex}`
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const html = katex.renderToString(tex, {
    throwOnError: false,
    displayMode,
    errorColor: 'var(--code-invalid)',
  })
  if (cache.size >= CACHE_LIMIT) {
    // FIFO eviction: Map iterates in insertion order.
    const first = cache.keys().next()
    if (!first.done) cache.delete(first.value)
  }
  cache.set(key, html)
  return html
}

/**
 * Renders `tex` into `el` — synchronously when KaTeX is already loaded,
 * otherwise as raw TeX (the mathRenderReady effect rebuilds decorations when
 * loading finishes, recreating the widgets with the rendered form). Never
 * mutates the element after insertion: CM observes childList mutations
 * inside widgets and can misread them as document edits (see ImageWidget).
 */
export function renderMathInto(
  el: HTMLElement,
  tex: string,
  displayMode: boolean,
  requestMeasure: () => void,
): void {
  void requestMeasure // height changes relayout through the rebuild effect
  if (katexModule) {
    const span = document.createElement('span')
    span.innerHTML = renderHtml(katexModule, tex, displayMode)
    el.appendChild(span)
    return
  }
  el.textContent = tex
  el.classList.add('wb-math-raw')
  void loadKatex()
}

/** Synchronous renderToString when KaTeX is already loaded; null otherwise.
 * Used by table-cell rendering, which re-renders on every blur anyway. */
export function mathToString(tex: string, displayMode: boolean): string | null {
  if (!katexModule) return null
  return renderHtml(katexModule, tex, displayMode)
}
