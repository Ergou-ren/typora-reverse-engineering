// Block HTML renderer (ADR 0013 §2.1–§2.2, ADR 0008, Issue #57): registers the
// `blockHtml` block kind for `HTMLBlock` nodes. Unrevealed allowed HTML blocks
// are replaced by a sanitized widget; clicking (outside `<summary>` and Mod+link)
// or entering with arrow keys reveals raw source plus a debounced live preview.
// Blocks whose filtered content is empty fall back to native raw source lines.
import { WidgetType, type EditorView } from '@codemirror/view'
import { platform } from '../../../platform'
import { anyIntersects } from '../eligibility'
import { docPathField } from '../docState'
import { loadEmojiNames, loadedEmojiNames, looksLikeShortcode } from '../emoji'
import { blockHtmlReadyEffect } from './field'
import { registerBlockRenderer } from './registry'
import {
  loadBlockHtmlRenderer,
  loadedBlockHtmlRenderer,
  matchBlockHtmlNode,
} from './blockHtmlMatch'

// Stable reference so `renderBlockHtml`'s LRU cache hits across rebuilds.
const resolveLocalImageUrl = (path: string): string | null => platform.localImageUrl(path)

// Tracks `block.data` objects that rendered visibly empty for a given `docPath`
// key so `shouldReplace` runs in O(1) with zero string allocation per keystroke
// on 10MB documents. Editing a block creates a fresh `block.data` object, and
// changing `docPath` changes the key — both invalidate automatically.
const emptyByData = new WeakMap<Record<string, unknown>, string>()

function docPathKey(docPath: string | null): string {
  return docPath ?? '\0untitled'
}

// Tracks the last non-empty rendered preview HTML per block start position so
// typing inside a revealed HTML block never flickers while the debounced render
// settles (same pattern as `mermaid.ts`).
const lastGoodPreview = new Map<number, string>()

function rememberPreview(lineFrom: number, html: string): void {
  if (lastGoodPreview.size >= 100) {
    const oldest = lastGoodPreview.keys().next().value
    if (oldest !== undefined) lastGoodPreview.delete(oldest)
  }
  lastGoodPreview.set(lineFrom, html)
}

// Deduplicate chunk-ready dispatches per view.
const pendingRendererViews = new WeakSet<EditorView>()
const pendingEmojiViews = new WeakSet<EditorView>()
const pendingEmptySpans = new WeakMap<EditorView, { from: number; to: number }[]>()

function scheduleEmptyRebuild(view: EditorView, span: { from: number; to: number }): void {
  const existing = pendingEmptySpans.get(view)
  if (existing) {
    existing.push(span)
    return
  }
  pendingEmptySpans.set(view, [span])
  setTimeout(() => {
    const spans = pendingEmptySpans.get(view)
    pendingEmptySpans.delete(view)
    if (!spans || !view.dom.isConnected) return
    const docLen = view.state.doc.length
    view.dispatch({
      effects: spans.map((s) =>
        blockHtmlReadyEffect.of({
          from: Math.min(s.from, docLen),
          to: Math.min(s.to, docLen),
        }),
      ),
    })
  }, 0)
}

function requestRendererLoad(view: EditorView): void {
  if (pendingRendererViews.has(view)) return
  pendingRendererViews.add(view)
  void loadBlockHtmlRenderer().then((mod) => {
    pendingRendererViews.delete(view)
    if (!mod || !view.dom.isConnected) return
    setTimeout(() => {
      if (view.dom.isConnected) {
        view.dispatch({ effects: blockHtmlReadyEffect.of(undefined) })
      }
    }, 0)
  })
}

function requestEmojiLoad(view: EditorView): void {
  if (pendingEmojiViews.has(view)) return
  pendingEmojiViews.add(view)
  void loadEmojiNames().then((names) => {
    pendingEmojiViews.delete(view)
    if (!names || !view.dom.isConnected) return
    setTimeout(() => {
      if (view.dom.isConnected) {
        view.dispatch({ effects: blockHtmlReadyEffect.of(undefined) })
      }
    }, 0)
  })
}

// Debounced per-view preview timer so typing inside a revealed HTML block does
// not run DOMPurify synchronously on every keystroke.
const previewTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>()

function schedulePreviewRender(
  view: EditorView,
  raw: string,
  multiBlock: boolean,
  docPath: string | null,
  lineFrom: number,
): void {
  const existing = previewTimers.get(view)
  if (existing !== undefined) clearTimeout(existing)
  const timer = setTimeout(() => {
    previewTimers.delete(view)
    if (!view.dom.isConnected) return
    const mod = loadedBlockHtmlRenderer()
    if (!mod) return
    const html = mod.renderBlockHtml(
      raw,
      multiBlock,
      docPath,
      resolveLocalImageUrl,
      loadedEmojiNames(),
    )
    if (html) rememberPreview(lineFrom, html)
    else lastGoodPreview.delete(lineFrom)
    const clamped = Math.min(lineFrom, view.state.doc.length)
    view.dispatch({
      effects: blockHtmlReadyEffect.of({
        from: clamped,
        to: Math.min(clamped + raw.length, view.state.doc.length),
      }),
    })
  }, 150)
  previewTimers.set(view, timer)
}

function revealAtWidget(view: EditorView, div: HTMLElement): void {
  const pos = view.posAtDOM(div)
  if (pos < 0) return
  const line = view.state.doc.lineAt(Math.min(pos, view.state.doc.length))
  const indent = line.text.length - line.text.trimStart().length
  const target = Math.min(line.from + indent, view.state.doc.length)
  view.dispatch({ selection: { anchor: target } })
  view.focus()
}

function wireInteractiveElements(div: HTMLElement, view: EditorView, preview: boolean): void {
  // Never let `<a href>` inside rendered block HTML trigger native webview
  // navigation (neither plain click nor Mod+click; Mod+click is opened by
  // `links.ts` on mousedown).
  div.addEventListener('click', (e) => {
    if ((e.target as Element | null)?.closest?.('a[href]')) {
      e.preventDefault()
    }
  })

  // Notify CM6 when `<details>` expands/collapses so heights stay accurate
  // without scroll jumps (ADR 0008 §2.5).
  for (const details of Array.from(div.querySelectorAll('details'))) {
    details.addEventListener('toggle', () => view.requestMeasure())
  }

  // Re-measure when images finish loading (never mutate childList after toDOM).
  for (const img of Array.from(div.querySelectorAll('img'))) {
    img.loading = 'lazy'
    img.addEventListener('load', () => view.requestMeasure())
  }

  if (!preview) {
    div.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return
      const target = e.target as Element | null
      // Mod+click on `<a href>` is handled by `links.ts` — do not reveal.
      if (target?.closest?.('a[href]') && (e.metaKey || e.ctrlKey)) return
      // Clicking `<summary>` (or a closed summary-less `<details>`) toggles
      // `<details>` open/closed instead of revealing raw source (Issue #57).
      if (target?.closest?.('summary')) return
      const details = target?.closest?.('details')
      if (details && !details.open && !details.querySelector(':scope > summary')) return
      e.preventDefault()
      revealAtWidget(view, div)
    })
  }
}

class BlockHtmlWidget extends WidgetType {
  constructor(
    readonly raw: string,
    readonly multiBlock: boolean,
    readonly docPath: string | null,
    readonly preview: boolean,
    readonly rendererReady: boolean,
    readonly emojiReady: boolean,
    readonly cachedPreviewReady: boolean,
    readonly lineFrom: number,
    readonly blockData: Record<string, unknown>,
  ) {
    super()
  }

  eq(other: BlockHtmlWidget): boolean {
    return (
      other instanceof BlockHtmlWidget &&
      other.raw === this.raw &&
      other.multiBlock === this.multiBlock &&
      other.docPath === this.docPath &&
      other.preview === this.preview &&
      other.rendererReady === this.rendererReady &&
      other.emojiReady === this.emojiReady &&
      other.cachedPreviewReady === this.cachedPreviewReady
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const div = document.createElement('div')
    const baseClass = this.preview ? 'wb-blockhtml wb-blockhtml-preview' : 'wb-blockhtml'
    div.className = baseClass

    const mod = loadedBlockHtmlRenderer()
    if (!mod) {
      if (!this.preview) {
        div.className = 'wb-blockhtml wb-blockhtml-raw'
        div.textContent = this.raw
        div.addEventListener('mousedown', (e) => {
          if (e.button !== 0) return
          e.preventDefault()
          revealAtWidget(view, div)
        })
      } else {
        div.style.display = 'none'
      }
      requestRendererLoad(view)
      return div
    }

    const emojiNames = loadedEmojiNames()
    if (this.multiBlock && !emojiNames && looksLikeShortcode(this.raw)) {
      requestEmojiLoad(view)
    }

    let html: string | undefined
    if (this.preview) {
      html = mod.cachedBlockHtml(
        this.raw,
        this.multiBlock,
        this.docPath,
        resolveLocalImageUrl,
        emojiNames,
      )
      if (html === undefined) {
        schedulePreviewRender(view, this.raw, this.multiBlock, this.docPath, this.lineFrom)
        const prior = lastGoodPreview.get(this.lineFrom)
        if (!prior) {
          div.style.display = 'none'
          return div
        }
        html = prior
      } else if (html) {
        rememberPreview(this.lineFrom, html)
      } else {
        div.style.display = 'none'
        return div
      }
    } else {
      html = mod.renderBlockHtml(
        this.raw,
        this.multiBlock,
        this.docPath,
        resolveLocalImageUrl,
        emojiNames,
      )
      if (!html) {
        // Filtered content is visibly empty (ADR 0013 §2.1): show raw source
        // immediately and schedule a rebuild so CM restores native raw lines.
        emptyByData.set(this.blockData, docPathKey(this.docPath))
        div.className = 'wb-blockhtml wb-blockhtml-raw'
        div.textContent = this.raw
        div.addEventListener('mousedown', (e) => {
          if (e.button !== 0) return
          e.preventDefault()
          revealAtWidget(view, div)
        })
        scheduleEmptyRebuild(view, {
          from: this.lineFrom,
          to: this.lineFrom + this.raw.length,
        })
        return div
      }
      rememberPreview(this.lineFrom, html)
    }

    // `html` was strictly filtered by `sanitizeForEditorHtml` (ADR 0013 §2.2),
    // with CSP blocking inline scripts as a second line of defense.
    div.innerHTML = html
    wireInteractiveElements(div, view, this.preview)
    return div
  }

  ignoreEvent(event: Event): boolean {
    const target = event.target as Element | null
    if (target?.closest?.('a[href]')) {
      if (event.type === 'click') return false
      if (event.type === 'mousedown') {
        const me = event as MouseEvent
        if (me.metaKey || me.ctrlKey) return false
      }
    }
    return true
  }
}

registerBlockRenderer({
  kind: 'blockHtml',
  nodeName: 'HTMLBlock',
  matchNode(state, node) {
    return matchBlockHtmlNode(state, node)
  },
  extract(state, from, to) {
    return { raw: state.doc.sliceString(from, to), multiBlock: false }
  },
  contentStart(_state, block) {
    return block.from
  },
  shouldReplace(state, block) {
    const docPath = state.field(docPathField, false) ?? null
    return emptyByData.get(block.data) !== docPathKey(docPath)
  },
  reveal(sel, block) {
    return anyIntersects(sel, { from: block.lineFrom, to: block.lineTo })
  },
  render(state, block) {
    const docPath = state.field(docPathField, false) ?? null
    const raw = (block.data.raw as string) ?? ''
    const multiBlock = Boolean(block.data.multiBlock)
    return new BlockHtmlWidget(
      raw,
      multiBlock,
      docPath,
      false,
      loadedBlockHtmlRenderer() !== null,
      multiBlock ? loadedEmojiNames() !== null : true,
      true,
      block.lineFrom,
      block.data,
    )
  },
  preview(state, block) {
    const docPath = state.field(docPathField, false) ?? null
    if (emptyByData.get(block.data) === docPathKey(docPath)) return null
    const raw = (block.data.raw as string) ?? ''
    const multiBlock = Boolean(block.data.multiBlock)
    const mod = loadedBlockHtmlRenderer()
    const emojiNames = loadedEmojiNames()
    const cached = mod
      ? mod.cachedBlockHtml(raw, multiBlock, docPath, resolveLocalImageUrl, emojiNames)
      : undefined
    // If already known to sanitize empty, omit the preview widget entirely.
    if (cached === '') return null
    return new BlockHtmlWidget(
      raw,
      multiBlock,
      docPath,
      true,
      mod !== null,
      multiBlock ? emojiNames !== null : true,
      cached !== undefined,
      block.lineFrom,
      block.data,
    )
  },
})
