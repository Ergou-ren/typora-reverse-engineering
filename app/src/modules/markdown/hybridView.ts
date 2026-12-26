// ViewPlugin wrapping computeHybridDecorations: processes only visible ranges
// and maps (rather than rebuilds) decorations during IME composition.
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view'
import { RangeSetBuilder } from '@codemirror/state'
import { computeHybridDecorations, toggleTaskAt, type WidgetDescriptor } from './hybrid'
import { docPathField, sendToTerminalFacet } from './docState'
import { blockComposition, blockField, blockReplacedRanges } from './blocks/field'
import { renderMathInto, katexLoaded } from './mathrender'
import { loadEmojiNames, loadedEmojiNames } from './emoji'
import { loadInlineHtmlRenderer, loadedInlineHtmlRenderer } from './inlineHtml'
import { platform } from '../../platform'
import { getLocale, onLocaleChange, t } from '../../i18n'
import { getWorkspaceFiles } from '../../shell/workspaceFiles'
import { getUi, subscribeUi } from '../../shell/uiStore'
import { createWikiLinkLookup, type WikiLinkLookup } from './wikilink'
import { createDomIcon } from '../../ui/domIcons'
import {
  closeActiveLanguagePicker,
  closeLanguagePickerIn,
  extractFencedCodeContent,
  fenceLanguageToken,
  openLanguagePicker,
  rewriteFenceLanguage,
} from './codeBlock'
import {
  applyImageWidthLayout,
  closeActiveImageResizeMenu,
  closeImageResizeMenuIn,
  wireImageResizeControls,
} from './imageResize'
import type { EditorState } from '@codemirror/state'

class BulletWidget extends WidgetType {
  eq(other: BulletWidget): boolean {
    return other instanceof BulletWidget
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wb-bullet'
    span.textContent = '•'
    return span
  }
  ignoreEvent(): boolean {
    return true
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  // `eq` compares only `checked` on purpose: the DOM is reused across
  // position-shifting edits above the checkbox, so the click handler must
  // never capture a position — it re-resolves it via `view.posAtDOM` instead.
  eq(other: CheckboxWidget): boolean {
    return other instanceof CheckboxWidget && other.checked === this.checked
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'wb-checkbox'
    box.checked = this.checked
    box.tabIndex = -1
    if (view.state.readOnly) {
      box.disabled = true
      return box
    }
    box.addEventListener('mousedown', (e) => {
      e.preventDefault() // don't move the caret
      if (view.state.readOnly) return
      const pos = view.posAtDOM(box)
      const change = toggleTaskAt(view.state.doc, pos)
      if (!change) return
      view.dispatch({ changes: change, userEvent: 'input.toggle' })
    })
    return box
  }
  // mousedown must be ignored by CM itself (our own DOM listener still
  // fires): otherwise CM also positions the caret into the line, which
  // reveals the raw marker and defeats the toggle.
  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown'
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly alt: string,
    readonly title: string | null,
    readonly url: string | null,
    readonly unresolved: string | null,
    readonly block: boolean,
    readonly standalone: boolean,
    readonly locale: string,
  ) {
    super()
  }
  eq(other: ImageWidget): boolean {
    return (
      other instanceof ImageWidget &&
      other.alt === this.alt &&
      other.title === this.title &&
      other.url === this.url &&
      other.unresolved === this.unresolved &&
      other.block === this.block &&
      other.standalone === this.standalone &&
      other.locale === this.locale
    )
  }
  toDOM(view: EditorView): HTMLElement {
    if (this.url === null) {
      const span = document.createElement('span')
      span.className = 'wb-image-broken'
      span.append(
        createDomIcon('image-off', { size: 14 }),
        document.createTextNode(
          `${this.alt || 'image'}${this.unresolved ? ` — ${this.unresolved}` : ''}`,
        ),
      )
      return span
    }
    // The wrapper always contains the image frame, fallback placeholder, and
    // optional caption; the error handler only toggles display styles. Never
    // insert or remove nodes after toDOM returns — CM6 observes childList
    // mutations inside the widget and would re-read them as document edits.
    const wrap = document.createElement(this.block ? 'div' : 'span')
    wrap.className = this.block ? 'wb-image-wrap wb-image-block' : 'wb-image-wrap'
    const frame = document.createElement('span')
    frame.className = 'wb-image-frame'
    frame.contentEditable = 'false'
    const img = document.createElement('img')
    img.className = 'wb-image'
    img.alt = this.alt
    if (this.title !== null) img.title = this.title
    img.loading = 'lazy'
    img.src = this.url
    const handle = document.createElement('span')
    handle.className = 'wb-image-resize-handle'
    handle.setAttribute('aria-label', t('image.resize.handleAria'))
    frame.appendChild(img)
    frame.appendChild(handle)

    const fallback = document.createElement('span')
    fallback.className = 'wb-image-broken'
    fallback.append(
      createDomIcon('image-off', { size: 14 }),
      document.createTextNode(this.alt || 'image'),
    )
    fallback.style.display = 'none'

    const caption = this.standalone && this.title !== null ? document.createElement('span') : null
    if (caption) {
      caption.className = 'wb-image-caption'
      caption.textContent = this.title
    }

    img.addEventListener('load', () => view.requestMeasure())
    img.addEventListener('error', () => {
      frame.style.display = 'none'
      if (caption) caption.style.display = 'none'
      fallback.style.display = ''
    })

    wireImageResizeControls({
      view,
      host: wrap,
      frame,
      img,
      handle,
      currentWidth: null,
      isMarkdown: true,
    })

    wrap.appendChild(frame)
    wrap.appendChild(fallback)
    if (caption) wrap.appendChild(caption)
    return wrap
  }
  destroy(dom: HTMLElement): void {
    closeImageResizeMenuIn(dom)
  }
  ignoreEvent(): boolean {
    return true
  }
}

function imageWidget(d: Extract<WidgetDescriptor, { kind: 'image' }>): ImageWidget {
  const { alt, title, src, block, standalone } = d.data
  const locale = getLocale()
  if (src.kind === 'remote') {
    return new ImageWidget(alt, title, src.url, null, block, standalone, locale)
  }
  if (src.kind === 'local') {
    return new ImageWidget(
      alt,
      title,
      platform.localImageUrl(src.path),
      null,
      block,
      standalone,
      locale,
    )
  }
  return new ImageWidget(alt, title, null, src.reason, block, standalone, locale)
}

class InlineMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly rendered: boolean,
  ) {
    super()
  }
  eq(other: InlineMathWidget): boolean {
    return (
      other instanceof InlineMathWidget &&
      other.tex === this.tex &&
      other.rendered === this.rendered
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wb-inlinemath'
    renderMathInto(span, this.tex, false, () => view.requestMeasure())
    return span
  }
  ignoreEvent(): boolean {
    return true
  }
}

const COPIED_FEEDBACK_MS = 1500
const fenceCopyTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()

class FenceHeaderWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly locale: string,
  ) {
    super()
  }
  eq(other: FenceHeaderWidget): boolean {
    return (
      other instanceof FenceHeaderWidget && other.lang === this.lang && other.locale === this.locale
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const header = document.createElement('span')
    header.className = 'wb-fence-header'
    header.contentEditable = 'false'

    const readOnly = view.state.readOnly
    const token = fenceLanguageToken(this.lang)
    const langBtn = document.createElement('button')
    langBtn.type = 'button'
    langBtn.className = token
      ? 'wb-fence-header-lang wb-fence-lang-btn'
      : 'wb-fence-header-lang wb-fence-lang-btn wb-fence-lang-empty'
    if (readOnly) {
      langBtn.disabled = true
      langBtn.classList.add('wb-fence-lang-readonly')
    } else {
      langBtn.setAttribute('aria-haspopup', 'listbox')
      langBtn.setAttribute('aria-expanded', 'false')
      langBtn.setAttribute('aria-label', t('codeblock.languageAria'))
    }

    const langText = document.createElement('span')
    langText.className = 'wb-fence-lang-text'
    langText.textContent = token || (readOnly ? '' : t('codeblock.selectLanguage'))
    langBtn.appendChild(langText)

    if (!readOnly) {
      const langCaret = document.createElement('span')
      langCaret.className = 'wb-fence-lang-caret'
      langCaret.setAttribute('aria-hidden', 'true')
      langCaret.appendChild(createDomIcon('chevron-down', { size: 12 }))
      langBtn.appendChild(langCaret)
    }

    langBtn.addEventListener('mousedown', (e) => {
      e.preventDefault() // keep caret off the opening fence line
      e.stopPropagation()
    })
    langBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (!header.isConnected || view.state.readOnly) return
      openLanguagePicker({
        view,
        anchor: langBtn,
        currentLang: this.lang,
        onSelect: (selectedTag) => {
          if (!header.isConnected || view.state.readOnly) return
          const pos = view.posAtDOM(header)
          const change = rewriteFenceLanguage(view.state, pos, selectedTag)
          if (!change) return
          view.dispatch({ changes: change, userEvent: 'input.complete' })
        },
      })
    })

    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'wb-fence-copy-btn'
    copyBtn.setAttribute('aria-label', t('codeblock.copyAria'))

    // Both labels are pre-created and toggled via CSS class so the widget
    // never mutates its child list after toDOM returns.
    const copyLabel = document.createElement('span')
    copyLabel.className = 'wb-fence-copy-label'
    copyLabel.textContent = t('codeblock.copy')
    copyBtn.appendChild(copyLabel)

    const copiedLabel = document.createElement('span')
    copiedLabel.className = 'wb-fence-copied-label'
    copiedLabel.textContent = t('codeblock.copied')
    copyBtn.appendChild(copiedLabel)

    copyBtn.addEventListener('mousedown', (e) => {
      e.preventDefault() // keep caret off the opening fence line
      e.stopPropagation()
    })
    copyBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (!header.isConnected) return
      const pos = view.posAtDOM(header)
      const content = extractFencedCodeContent(view.state, pos)
      if (content === null) return
      void platform.writeClipboardText(content).then((ok) => {
        if (!ok || !copyBtn.isConnected) return
        const prev = fenceCopyTimers.get(header)
        if (prev !== undefined) clearTimeout(prev)
        copyBtn.classList.add('is-copied')
        const timer = setTimeout(() => {
          fenceCopyTimers.delete(header)
          copyBtn.classList.remove('is-copied')
        }, COPIED_FEEDBACK_MS)
        fenceCopyTimers.set(header, timer)
      })
    })

    const actions = document.createElement('span')
    actions.className = 'wb-fence-actions'

    if (!readOnly) {
      const sendBtn = document.createElement('button')
      sendBtn.type = 'button'
      sendBtn.className = 'wb-fence-send-btn'
      sendBtn.dataset.codeblockAction = 'send-to-terminal'
      sendBtn.title = t('codeblock.sendToTerminal')
      sendBtn.setAttribute('aria-label', t('codeblock.sendToTerminalAria'))
      sendBtn.appendChild(createDomIcon('terminal', { size: 13 }))
      sendBtn.addEventListener('mousedown', (e) => {
        e.preventDefault() // keep caret off the opening fence line
        e.stopPropagation()
      })
      sendBtn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!header.isConnected || view.state.readOnly) return
        const pos = view.posAtDOM(header)
        const content = extractFencedCodeContent(view.state, pos)
        if (content === null) return
        const handler = view.state.facet(sendToTerminalFacet)
        handler?.(content)
      })
      actions.appendChild(sendBtn)
    }

    actions.appendChild(copyBtn)
    header.appendChild(langBtn)
    header.appendChild(actions)
    return header
  }
  destroy(dom: HTMLElement): void {
    const prev = fenceCopyTimers.get(dom)
    if (prev !== undefined) {
      clearTimeout(prev)
      fenceCopyTimers.delete(dom)
    }
    closeLanguagePickerIn(dom)
  }
  ignoreEvent(): boolean {
    return true
  }
}

class AlertHeaderWidget extends WidgetType {
  constructor(
    readonly alertType: string,
    readonly title: string,
  ) {
    super()
  }
  eq(other: AlertHeaderWidget): boolean {
    return (
      other instanceof AlertHeaderWidget &&
      other.alertType === this.alertType &&
      other.title === this.title
    )
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = `wb-alert-header wb-alert-header-${this.alertType}`
    const icon = document.createElement('span')
    icon.className = 'wb-alert-icon'
    icon.setAttribute('aria-hidden', 'true')
    wrap.appendChild(icon)
    const label = document.createElement('span')
    label.textContent = this.title
    wrap.appendChild(label)
    return wrap
  }
  ignoreEvent(): boolean {
    return true
  }
}

class FootnoteRefWidget extends WidgetType {
  constructor(readonly number: number) {
    super()
  }
  eq(other: FootnoteRefWidget): boolean {
    return other instanceof FootnoteRefWidget && other.number === this.number
  }
  toDOM(): HTMLElement {
    const sup = document.createElement('sup')
    sup.className = 'wb-footnote-ref'
    sup.textContent = this.number > 0 ? String(this.number) : '?'
    return sup
  }
  ignoreEvent(): boolean {
    return true
  }
}

class FootnoteDefMarkWidget extends WidgetType {
  constructor(readonly number: number) {
    super()
  }
  eq(other: FootnoteDefMarkWidget): boolean {
    return other instanceof FootnoteDefMarkWidget && other.number === this.number
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wb-footnote-def-mark'
    span.textContent = this.number > 0 ? `${this.number}.` : '?.'
    return span
  }
  ignoreEvent(): boolean {
    return true
  }
}

class EmojiWidget extends WidgetType {
  constructor(readonly emoji: string) {
    super()
  }
  eq(other: EmojiWidget): boolean {
    return other instanceof EmojiWidget && other.emoji === this.emoji
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wb-emoji'
    span.textContent = this.emoji
    return span
  }
  ignoreEvent(): boolean {
    return true
  }
}

class InlineHtmlWidget extends WidgetType {
  constructor(
    readonly html: string,
    readonly locale: string,
  ) {
    super()
  }
  get lineBreaks(): number {
    return (this.html.match(/<br\b/gi) ?? []).length
  }
  // Relies on deterministic output from `sanitizeForEditorHtml` (DOMPurify).
  // Re-verify if the sanitizer implementation or version changes.
  eq(other: InlineHtmlWidget): boolean {
    return (
      other instanceof InlineHtmlWidget && other.html === this.html && other.locale === this.locale
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wb-inline-html'
    // `this.html` was already filtered by `sanitizeForEditorHtml`
    // (DOMPurify strict allowlist + style/href/src hooks; ADR 0013 §2.2),
    // with CSP blocking inline scripts as a second line of defense.
    span.innerHTML = this.html
    // Prevent native browser navigation on every `<a href>` click (both plain
    // clicks and Mod+clicks): `markdownLinkExtension` opens links on `mousedown`
    // (which fires before `click`), while omitting `preventDefault()` on
    // Mod+click would let WebKit also navigate the webview natively.
    span.addEventListener('click', (e) => {
      if ((e.target as Element | null)?.closest?.('a[href]')) {
        e.preventDefault()
      }
    })
    // Re-measure line height when inline `<img>` finishes loading (never
    // insert/remove child nodes after toDOM returns).
    for (const img of Array.from(span.querySelectorAll('img'))) {
      img.loading = 'lazy'
      img.addEventListener('load', () => view.requestMeasure())
    }
    // Single inline `<img>` tag (e.g. a resized inline Markdown image) gets
    // drag-resize + right-click preset controls before toDOM returns.
    if (span.childNodes.length === 1 && span.firstElementChild?.tagName === 'IMG') {
      const img = span.firstElementChild as HTMLImageElement
      const widthAttr = img.getAttribute('width')
      const frame = document.createElement('span')
      frame.className = 'wb-image-frame'
      frame.contentEditable = 'false'
      const handle = document.createElement('span')
      handle.className = 'wb-image-resize-handle'
      handle.setAttribute('aria-label', t('image.resize.handleAria'))
      img.classList.add('wb-image')
      span.replaceChild(frame, img)
      frame.appendChild(img)
      frame.appendChild(handle)
      applyImageWidthLayout(frame, img, widthAttr)
      wireImageResizeControls({
        view,
        host: span,
        frame,
        img,
        handle,
        currentWidth: widthAttr,
        isMarkdown: false,
      })
    }
    return span
  }
  destroy(dom: HTMLElement): void {
    closeImageResizeMenuIn(dom)
  }
  ignoreEvent(event: Event): boolean {
    if (event.type === 'contextmenu') return true
    if ((event.target as Element | null)?.closest?.('.wb-image-resize-handle')) return true
    return event.type !== 'mousedown' && event.type !== 'click' && event.type !== 'mousemove'
  }
}

function widgetFor(d: WidgetDescriptor): WidgetType {
  switch (d.kind) {
    case 'bullet':
      return new BulletWidget()
    case 'checkbox':
      return new CheckboxWidget(d.data.checked)
    case 'image':
      return imageWidget(d)
    case 'inlineMath':
      return new InlineMathWidget(d.data.tex, katexLoaded())
    case 'fenceHeader':
      return new FenceHeaderWidget(d.data.lang, getLocale())
    case 'alertHeader':
      return new AlertHeaderWidget(d.data.type, d.data.title)
    case 'footnoteRef':
      return new FootnoteRefWidget(d.data.number)
    case 'footnoteDefMark':
      return new FootnoteDefMarkWidget(d.data.number)
    case 'emoji':
      return new EmojiWidget(d.data.emoji)
    case 'inlineHtml':
      return new InlineHtmlWidget(d.data.html, getLocale())
  }
}

// Stable reference so `renderInlineHtml`'s LRU cache hits across rebuilds.
const resolveLocalImageUrl = (path: string): string | null => platform.localImageUrl(path)

let cachedLookupVersion = -1
let cachedLookupRoot: string | null = null
let cachedLookupFilesRef: readonly unknown[] | null = null
let cachedLookup: WikiLinkLookup | null = null

function getWikiLinkLookup(): WikiLinkLookup {
  const ui = getUi()
  const files = getWorkspaceFiles()
  if (
    cachedLookup &&
    cachedLookupVersion === ui.workspaceFilesVersion &&
    cachedLookupRoot === ui.workspaceRoot &&
    cachedLookupFilesRef === files
  ) {
    return cachedLookup
  }
  cachedLookupVersion = ui.workspaceFilesVersion
  cachedLookupRoot = ui.workspaceRoot
  cachedLookupFilesRef = files
  cachedLookup = createWikiLinkLookup(files, ui.workspaceRoot, platform.os)
  return cachedLookup
}

function buildDecorations(
  state: EditorState,
  ranges: readonly { from: number; to: number }[],
): {
  decorations: DecorationSet
  tableNotLoaded: boolean
  inlineHtmlRendererNotLoaded: boolean
} {
  const docPath = state.field(docPathField, false) ?? null
  const winFrom = Math.min(...ranges.map((r) => r.from))
  const winTo = Math.max(...ranges.map((r) => r.to))
  const skipRanges = blockReplacedRanges(state, { from: winFrom, to: winTo })
  const emojiNames = loadedEmojiNames()
  const htmlRenderer = loadedInlineHtmlRenderer()
  const lookup = getWikiLinkLookup()
  const { hidden, marks, lines, widgets, tableNotLoaded, inlineHtmlRendererNotLoaded } =
    computeHybridDecorations(state, ranges, {
      docPath,
      skipRanges,
      emojiNames,
      renderInlineHtml: htmlRenderer
        ? (raw, voidTag) => htmlRenderer(raw, voidTag, docPath, resolveLocalImageUrl, emojiNames)
        : null,
      wikiLinkExists: (parsed) => lookup.exists(parsed, docPath),
    })
  const all: { from: number; to: number; deco: Decoration }[] = []
  for (const h of hidden) {
    if (h.from < h.to) all.push({ from: h.from, to: h.to, deco: Decoration.replace({}) })
  }
  for (const m of marks) {
    if (m.from < m.to)
      all.push({ from: m.from, to: m.to, deco: Decoration.mark({ class: m.class }) })
  }
  for (const l of lines) {
    all.push({ from: l.from, to: l.from, deco: Decoration.line({ class: l.class }) })
  }
  for (const w of widgets) {
    if (w.from < w.to) {
      all.push({ from: w.from, to: w.to, deco: Decoration.replace({ widget: widgetFor(w) }) })
    }
  }
  // RangeSetBuilder ordering: ascending `from`, then ascending startSide —
  // line decorations (points, very negative startSide) come before
  // replace/mark decorations at the same position.
  const side = (d: Decoration): number => (d as unknown as { startSide: number }).startSide
  all.sort((a, b) => {
    if (a.from !== b.from) return a.from - b.from
    const sd = side(a.deco) - side(b.deco)
    if (sd !== 0) return sd
    return b.to - a.to
  })
  const builder = new RangeSetBuilder<Decoration>()
  for (const r of all) builder.add(r.from, r.to, r.deco)
  return { decorations: builder.finish(), tableNotLoaded, inlineHtmlRendererNotLoaded }
}

export function hybridModeView() {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      /** Set by destroy(): a lazy load can resolve after the card is closed. */
      dead = false
      private readonly view: EditorView
      private compositionTimer: ReturnType<typeof setTimeout> | undefined
      private readonly offLocale: () => void
      private readonly offWorkspaceFiles: () => void
      private lastFilesVersion: number
      private lastWorkspaceRoot: string | null
      /** One subscription per view: gemoji loads once and every view that saw a
       * shortcode recomputes when it arrives. */
      waitingForNames = false
      /** One subscription per view for the lazy inline HTML renderer chunk. */
      waitingForInlineHtml = false

      constructor(view: EditorView) {
        this.view = view
        const initialUi = getUi()
        this.lastFilesVersion = initialUi.workspaceFilesVersion
        this.lastWorkspaceRoot = initialUi.workspaceRoot
        this.offLocale = onLocaleChange(() => {
          if (!this.dead) view.dispatch({})
        })
        this.offWorkspaceFiles = subscribeUi(() => {
          const ui = getUi()
          if (
            ui.workspaceFilesVersion !== this.lastFilesVersion ||
            ui.workspaceRoot !== this.lastWorkspaceRoot
          ) {
            this.lastFilesVersion = ui.workspaceFilesVersion
            this.lastWorkspaceRoot = ui.workspaceRoot
            if (!this.dead && view.dom.isConnected) view.dispatch({})
          }
        })
        this.decorations = this.rebuild(view, view.state, view.visibleRanges)
      }

      destroy(): void {
        this.dead = true
        clearTimeout(this.compositionTimer)
        this.offLocale()
        this.offWorkspaceFiles()
        closeActiveLanguagePicker(this.view)
        closeActiveImageResizeMenu(this.view)
      }

      scheduleCompositionSync() {
        if (this.compositionTimer !== undefined) return
        // A synchronous dispatch clears CodeMirror's observer before it can
        // read the last DOM edit. The first IME transaction already protects
        // its own changes. Recheck the current session after the DOM flush.
        this.compositionTimer = setTimeout(() => {
          this.compositionTimer = undefined
          const active = this.view.compositionStarted
          if (!active || !this.view.state.field(blockField, false)?.composition)
            this.view.dispatch({ effects: blockComposition.of(active) })
        }, 0)
      }

      update(update: ViewUpdate) {
        // IME guard: rebuilding decorations mid-composition breaks CJK input.
        // Map the existing set through the changes and rebuild once the
        // composition is over.
        if (update.view.compositionStarted || update.state.field(blockField, false)?.composition) {
          // CodeMirror can end composition internally without a DOM end event.
          if (!update.view.compositionStarted) this.scheduleCompositionSync()
          this.decorations = this.decorations.map(update.changes)
          return
        }
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.transactions.length > 0
        ) {
          this.decorations = this.rebuild(update.view, update.state, update.view.visibleRanges)
        }
      }

      private rebuild(
        view: EditorView,
        state: EditorState,
        ranges: readonly { from: number; to: number }[],
      ): DecorationSet {
        const built = buildDecorations(state, ranges)
        // gemoji loads on the first shortcode. Every view that saw one while
        // the table was missing subscribes and recomputes when it arrives;
        // loadEmojiNames() itself is cached, so the load happens once. The
        // view may be gone by then (card closed while the chunk loads).
        if (built.tableNotLoaded && !this.waitingForNames) {
          this.waitingForNames = true
          void loadEmojiNames().then((names) => {
            if (!names) return // load failed: the source stays as written
            setTimeout(() => {
              if (!this.dead) view.dispatch({})
            }, 0)
          })
        }
        if (built.inlineHtmlRendererNotLoaded && !this.waitingForInlineHtml) {
          this.waitingForInlineHtml = true
          void loadInlineHtmlRenderer().then((fn) => {
            if (!fn) return // load failed: inline HTML stays as written
            setTimeout(() => {
              if (!this.dead) view.dispatch({})
            }, 0)
          })
        }
        return built.decorations
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        compositionstart() {
          this.scheduleCompositionSync()
        },
        compositionend() {
          this.scheduleCompositionSync()
        },
        blur(_event, view) {
          if (!view.compositionStarted) return
          // If focus moved without compositionend, release CodeMirror and
          // the split editor through the same event as a native completion.
          setTimeout(() => {
            if (
              !this.dead &&
              view.compositionStarted &&
              view.root.activeElement !== view.contentDOM
            )
              view.contentDOM.dispatchEvent(
                new CompositionEvent('compositionend', { bubbles: true }),
              )
          }, 0)
        },
      },
    },
  )
}
