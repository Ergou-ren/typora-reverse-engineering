// Host-side selection floating toolbar, annotation note editor popover, and
// iframe highlight theme stylesheet helper for the EPUB reader (ADR 0016 §2.3,
// Issue #150). Reuses Pica's `.wb-pdf-selbar` / `.wb-pdf-annot-popover` styles
// and `--pdf-hl-*` tokens so all four themes (Warm Paper Light/Dark, Pure White,
// True Black) stay visually unified.
import { t } from '../../i18n'
import { createDomIcon } from '../../ui/domIcons'
import type { AnnotationAnchorV2, AnnotationColor, AnnotationRecord } from '../../platform/types'
import { EPUB_ANNOTATION_COLORS } from './annotations'
import { EPUB_HIGHLIGHT_ATTR } from './cfi'

export interface HostRectLike {
  left: number
  top: number
  right: number
  bottom: number
}

export interface EpubAnnotationOverlayCallbacks {
  onCreateHighlight(anchor: AnnotationAnchorV2, color: AnnotationColor): void | Promise<void>
  onCreateNote(
    anchor: AnnotationAnchorV2,
    color: AnnotationColor,
    note: string,
  ): void | Promise<void>
  onUpdateAnnotation(
    record: AnnotationRecord<AnnotationAnchorV2>,
    patch: { color: AnnotationColor; note: string },
  ): void | Promise<void>
  onDeleteAnnotation(record: AnnotationRecord<AnnotationAnchorV2>): void | Promise<void>
  /** Optional hook for Task 4 (#153) "Excerpt to Markdown". */
  onExcerpt?(anchor: AnnotationAnchorV2): void
  onDismiss?(): void
}

const HL_STYLE_ID = 'wb-epub-hl-style'

const DEFAULT_HL_COLORS = {
  yellow: 'rgba(242, 206, 78, 0.42)',
  green: 'rgba(142, 204, 134, 0.38)',
  blue: 'rgba(122, 174, 210, 0.36)',
  pink: 'rgba(232, 146, 158, 0.38)',
  flash: 'rgba(166, 90, 46, 0.45)',
}

function readToken(style: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const raw = style?.getPropertyValue(name)?.trim()
  return raw || fallback
}

/** Builds the chapter-iframe highlight CSS synced to the host's active Pica theme tokens. */
export function buildEpubHighlightCss(hostEl: HTMLElement): string {
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(hostEl) : null
  const yellow = readToken(cs, '--pdf-hl-yellow', DEFAULT_HL_COLORS.yellow)
  const green = readToken(cs, '--pdf-hl-green', DEFAULT_HL_COLORS.green)
  const blue = readToken(cs, '--pdf-hl-blue', DEFAULT_HL_COLORS.blue)
  const pink = readToken(cs, '--pdf-hl-pink', DEFAULT_HL_COLORS.pink)
  const flash = readToken(cs, '--pdf-hl-flash', DEFAULT_HL_COLORS.flash)

  return `
mark[${EPUB_HIGHLIGHT_ATTR}] {
  color: inherit;
  border-radius: 2px;
  padding: 0 1px;
  cursor: pointer;
  transition: filter 120ms ease, outline-color 120ms ease;
}
mark[${EPUB_HIGHLIGHT_ATTR}]:hover {
  filter: brightness(0.95);
}
mark[${EPUB_HIGHLIGHT_ATTR}][data-color="yellow"] { background: ${yellow}; }
mark[${EPUB_HIGHLIGHT_ATTR}][data-color="green"] { background: ${green}; }
mark[${EPUB_HIGHLIGHT_ATTR}][data-color="blue"] { background: ${blue}; }
mark[${EPUB_HIGHLIGHT_ATTR}][data-color="pink"] { background: ${pink}; }
@keyframes wb-epub-hl-flash-kf {
  0% { box-shadow: 0 0 0 3px ${flash}; }
  100% { box-shadow: 0 0 0 0 transparent; }
}
mark[${EPUB_HIGHLIGHT_ATTR}].wb-epub-hl-flash {
  animation: wb-epub-hl-flash-kf 1.3s ease-out;
}
@keyframes wb-epub-jump-flash-kf {
  0% { background: ${flash}; box-shadow: 0 0 0 3px ${flash}; border-radius: 3px; }
  100% { background: transparent; box-shadow: 0 0 0 0 transparent; }
}
.wb-epub-jump-flash {
  animation: wb-epub-jump-flash-kf 1.4s ease-out;
}
`.trim()
}

/** Injects or updates the `<style id="wb-epub-hl-style">` inside a chapter iframe document. */
export function syncEpubHighlightTheme(iframeDoc: Document, hostEl: HTMLElement): void {
  const head = iframeDoc.head ?? iframeDoc.documentElement
  if (!head) return
  let styleEl = iframeDoc.getElementById(HL_STYLE_ID) as HTMLStyleElement | null
  if (!styleEl) {
    styleEl = iframeDoc.createElement('style')
    styleEl.id = HL_STYLE_ID
    head.appendChild(styleEl)
  }
  styleEl.textContent = buildEpubHighlightCss(hostEl)
}

/**
 * Translates a `DOMRect` from inside a chapter `<iframe>` into coordinates
 * relative to `hostEl` (the positioned EPUB card root).
 */
export function iframeRectToHostRect(
  innerRect: HostRectLike,
  iframeEl: HTMLIFrameElement,
  hostEl: HTMLElement,
): HostRectLike {
  const frameBox = iframeEl.getBoundingClientRect()
  const hostBox = hostEl.getBoundingClientRect()
  const dx = frameBox.left - hostBox.left
  const dy = frameBox.top - hostBox.top
  return {
    left: innerRect.left + dx,
    top: innerRect.top + dy,
    right: innerRect.right + dx,
    bottom: innerRect.bottom + dy,
  }
}

type PopoverDraft =
  | { mode: 'create'; anchor: AnnotationAnchorV2; color: AnnotationColor }
  | { mode: 'edit'; record: AnnotationRecord<AnnotationAnchorV2>; color: AnnotationColor }

/**
 * Manages the host-layer EPUB selection floating toolbar (4 colors + Add Note +
 * optional Excerpt) and annotation edit popover (color + note + Delete/Save).
 */
export class EpubAnnotationOverlay {
  private readonly host: HTMLElement
  private readonly callbacks: EpubAnnotationOverlayCallbacks
  private toolbarEl: HTMLDivElement | null = null
  private popoverEl: HTMLDivElement | null = null
  private activeDraft: PopoverDraft | null = null

  constructor(host: HTMLElement, callbacks: EpubAnnotationOverlayCallbacks) {
    this.host = host
    this.callbacks = callbacks
  }

  /** True when either the selection toolbar or the note popover is currently visible. */
  isOpen(): boolean {
    return this.toolbarEl !== null || this.popoverEl !== null
  }

  /** True if `node` belongs to the overlay's own toolbar or popover DOM. */
  containsTarget(node: Node | null): boolean {
    if (!node) return false
    return Boolean(this.toolbarEl?.contains(node) || this.popoverEl?.contains(node))
  }

  hideToolbar(): void {
    this.toolbarEl?.remove()
    this.toolbarEl = null
  }

  hidePopover(): void {
    this.popoverEl?.remove()
    this.popoverEl = null
    this.activeDraft = null
  }

  hideAll(): void {
    const wasOpen = this.isOpen()
    this.hideToolbar()
    this.hidePopover()
    if (wasOpen) this.callbacks.onDismiss?.()
  }

  dispose(): void {
    this.hideToolbar()
    this.hidePopover()
  }

  private placeOverlay(el: HTMLElement, anchorRect: HostRectLike, preferAbove: boolean): void {
    const pad = 8
    const hostW = this.host.clientWidth || 640
    const hostH = this.host.clientHeight || 480
    const elW = el.offsetWidth || 220
    const elH = el.offsetHeight || 36

    const midX = (anchorRect.left + anchorRect.right) * 0.5
    let left = Math.round(midX - elW * 0.5)
    left = Math.max(pad, Math.min(hostW - elW - pad, left))

    let top: number
    if (preferAbove) {
      top = Math.round(anchorRect.top - elH - pad)
      if (top < pad) {
        top = Math.round(anchorRect.bottom + pad)
      }
    } else {
      top = Math.round(anchorRect.bottom + pad)
      if (top + elH + pad > hostH) {
        top = Math.round(anchorRect.top - elH - pad)
      }
    }
    top = Math.max(pad, Math.min(Math.max(pad, hostH - elH - pad), top))

    el.style.left = `${left}px`
    el.style.top = `${top}px`
  }

  /** Displays the 4-color highlight + Add Note (+ optional Excerpt) selection toolbar. */
  showSelectionToolbar(anchor: AnnotationAnchorV2, anchorRect: HostRectLike): void {
    this.hideToolbar()
    this.hidePopover()

    const bar = document.createElement('div')
    bar.className = 'wb-pdf-selbar wb-epub-selbar'
    bar.setAttribute('role', 'toolbar')
    bar.addEventListener('mousedown', (e) => e.preventDefault())

    for (const color of EPUB_ANNOTATION_COLORS) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'wb-pdf-swatch'
      btn.dataset.color = color
      const label = t(`pdf.annot.color.${color}`)
      btn.title = label
      btn.setAttribute('aria-label', label)
      btn.addEventListener('click', () => {
        this.hideToolbar()
        void this.callbacks.onCreateHighlight(anchor, color)
      })
      bar.appendChild(btn)
    }

    const sep = document.createElement('span')
    sep.className = 'wb-pdf-selbar-sep'
    bar.appendChild(sep)

    const noteBtn = document.createElement('button')
    noteBtn.type = 'button'
    noteBtn.className = 'wb-pdf-selbtn'
    noteBtn.dataset.action = 'add-note'
    noteBtn.title = t('pdf.annot.addNote')
    noteBtn.textContent = t('pdf.annot.addNoteShort')
    noteBtn.addEventListener('click', () => {
      this.showCreateNotePopover(anchor, 'yellow', anchorRect)
    })
    bar.appendChild(noteBtn)

    if (this.callbacks.onExcerpt) {
      const excerptBtn = document.createElement('button')
      excerptBtn.type = 'button'
      excerptBtn.className = 'wb-pdf-selbtn'
      excerptBtn.dataset.action = 'excerpt'
      const label = t('pdf.annot.excerptToMarkdown')
      excerptBtn.title = label
      excerptBtn.appendChild(document.createTextNode(t('pdf.annot.excerptShort')))
      excerptBtn.appendChild(createDomIcon('arrow-up-right', { size: 11 }))
      excerptBtn.addEventListener('click', () => {
        this.hideToolbar()
        this.callbacks.onExcerpt?.(anchor)
      })
      bar.appendChild(excerptBtn)
    }

    this.host.appendChild(bar)
    this.toolbarEl = bar
    this.placeOverlay(bar, anchorRect, true)
  }

  /** Opens the note creation popover for a fresh selection anchor. */
  showCreateNotePopover(
    anchor: AnnotationAnchorV2,
    initialColor: AnnotationColor,
    anchorRect: HostRectLike,
  ): void {
    this.openPopover({ mode: 'create', anchor, color: initialColor }, anchorRect)
  }

  /** Opens the edit/delete popover for an existing EPUB annotation record. */
  showEditPopover(record: AnnotationRecord<AnnotationAnchorV2>, anchorRect: HostRectLike): void {
    this.openPopover({ mode: 'edit', record, color: record.color }, anchorRect)
  }

  private openPopover(draft: PopoverDraft, anchorRect: HostRectLike): void {
    this.hideToolbar()
    this.hidePopover()
    this.activeDraft = draft

    const pop = document.createElement('div')
    pop.className = 'wb-pdf-annot-popover wb-epub-annot-popover'
    pop.setAttribute('role', 'dialog')

    const head = document.createElement('div')
    head.className = 'wb-pdf-annot-pophead'

    const swatches: HTMLButtonElement[] = []
    const syncSwatches = (activeColor: AnnotationColor) => {
      for (const s of swatches) {
        s.classList.toggle('active', s.dataset.color === activeColor)
      }
    }

    for (const color of EPUB_ANNOTATION_COLORS) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'wb-pdf-swatch'
      btn.dataset.color = color
      const label = t(`pdf.annot.color.${color}`)
      btn.title = label
      btn.setAttribute('aria-label', label)
      btn.addEventListener('click', () => {
        if (!this.activeDraft) return
        this.activeDraft.color = color
        syncSwatches(color)
      })
      swatches.push(btn)
      head.appendChild(btn)
    }
    syncSwatches(draft.color)

    const spacer = document.createElement('span')
    spacer.className = 'wb-pdf-annot-popspacer'
    head.appendChild(spacer)

    if (draft.mode === 'edit') {
      const delBtn = document.createElement('button')
      delBtn.type = 'button'
      delBtn.className = 'wb-pdf-annot-delete'
      delBtn.dataset.action = 'delete'
      delBtn.textContent = t('pdf.annot.delete')
      delBtn.addEventListener('click', () => {
        const rec = draft.record
        this.hidePopover()
        void this.callbacks.onDeleteAnnotation(rec)
      })
      head.appendChild(delBtn)
    }

    const textarea = document.createElement('textarea')
    textarea.className = 'wb-pdf-annot-textarea'
    textarea.placeholder = t('pdf.annot.notePlaceholder')
    textarea.value = draft.mode === 'edit' ? draft.record.note : ''

    const commit = () => {
      const cur = this.activeDraft
      if (!cur) return
      const noteText = textarea.value.trim()
      const chosenColor = cur.color
      this.hidePopover()
      if (cur.mode === 'create') {
        void this.callbacks.onCreateNote(cur.anchor, chosenColor, noteText)
      } else {
        void this.callbacks.onUpdateAnnotation(cur.record, {
          color: chosenColor,
          note: noteText,
        })
      }
    }

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.hideAll()
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        e.stopPropagation()
        commit()
      }
    })

    const actions = document.createElement('div')
    actions.className = 'wb-pdf-annot-popactions'

    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'wb-pdf-annot-btn'
    cancelBtn.dataset.action = 'cancel'
    cancelBtn.textContent = t('pdf.annot.cancel')
    cancelBtn.addEventListener('click', () => this.hideAll())

    const saveBtn = document.createElement('button')
    saveBtn.type = 'button'
    saveBtn.className = 'wb-pdf-annot-btn primary wb-pdf-annot-btn-primary'
    saveBtn.dataset.action = 'save'
    saveBtn.textContent = t('pdf.annot.saveNote')
    saveBtn.addEventListener('click', commit)

    actions.appendChild(cancelBtn)
    actions.appendChild(saveBtn)

    pop.appendChild(head)
    pop.appendChild(textarea)
    pop.appendChild(actions)

    this.host.appendChild(pop)
    this.popoverEl = pop
    this.placeOverlay(pop, anchorRect, false)
    textarea.focus()
  }
}
