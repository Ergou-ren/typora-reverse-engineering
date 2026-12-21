// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { EpubAnnotationOverlay, syncEpubHighlightTheme } from './annotationUi'
import type { AnnotationAnchorV2, AnnotationRecord } from '../../platform/types'

const SAMPLE_ANCHOR: AnnotationAnchorV2 = {
  v: 2,
  kind: 'epub',
  spineIndex: 1,
  chapterTitle: 'Chapter 2',
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:12)',
  quote: { exact: 'Raft consensus', prefix: 'About ', suffix: ' safety' },
}

const SAMPLE_RECORD: AnnotationRecord<AnnotationAnchorV2> = {
  id: 'ann-epub-1',
  documentId: 'doc-epub-1',
  kind: 'note',
  color: 'blue',
  pageIndex: 1,
  anchorJson: SAMPLE_ANCHOR,
  note: 'Initial note',
  unlocated: false,
  createdAt: 100,
  updatedAt: 100,
}

describe('EpubAnnotationOverlay', () => {
  let host: HTMLDivElement | null = null

  afterEach(() => {
    host?.remove()
    host = null
  })

  it('creates 4-color highlights from selection toolbar and opens note popover', () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    const onCreateHighlight = vi.fn()
    const onCreateNote = vi.fn()
    const onExcerpt = vi.fn()

    const overlay = new EpubAnnotationOverlay(host, {
      onCreateHighlight,
      onCreateNote,
      onUpdateAnnotation: vi.fn(),
      onDeleteAnnotation: vi.fn(),
      onExcerpt,
    })

    overlay.showSelectionToolbar(SAMPLE_ANCHOR, { left: 100, top: 100, right: 200, bottom: 120 })
    expect(overlay.isOpen()).toBe(true)
    const swatches = host.querySelectorAll<HTMLButtonElement>('.wb-pdf-swatch')
    expect(swatches).toHaveLength(4)

    // Clicking green swatch triggers highlight creation and closes toolbar
    swatches[1].click()
    expect(onCreateHighlight).toHaveBeenCalledWith(SAMPLE_ANCHOR, 'green')
    expect(overlay.isOpen()).toBe(false)

    // Re-open toolbar and click Add Note -> opens popover, changes color to pink, writes note, saves
    overlay.showSelectionToolbar(SAMPLE_ANCHOR, { left: 100, top: 100, right: 200, bottom: 120 })
    host.querySelector<HTMLButtonElement>('[data-action="add-note"]')!.click()
    const popSwatches = host.querySelectorAll<HTMLButtonElement>(
      '.wb-epub-annot-popover .wb-pdf-swatch',
    )
    popSwatches[3].click() // pink
    const textarea = host.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')!
    textarea.value = 'Check leader election'
    host.querySelector<HTMLButtonElement>('[data-action="save"]')!.click()

    expect(onCreateNote).toHaveBeenCalledWith(SAMPLE_ANCHOR, 'pink', 'Check leader election')
    expect(overlay.isOpen()).toBe(false)
    overlay.dispose()
  })

  it('edits color/note and deletes an existing annotation via edit popover', () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    const onUpdateAnnotation = vi.fn()
    const onDeleteAnnotation = vi.fn()

    const overlay = new EpubAnnotationOverlay(host, {
      onCreateHighlight: vi.fn(),
      onCreateNote: vi.fn(),
      onUpdateAnnotation,
      onDeleteAnnotation,
    })

    overlay.showEditPopover(SAMPLE_RECORD, { left: 80, top: 140, right: 160, bottom: 160 })
    const textarea = host.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')!
    expect(textarea.value).toBe('Initial note')
    expect(
      host
        .querySelector<HTMLButtonElement>('.wb-pdf-swatch[data-color="blue"]')
        ?.classList.contains('active'),
    ).toBe(true)

    // Change to green and update text, save via Cmd+Enter
    host.querySelector<HTMLButtonElement>('.wb-pdf-swatch[data-color="green"]')!.click()
    textarea.value = 'Updated note'
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
    )
    expect(onUpdateAnnotation).toHaveBeenCalledWith(SAMPLE_RECORD, {
      color: 'green',
      note: 'Updated note',
    })

    // Re-open edit popover and delete
    overlay.showEditPopover(SAMPLE_RECORD, { left: 80, top: 140, right: 160, bottom: 160 })
    host.querySelector<HTMLButtonElement>('[data-action="delete"]')!.click()
    expect(onDeleteAnnotation).toHaveBeenCalledWith(SAMPLE_RECORD)
    overlay.dispose()
  })

  it('injects and updates highlight theme CSS inside chapter iframe documents', () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    const iframeDoc = document.implementation.createHTMLDocument('ch')

    syncEpubHighlightTheme(iframeDoc, host)
    const styleEl = iframeDoc.getElementById('wb-epub-hl-style')
    expect(styleEl).not.toBeNull()
    expect(styleEl!.textContent).toContain('mark[data-wb-epub-hl]')
    expect(styleEl!.textContent).toContain('[data-color="yellow"]')
    expect(styleEl!.textContent).toContain('[data-color="pink"]')
  })
})
