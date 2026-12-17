// Lazy Mermaid rendering with a bounded cache. The library loads on first
// use (dynamic import — separate Vite chunk); until then a quiet placeholder
// is shown. Unlike KaTeX, mermaid.render is inherently async, so widgets
// swap SVG into their DOM after insertion and call requestMeasure — the
// sanctioned pattern for async widgets (ADR 0008). Parse errors never throw:
// they render the message in --code-invalid. Mermaid 12 removes its temp
// render element itself in the success path but leaks `#d<id>` elements into
// document.body on parse errors — we sweep those after every render.
const CACHE_LIMIT = 100
const cache = new Map<string, string>() // src → svg

interface MermaidApi {
  initialize(config: Record<string, unknown>): void
  render(id: string, src: string): Promise<{ svg: string }>
  parse(src: string): Promise<unknown>
}

let mermaidPromise: Promise<MermaidApi> | null = null
let readyFired = false
const readyCallbacks: (() => void)[] = []

function palette(): Record<string, string> {
  const cs = getComputedStyle(document.documentElement)
  const v = (name: string) => cs.getPropertyValue(name).trim()
  return {
    ink: v('--ink') || '#2e2923',
    inkSoft: v('--ink-soft') || '#6f6558',
    ink3: v('--ink-3') || '#696154',
    inkFaint: v('--ink-faint') || '#857865',
    paper: v('--paper') || '#f3efe7',
    paperRaised: v('--paper-raised') || '#faf7f0',
    surface2: v('--surface-2') || '#f7f3ec',
    accent: v('--accent') || '#934c22',
    rule: v('--rule') || '#ddd3c2',
    line2: v('--line-2') || '#d3cbbc',
    chromeFont: v('--chrome-font') || 'system-ui',
  }
}

let currentApi: MermaidApi | null = null

function initWithPalette(api: MermaidApi): void {
  const pal = palette()
  const isDark = document.documentElement.dataset.theme === 'dark'
  api.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    themeVariables: {
      darkMode: isDark,
      background: pal.paperRaised,
      fontFamily: pal.chromeFont,
      primaryColor: pal.paperRaised,
      primaryTextColor: pal.ink,
      primaryBorderColor: pal.ink3,
      lineColor: pal.inkSoft,
      secondaryColor: pal.surface2,
      secondaryTextColor: pal.ink,
      secondaryBorderColor: pal.line2,
      tertiaryColor: pal.paper,
      tertiaryTextColor: pal.ink,
      tertiaryBorderColor: pal.rule,
      textColor: pal.ink,
      titleColor: pal.ink,
      defaultLinkColor: pal.inkSoft,
      mainBkg: pal.paperRaised,
      nodeBorder: pal.ink3,
      nodeTextColor: pal.ink,
      clusterBkg: pal.paper,
      clusterBorder: pal.line2,
      edgeLabelBackground: pal.paperRaised,
      labelBackground: pal.paperRaised,
      actorBkg: pal.paperRaised,
      actorBorder: pal.ink3,
      actorTextColor: pal.ink,
      actorLineColor: pal.inkSoft,
      signalColor: pal.inkSoft,
      signalTextColor: pal.ink,
      labelBoxBkgColor: pal.paperRaised,
      labelBoxBorderColor: pal.ink3,
      labelTextColor: pal.ink,
      loopTextColor: pal.ink,
      noteBkgColor: pal.surface2,
      noteBorderColor: pal.line2,
      noteTextColor: pal.ink,
      activationBkgColor: pal.surface2,
      activationBorderColor: pal.ink3,
      sequenceNumberColor: pal.paperRaised,
      classText: pal.ink,
    },
  })
}

function loadMermaid(): Promise<MermaidApi> {
  if (mermaidPromise) return mermaidPromise
  const p = import('mermaid').then((m) => m.default as unknown as MermaidApi)
  mermaidPromise = p
  p.then((api) => {
    currentApi = api
    initWithPalette(api)
    if (!readyFired) {
      readyFired = true
      for (const cb of readyCallbacks.splice(0)) cb()
    }
  })
  return p
}

/** Theme change (7b): re-initialize with the fresh CSS-variable palette,
 * clear the SVG cache, and broadcast so visible diagrams re-render. The
 * cache key stays the diagram source — staleness is avoided precisely by
 * clearing here. */
export function reinitializeMermaidTheme(): void {
  if (!currentApi) return // never loaded — first load picks up the palette
  cache.clear()
  initWithPalette(currentApi)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('wb-mermaid-theme'))
  }
}

/** Registers a one-shot callback fired when mermaid first becomes ready. */
export function onMermaidReady(cb: () => void): void {
  if (readyFired) cb()
  else readyCallbacks.push(cb)
}

export function mermaidLoaded(): boolean {
  return readyFired
}

/** Test-visible cache lookup. */
export function cachedMermaidSvg(src: string): string | undefined {
  return cache.get(src)
}

function cachePut(src: string, svg: string): void {
  if (cache.size >= CACHE_LIMIT) {
    const first = cache.keys().next()
    if (!first.done) cache.delete(first.value)
  }
  cache.set(src, svg)
}

/** Mermaid parse errors leak temp `#d<id>` nodes into body — remove them.
 * Safe because the app never attaches bare divs as direct body children. */
function sweepStrays(): void {
  for (const el of Array.from(document.body.children)) {
    if (el instanceof HTMLDivElement && /^d[\w-]+$/.test(el.id)) el.remove()
  }
}

export interface MermaidRenderResult {
  ok: boolean
  svg?: string
  error?: string
}

let renderCounter = 0

// Renders are serialized: concurrent mermaid.render calls share the body
// temp-element namespace, and sweeping one render's strays would yank the
// temp div of another still in flight (observed as 'x.firstChild' null).
let queue: Promise<unknown> = Promise.resolve()

/**
 * Renders mermaid source, resolving with the SVG or the error message.
 * Never rejects. Cached by source text (bounded FIFO).
 */
export async function renderMermaid(src: string): Promise<MermaidRenderResult> {
  const hit = cache.get(src)
  if (hit !== undefined) return { ok: true, svg: hit }
  const run = queue.then(async (): Promise<MermaidRenderResult> => {
    const hit2 = cache.get(src)
    if (hit2 !== undefined) return { ok: true, svg: hit2 }
    try {
      const api = await loadMermaid()
      const id = `wbmm${++renderCounter}`
      const { svg } = await api.render(id, src)
      cachePut(src, svg)
      return { ok: true, svg }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      sweepStrays()
    }
  })
  queue = run.catch(() => undefined)
  return run
}

/**
 * Pure debounce: returns a wrapped function that delays invocation until
 * `ms` after the last call. `flush` runs a pending invocation immediately.
 */
export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  ms: number,
): { (...args: A): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  const wrapped = (...args: A) => {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      fn(...args)
    }, ms)
  }
  wrapped.cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  return wrapped
}
