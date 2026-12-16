// Block HTML renderer (ADR 0013 §2.1–§2.2, ADR 0008, Issue #57): registers the
// `blockHtml` block kind for `HTMLBlock` nodes. Unrevealed allowed HTML blocks
// are replaced by a sanitized widget; clicking (outside `<summary>` and Mod+link)
// or entering with arrow keys reveals raw source plus a debounced live preview.
// Blocks whose filtered content is empty fall back to native raw source lines.
import { WidgetType, type EditorView } from '@codemirror/view'
import { platform } from '../../../platform'
import { t } from '../../../i18n'
import { anyIntersects } from '../eligibility'
import { docPathField } from '../docState'
import { loadEmojiNames, loadedEmojiNames, looksLikeShortcode } from '../emoji'
import { parseStandaloneImgTag } from '../images'
import {
  applyImageWidthLayout,
  closeImageResizeMenuIn,
  wireImageResizeControls,
} from '../imageResize'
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

// Tracks the last non-empty rendered preview HTML per (view, block start) so
// typing inside a revealed HTML block never flickers while the debounced render
// settles, without cross-contaminating separate split cards at identical offsets.
const lastGoodPreviewByView = new WeakMap<EditorView, Map<number, string>>()

function previewCacheFor(view: EditorView): Map<number, string> {
  let map = lastGoodPreviewByView.get(view)
  if (!map) {
    map = new Map<number, string>()
    lastGoodPreviewByView.set(view, map)
  }
  return map
}

function rememberPreview(view: EditorView, lineFrom: number, html: string): void {
  const map = previewCacheFor(view)
  if (map.size >= 100) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(lineFrom, html)
}

// Deduplicate chunk-ready dispatches per view.
const pendingRendererViews = new WeakSet<EditorView>()
const pendingEmojiViews = new WeakSet<EditorView>()
const pendingEmptyItems = new WeakMap<EditorView, { div: HTMLElement; rawLen: number }[]>()

function scheduleEmptyRebuild(view: EditorView, div: HTMLElement, rawLen: number): void {
  const existing = pendingEmptyItems.get(view)
  if (existing) {
    existing.push({ div, rawLen })
    return
  }
  pendingEmptyItems.set(view, [{ div, rawLen }])
  setTimeout(() => {
    const items = pendingEmptyItems.get(view)
    pendingEmptyItems.delete(view)
    if (!items || !view.dom.isConnected) return
    const docLen = view.state.doc.length
    const effects = []
    for (const item of items) {
      if (!item.div.isConnected) continue
      const pos = view.posAtDOM(item.div)
      if (pos < 0) continue
      effects.push(
        blockHtmlReadyEffect.of({
          from: Math.min(pos, docLen),
          to: Math.min(pos + item.rawLen, docLen),
        }),
      )
    }
    if (effects.length > 0) {
      view.dispatch({ effects })
    }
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
  div: HTMLElement,
  raw: string,
  multiBlock: boolean,
  docPath: string | null,
  fallbackLineFrom: number,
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
    const docLen = view.state.doc.length
    const liveEnd = div.isConnected ? view.posAtDOM(div) : -1
    const from =
      liveEnd >= 0 ? Math.max(0, liveEnd - raw.length) : Math.min(fallbackLineFrom, docLen)
    const to = liveEnd >= 0 ? Math.min(liveEnd, docLen) : Math.min(from + raw.length, docLen)
    const keyLineFrom = view.state.doc.lineAt(Math.min(from, docLen)).from
    if (html) rememberPreview(view, keyLineFrom, html)
    else previewCacheFor(view).delete(keyLineFrom)
    view.dispatch({
      effects: blockHtmlReadyEffect.of({ from, to }),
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
      // Dragging the image resize handle must not reveal raw HTML source.
      if (target?.closest?.('.wb-image-resize-handle')) return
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
        schedulePreviewRender(view, div, this.raw, this.multiBlock, this.docPath, this.lineFrom)
        const prior = previewCacheFor(view).get(this.lineFrom)
        if (!prior) {
          div.style.display = 'none'
          return div
        }
        html = prior
      } else if (html) {
        rememberPreview(view, this.lineFrom, html)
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
        // immediately and schedule a rebuild using the widget's live DOM pos
        // so CM restores native raw lines even if edits shifted the block.
        emptyByData.set(this.blockData, docPathKey(this.docPath))
        div.className = 'wb-blockhtml wb-blockhtml-raw'
        div.textContent = this.raw
        div.addEventListener('mousedown', (e) => {
          if (e.button !== 0) return
          e.preventDefault()
          revealAtWidget(view, div)
        })
        scheduleEmptyRebuild(view, div, this.raw.length)
        return div
      }
      rememberPreview(view, this.lineFrom, html)
    }

    // `html` was strictly filtered by `sanitizeForEditorHtml` (ADR 0013 §2.2),
    // with CSP blocking inline scripts as a second line of defense.
    div.innerHTML = html
    // Standalone single `<img>` HTML blocks (including resized Markdown images,
    // ADR 0013 §2.4) get the shared resize handle, right-click preset menu,
    // and standalone caption (ADR 0012 §2.4) before toDOM returns.
    const standaloneImg = parseStandaloneImgTag(this.raw)
    if (standaloneImg && div.childElementCount === 1 && div.firstElementChild?.tagName === 'IMG') {
      const img = div.firstElementChild as HTMLImageElement
      const widthAttr = img.getAttribute('width')
      const wrap = document.createElement('div')
      wrap.className = 'wb-image-wrap wb-image-block wb-blockhtml-img'
      const frame = document.createElement('span')
      frame.className = 'wb-image-frame'
      frame.contentEditable = 'false'
      const handle = document.createElement('span')
      handle.className = 'wb-image-resize-handle'
      handle.setAttribute('aria-label', t('image.resize.handleAria'))
      if (this.preview) handle.style.display = 'none'
      img.classList.add('wb-image')
      div.replaceChild(wrap, img)
      frame.appendChild(img)
      frame.appendChild(handle)
      wrap.appendChild(frame)
      if (standaloneImg.title !== null) {
        const caption = document.createElement('span')
        caption.className = 'wb-image-caption'
        caption.textContent = standaloneImg.title
        wrap.appendChild(caption)
      }
      applyImageWidthLayout(frame, img, widthAttr)
      if (!this.preview) {
        wireImageResizeControls({
          view,
          host: div,
          frame,
          img,
          handle,
          currentWidth: widthAttr,
          isMarkdown: false,
        })
      }
    }
    wireInteractiveElements(div, view, this.preview)
    return div
  }

  destroy(dom: HTMLElement): void {
    closeImageResizeMenuIn(dom)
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
