// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from '@codemirror/state'
import { undo } from '@codemirror/commands'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { SearchPanel } from './SearchPanel'
import { platform } from '../../platform'
import { browserPlatform } from '../../platform/browser'
import { setUi } from '../uiStore'
import { t, tn, setLocale, resetLocaleForTests } from '../../i18n'
import { searchRegexError } from './searchModel'
import { MarkdownCard } from '../../modules/markdown/card'
import type { PdfSearchResponse, SearchErrorEvent, SearchResultEvent } from '../../platform/types'
import type { CardManager } from '../cardManager'
import type { CardInstance, CardLocation } from '../types'

describe('SearchPanel PDF & Markdown integration', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    setLocale('en')
    setUi({ workspaceRoot: '/ws' })
  })

  afterEach(() => {
    vi.useRealTimers()
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    container?.remove()
    container = null
    setUi({ workspaceRoot: null })
    resetLocaleForTests()
    vi.restoreAllMocks()
  })

  it('merges PDF page and annotation hits with Markdown results, shows scope & regex notices, and locates PDF matches on click', async () => {
    vi.useFakeTimers()
    const locateSpy = vi.fn<(loc: CardLocation) => void>()
    const focusSpy = vi.fn()
    const fakePdfCard: CardInstance = {
      kind: 'pdf',
      mount: () => {},
      unmount: () => {},
      focus: focusSpy,
      path: () => '/ws/papers/transformer.pdf',
      title: () => 'transformer.pdf',
      dirty: () => false,
      dispose: () => {},
      locate: locateSpy,
      onChange: () => () => {},
    }
    const openSpy = vi.fn(async () => fakePdfCard)
    const fakeManager = {
      cards: [],
      open: openSpy,
    } as unknown as CardManager

    vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)
    const pdfSearchSpy = vi
      .spyOn(platform, 'metadataSearchPdf')
      .mockImplementation(async (_q, opts) => {
        if (opts.regex) {
          return {
            results: [],
            truncated: false,
            regexSkipped: true,
            notice: 'regex search does not include PDF',
          }
        }
        return {
          results: [
            {
              documentId: 'doc-1',
              path: '/ws/papers/transformer.pdf',
              totalInFile: 2,
              matches: [
                {
                  kind: 'page',
                  page: 7,
                  snippet: 'Self-attention mechanism overview',
                  ranges: [[5, 14]],
                  clippedStart: false,
                  clippedEnd: false,
                },
                {
                  kind: 'annotation',
                  page: 9,
                  snippet: 'Key attention note here',
                  ranges: [[4, 13]],
                  clippedStart: false,
                  clippedEnd: false,
                  annotationId: 'ann-9',
                  annotationField: 'note',
                },
              ],
            },
          ],
          truncated: false,
          regexSkipped: false,
        }
      })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={fakeManager} />)
    })

    // Explanatory sentence about opened PDFs is visible.
    expect(container.querySelector('.wb-searchhint')?.textContent).toBe(t('search.pdfScopeHint'))

    // Type a query -> wait for debounce + async metadataSearchPdf.
    const input = container.querySelector<HTMLInputElement>('.wb-searchinput')!
    expect(input.getAttribute('autocomplete')).toBe('off')
    expect(input.getAttribute('autocorrect')).toBe('off')
    expect(input.getAttribute('autocapitalize')).toBe('off')
    expect(input.getAttribute('spellcheck')).toBe('false')
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(input, 'attention')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(pdfSearchSpy).toHaveBeenCalledWith('attention', {
      caseSensitive: false,
      regex: false,
      wholeWord: false,
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(2)

    // PDF results grouped by file; rows show page numbers; annotation hit shows small icon.
    expect(container.querySelector('.wb-searchfilename')?.textContent).toContain('transformer.pdf')
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchmatch'))
    expect(rows[0].querySelector('.wb-searchlineno')?.textContent).toBe('p.7')
    expect(rows[0].querySelector('.wb-searchannoticon')).toBeNull()
    expect(rows[0].querySelector('.wb-searchhit')?.textContent).toBe('attention')

    expect(rows[1].querySelector('.wb-searchlineno')?.textContent).toBe('p.9')
    expect(rows[1].querySelector('.wb-searchannoticon')).not.toBeNull()

    // Clicking the PDF page result opens the PDF card and highlights the matched text on page 7.
    await act(async () => {
      rows[0].click()
      await Promise.resolve()
    })
    expect(openSpy).toHaveBeenCalledWith('/ws/papers/transformer.pdf', { mode: 'split' })
    expect(locateSpy).toHaveBeenCalledWith({
      page: 7,
      searchHighlight: { query: 'attention', caseSensitive: false, wholeWord: false },
    })

    // Clicking the annotation result opens the PDF card and locates the annotation on page 9.
    await act(async () => {
      rows[1].click()
      await Promise.resolve()
    })
    expect(locateSpy).toHaveBeenCalledWith({ annotationId: 'ann-9', page: 9 })

    // Toggling regex mode displays the explicit notice and omits PDF results.
    const regexBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.wb-searchtoggle'),
    )[1]
    await act(async () => {
      regexBtn.click()
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(container.querySelector('.wb-searchnotice')?.textContent).toBe(
      t('search.regexExcludesPdf'),
    )
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)
  })

  it('shows an invalid-regex error without starting a search, and recovers on a valid regex', async () => {
    vi.useFakeTimers()
    const searchSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)
    const pdfSpy = vi.spyOn(platform, 'metadataSearchPdf').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: true,
    })
    const epubSpy = vi.spyOn(platform, 'metadataSearchEpub').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: true,
    })
    const fakeManager = { cards: [], open: vi.fn() } as unknown as CardManager

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={fakeManager} />)
    })

    const input = container.querySelector<HTMLInputElement>('.wb-searchinput')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const type = (value: string): void => {
      act(() => {
        setValue.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    const regexBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.wb-searchtoggle'),
    )[1]
    act(() => {
      regexBtn.click()
    })

    for (const bad of ['(', '[a-', '*']) {
      type(bad)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250)
      })
      expect(searchSpy).not.toHaveBeenCalled()
      expect(pdfSpy).not.toHaveBeenCalled()
      expect(epubSpy).not.toHaveBeenCalled()
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        t('search.invalidRegex', {
          reason: searchRegexError(bad, { caseSensitive: false, regex: true, wholeWord: false })!,
        }),
      )
      // The "0 files · 0 matches" summary must not be shown for an invalid regex.
      expect(container.textContent).not.toContain(tn('unit.files', 0))
      // The regex/PDF scope notice must not contradict the error.
      expect(container.querySelector('.wb-searchnotice')).toBeNull()
    }

    type('a+')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(searchSpy).toHaveBeenCalledTimes(1)
    expect(pdfSpy).toHaveBeenCalledTimes(1)
    expect(epubSpy).toHaveBeenCalledTimes(1)
  })

  it('merges EPUB chapter and annotation hits with Markdown results, renders chapter titles with fallback, and locates EPUB matches on click', async () => {
    vi.useFakeTimers()
    const locateSpy = vi.fn<(loc: CardLocation) => void>()
    const focusSpy = vi.fn()
    const fakeEpubCard: CardInstance = {
      kind: 'epub',
      mount: () => {},
      unmount: () => {},
      focus: focusSpy,
      path: () => '/ws/books/distributed.epub',
      title: () => 'distributed.epub',
      dirty: () => false,
      dispose: () => {},
      locate: locateSpy,
      onChange: () => () => {},
    }
    const openSpy = vi.fn(async () => fakeEpubCard)
    const fakeManager = {
      cards: [
        {
          kind: 'markdown',
          path: () => '/ws/notes.md',
          view: { state: { doc: { toString: () => 'consensus study notes' } } },
        },
      ],
      open: openSpy,
    } as unknown as CardManager

    vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)
    vi.spyOn(platform, 'metadataSearchPdf').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: false,
    })
    const epubSearchSpy = vi
      .spyOn(platform, 'metadataSearchEpub')
      .mockImplementation(async (_q, opts) => {
        if (opts.regex) {
          return {
            results: [],
            truncated: false,
            regexSkipped: true,
            notice: 'regex search does not include EPUB',
          }
        }
        return {
          results: [
            {
              documentId: 'epub-doc-1',
              path: '/ws/books/distributed.epub',
              totalInFile: 2,
              matches: [
                {
                  kind: 'chapter',
                  spineIndex: 1,
                  chapterTitle: 'Chapter 2: Consensus',
                  snippet: 'Practical consensus protocols in production',
                  ranges: [[10, 19]],
                  clippedStart: false,
                  clippedEnd: false,
                },
                {
                  kind: 'annotation',
                  spineIndex: 3,
                  chapterTitle: '',
                  snippet: 'Important consensus proof note',
                  ranges: [[10, 19]],
                  clippedStart: false,
                  clippedEnd: false,
                  annotationId: 'epub-ann-3',
                  annotationField: 'note',
                },
              ],
            },
          ],
          truncated: false,
          regexSkipped: false,
        }
      })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={fakeManager} />)
    })

    const input = container.querySelector<HTMLInputElement>('.wb-searchinput')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(input, 'consensus')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })

    expect(epubSearchSpy).toHaveBeenCalledWith('consensus', {
      caseSensitive: false,
      regex: false,
      wholeWord: false,
    })

    // Open Markdown hit + 2 EPUB hits.
    const fileSections = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchfile'))
    expect(fileSections.map((el) => el.dataset.source)).toEqual(['open', 'epub'])
    const epubRows = Array.from(fileSections[1].querySelectorAll<HTMLElement>('.wb-searchmatch'))
    expect(epubRows).toHaveLength(2)
    expect(epubRows[0].querySelector('.wb-searchchapter')?.textContent).toBe('Chapter 2: Consensus')
    expect(epubRows[0].querySelector('.wb-searchannoticon')).toBeNull()
    expect(epubRows[0].querySelector('.wb-searchhit')?.textContent).toBe('consensus')

    // Empty chapterTitle falls back to localized chapter number ("Ch.4" for spineIndex 3).
    expect(epubRows[1].querySelector('.wb-searchchapter')?.textContent).toBe('Ch.4')
    expect(epubRows[1].querySelector('.wb-searchannoticon')).not.toBeNull()

    // Click chapter hit -> locate with spineIndex + searchHighlight.
    await act(async () => {
      epubRows[0].click()
      await Promise.resolve()
    })
    expect(openSpy).toHaveBeenCalledWith('/ws/books/distributed.epub', { mode: 'split' })
    expect(locateSpy).toHaveBeenCalledWith({
      spineIndex: 1,
      searchHighlight: { query: 'consensus', caseSensitive: false, wholeWord: false },
    })
    expect(focusSpy).toHaveBeenCalled()

    // Click annotation hit -> locate with annotationId + spineIndex.
    await act(async () => {
      epubRows[1].click()
      await Promise.resolve()
    })
    expect(locateSpy).toHaveBeenCalledWith({ annotationId: 'epub-ann-3', spineIndex: 3 })

    // Regex mode omits EPUB results and displays notice.
    const regexBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.wb-searchtoggle'),
    )[1]
    await act(async () => {
      regexBtn.click()
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(container.querySelector('.wb-searchnotice')?.textContent).toBe(
      t('search.regexExcludesPdf'),
    )
    expect(container.querySelectorAll('.wb-searchfile[data-source="epub"]')).toHaveLength(0)
  })

  it('turns a Rust search-error event into the error state and ignores stale requests', async () => {
    vi.useFakeTimers()
    const handlers: Array<(payload: SearchErrorEvent) => void> = []
    vi.spyOn(platform, 'onSearchError').mockImplementation((cb) => {
      handlers.push(cb)
      return () => {}
    })
    const searchSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)
    vi.spyOn(platform, 'metadataSearchPdf').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: false,
    })
    const fakeManager = { cards: [], open: vi.fn() } as unknown as CardManager

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={fakeManager} />)
    })
    expect(handlers).toHaveLength(1)

    const input = container.querySelector<HTMLInputElement>('.wb-searchinput')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(input, 'attention')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    const requestId = searchSpy.mock.calls[0][0]

    act(() => {
      handlers[0]({ requestId: requestId + 1, error: 'stale request' })
    })
    expect(container.querySelector('[role="alert"]')).toBeNull()

    act(() => {
      handlers[0]({ requestId, error: 'invalid query: regex parse error' })
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      t('search.failed', { message: 'invalid query: regex parse error' }),
    )
  })

  it('shows no results next to a backend error, even when the PDF query resolves late', async () => {
    vi.useFakeTimers()
    const handlers: Array<(payload: SearchErrorEvent) => void> = []
    vi.spyOn(platform, 'onSearchError').mockImplementation((cb) => {
      handlers.push(cb)
      return () => {}
    })
    const searchSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)
    let resolvePdf!: (res: PdfSearchResponse) => void
    vi.spyOn(platform, 'metadataSearchPdf').mockImplementation(
      () =>
        new Promise<PdfSearchResponse>((resolve) => {
          resolvePdf = resolve
        }),
    )
    const fakeManager = {
      cards: [
        {
          kind: 'markdown',
          path: () => '/ws/notes.md',
          view: { state: { doc: { toString: () => 'attention notes' } } },
        },
      ],
      open: vi.fn(),
    } as unknown as CardManager

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={fakeManager} />)
    })

    const input = container.querySelector<HTMLInputElement>('.wb-searchinput')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(input, 'attention')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    // The open document matches, so there is a row to hide.
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(1)

    const requestId = searchSpy.mock.calls[0][0]
    act(() => {
      handlers[0]({ requestId, error: 'invalid query: regex parse error' })
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      t('search.failed', { message: 'invalid query: regex parse error' }),
    )
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)

    // The PDF query of the same request resolves afterwards and must stay hidden.
    await act(async () => {
      resolvePdf({
        results: [
          {
            documentId: 'doc-1',
            path: '/ws/papers/transformer.pdf',
            totalInFile: 1,
            matches: [
              {
                kind: 'page',
                page: 7,
                snippet: 'Self-attention mechanism',
                ranges: [[5, 14]],
                clippedStart: false,
                clippedEnd: false,
              },
            ],
          },
        ],
        truncated: false,
        regexSkipped: false,
      })
      await Promise.resolve()
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)
  })

  it('searches open documents with the same trimmed query it sends to the backend', async () => {
    vi.useFakeTimers()
    const searchSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)
    vi.spyOn(platform, 'metadataSearchPdf').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: true,
    })
    const docToString = vi.fn(() => 'attention notes')
    const fakeManager = {
      cards: [
        {
          kind: 'markdown',
          path: () => '/ws/notes.md',
          view: { state: { doc: { toString: docToString } } },
        },
      ],
      open: vi.fn(),
    } as unknown as CardManager

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={fakeManager} />)
    })

    // In regex mode the trailing space would otherwise be part of the pattern.
    const regexBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.wb-searchtoggle'),
    )[1]
    act(() => {
      regexBtn.click()
    })
    const input = container.querySelector<HTMLInputElement>('.wb-searchinput')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(input, 'att ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })

    expect(searchSpy).toHaveBeenCalledWith(
      expect.any(Number),
      '/ws',
      'att',
      { caseSensitive: false, regex: true, wholeWord: false },
      ['/ws/notes.md'],
    )
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(1)

    // Another trailing space leaves the trimmed query unchanged, so the open
    // documents must not be read again.
    const reads = docToString.mock.calls.length
    act(() => {
      setValue.call(input, 'att  ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(docToString).toHaveBeenCalledTimes(reads)
  })

  it('supports idle state hint chips, clear button, per-file & collapse-all toggles, relative dir labels, and active hit card (Issue #274)', async () => {
    vi.useFakeTimers()
    vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)
    vi.spyOn(platform, 'metadataSearchPdf').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: false,
    })
    vi.spyOn(platform, 'metadataSearchEpub').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: false,
    })

    const fakeManager = {
      cards: [
        {
          kind: 'markdown',
          path: () => '/ws/docs/arch.md',
          onDocChanges: () => () => {},
          view: {
            state: { doc: { toString: () => 'Single model overview\nAnother single model line' } },
          },
        },
        {
          kind: 'markdown',
          path: () => '/ws/notes.md',
          onDocChanges: () => () => {},
          view: { state: { doc: { toString: () => 'Root single model note' } } },
        },
      ],
      open: vi.fn(async () => null),
    } as unknown as CardManager

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={fakeManager} />)
    })

    // Initial idle state shows search card + 3 capability chips + no clear button
    expect(container.querySelector('[data-testid="search-idle"]')).not.toBeNull()
    expect(container.querySelectorAll('.wb-search-idle-chip')).toHaveLength(3)
    expect(container.querySelector('.wb-searchclear')).toBeNull()

    const input = container.querySelector<HTMLInputElement>('.wb-searchinput')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(input, 'single model')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })

    // Clear button appears, idle state hides, relative dir label omits root prefix
    expect(container.querySelector('[data-testid="search-idle"]')).toBeNull()
    expect(container.querySelector('.wb-searchclear')).not.toBeNull()
    const fileHeaders = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.wb-searchfilename'),
    )
    expect(fileHeaders).toHaveLength(2)
    expect(fileHeaders[0].querySelector('.wb-searchfilepath')?.textContent).toBe('docs/')
    expect(fileHeaders[0].getAttribute('title')).toBe('/ws/docs/arch.md')
    expect(fileHeaders[0].querySelector('.wb-md-badge-icon')).not.toBeNull()
    expect(fileHeaders[1].querySelector('.wb-searchfilepath')).toBeNull()

    // Clicking a hit activates its floating card + jump arrow
    const hits = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchmatch'))
    expect(hits).toHaveLength(3)
    await act(async () => {
      hits[0].click()
      await Promise.resolve()
    })
    expect(hits[0].classList.contains('active')).toBe(true)
    expect(hits[0].querySelector('.wb-searchmatch-arrow')).not.toBeNull()
    expect(hits[1].classList.contains('active')).toBe(false)

    // Collapsing first file hides its 2 matches while keeping second file expanded
    act(() => fileHeaders[0].click())
    expect(fileHeaders[0].getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(1)

    // Collapse all -> 0 visible matches; Expand all -> 3 visible matches
    const collapseAllBtn = container.querySelector<HTMLButtonElement>('.wb-search-collapseall')!
    expect(collapseAllBtn.textContent).toBe(t('search.collapseAll'))
    act(() => collapseAllBtn.click())
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)
    expect(collapseAllBtn.textContent).toBe(t('search.expandAll'))
    act(() => collapseAllBtn.click())
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(3)

    // Clear button resets query back to idle state
    act(() => {
      container!.querySelector<HTMLButtonElement>('.wb-searchclear')!.click()
    })
    expect(input.value).toBe('')
    expect(container.querySelector('[data-testid="search-idle"]')).not.toBeNull()
  })
})

describe('SearchPanel live open-card sync and safe jump (Issue #224)', () => {
  let container: HTMLDivElement | null = null
  let editorHost: HTMLDivElement | null = null
  let root: Root | null = null
  const cardsToDispose: MarkdownCard[] = []

  beforeEach(() => {
    if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () =>
        ({
          length: 0,
          item: () => null,
          [Symbol.iterator]: function* () {},
        }) as unknown as DOMRectList
    }
    setLocale('en')
    setUi({ workspaceRoot: '/ws', sidebarOpen: true, focusMode: false })
    vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)
    vi.spyOn(platform, 'metadataSearchPdf').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: false,
    })
    vi.spyOn(platform, 'metadataSearchEpub').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: false,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    while (cardsToDispose.length > 0) cardsToDispose.pop()!.dispose()
    container?.remove()
    container = null
    editorHost?.remove()
    editorHost = null
    setUi({ workspaceRoot: null, sidebarOpen: true, focusMode: false })
    resetLocaleForTests()
    vi.restoreAllMocks()
  })

  function mountMarkdownCard(path: string, text: string): MarkdownCard {
    if (!editorHost) {
      editorHost = document.createElement('div')
      document.body.appendChild(editorHost)
    }
    const card = new MarkdownCard({ platform: browserPlatform, notify: () => {} }, { path, text })
    card.mount(editorHost)
    cardsToDispose.push(card)
    return card
  }

  function makeLiveManager(initialCards: CardInstance[]) {
    const listeners = new Set<() => void>()
    const mgr = {
      cards: [...initialCards],
      onChange(cb: () => void) {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      notifyChange() {
        for (const l of Array.from(listeners)) l()
      },
      open: vi.fn(async (p: string) => mgr.cards.find((c) => c.path() === p) ?? null),
    }
    return mgr
  }

  function typeQuery(rootEl: HTMLElement, value: string): void {
    const input = rootEl.querySelector<HTMLInputElement>('.wb-searchinput')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('tracks 0 -> 1 -> 0 matches under the same query across edits and undo without disk rescans', async () => {
    vi.useFakeTimers()
    const searchWorkspaceSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)
    const card = mountMarkdownCard('/ws/note.md', '段落一\n段落二')
    const mgr = makeLiveManager([card])

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    typeQuery(container, 'Frost42')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(searchWorkspaceSpy).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)

    // Append a match without changing the search query: 0 -> 1 after idle refresh.
    act(() => {
      const len = card.view.state.doc.length
      card.view.dispatch({ changes: { from: len, insert: ' abc Frost42' } })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(1)
    expect(container.querySelector('.wb-searchhit')?.textContent).toBe('Frost42')
    expect(container.querySelector('.wb-searchsummary')?.textContent).toContain(
      tn('unit.matches', 1),
    )
    // Editing an open card must never trigger a workspace disk rescan.
    expect(searchWorkspaceSpy).toHaveBeenCalledTimes(1)

    // Undo removes the match: 1 -> 0 after idle refresh.
    act(() => {
      expect(undo(card.view)).toBe(true)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)
    expect(container.querySelector('.wb-searchsummary')?.textContent).toContain(
      tn('unit.matches', 0),
    )
    expect(searchWorkspaceSpy).toHaveBeenCalledTimes(1)
  })

  it('handles shortened last line and immediate click on stale hit before refresh without RangeError or wrong selection', async () => {
    vi.useFakeTimers()
    const card = mountMarkdownCard('/ws/note.md', '段落一\n段落二 abc Frost42')
    const mgr = makeLiveManager([card])

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    typeQuery(container, 'Frost42')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    const staleRow = container.querySelector<HTMLElement>('.wb-searchmatch')
    expect(staleRow).not.toBeNull()

    // Shorten the last line (no trailing newline) and keep cursor at offset 2.
    act(() => {
      const line2 = card.view.state.doc.line(2)
      card.view.dispatch({
        changes: { from: line2.from, to: line2.to, insert: '段落二' },
        selection: { anchor: 2 },
      })
    })
    const selectionBeforeClick = card.view.state.selection.main

    // Immediately click the stale row BEFORE the 300ms idle debounce fires.
    await act(async () => {
      staleRow!.click()
      await Promise.resolve()
    })

    // No RangeError, selection stays untouched (not clamped to end of "段落二"),
    // no wrong highlight, and stale row immediately disappears.
    expect(card.view.state.selection.main.from).toBe(selectionBeforeClick.from)
    expect(card.view.state.selection.main.to).toBe(selectionBeforeClick.to)
    expect(card.view.dom.querySelector('.wb-searchflash-line')).toBeNull()
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)
  })

  it('relocates accurately when lines are inserted before a hit (both before and after idle refresh)', async () => {
    vi.useFakeTimers()
    const card = mountMarkdownCard('/ws/note.md', '第一行\n段落二 abc Frost42')
    const mgr = makeLiveManager([card])

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    typeQuery(container, 'Frost42')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(container.querySelector('.wb-searchlineno')?.textContent).toBe('2')
    const staleRow = container.querySelector<HTMLElement>('.wb-searchmatch')!

    // Insert 3 lines before the hit so it shifts from line 2 to line 5.
    act(() => {
      card.view.dispatch({ changes: { from: 0, insert: 'A\nB\nC\n' } })
    })

    // Click immediately BEFORE idle refresh: must select exact "Frost42" on line 5
    // and refresh the displayed line number to 5.
    await act(async () => {
      staleRow.click()
      await Promise.resolve()
    })
    const sel = card.view.state.selection.main
    expect(card.view.state.sliceDoc(sel.from, sel.to)).toBe('Frost42')
    expect(card.view.state.doc.lineAt(sel.from).number).toBe(5)
    expect(container.querySelector('.wb-searchlineno')?.textContent).toBe('5')

    // Insert 2 more lines and wait for idle refresh -> line number updates to 7 automatically.
    act(() => {
      card.view.dispatch({ changes: { from: 0, insert: 'D\nE\n' } })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(container.querySelector('.wb-searchlineno')?.textContent).toBe('7')
    await act(async () => {
      container!.querySelector<HTMLElement>('.wb-searchmatch')!.click()
      await Promise.resolve()
    })
    const sel2 = card.view.state.selection.main
    expect(card.view.state.sliceDoc(sel2.from, sel2.to)).toBe('Frost42')
    expect(card.view.state.doc.lineAt(sel2.from).number).toBe(7)
  })

  it('deduplicates open cards against disk hits and suppresses late disk responses after match deletion', async () => {
    vi.useFakeTimers()
    const resultHandlers: Array<(payload: SearchResultEvent) => void> = []
    vi.spyOn(platform, 'onSearchResult').mockImplementation((cb) => {
      resultHandlers.push(cb)
      return () => {}
    })
    const searchSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)

    // Initially note.md is NOT open; disk search returns a hit for note.md.
    const mgr = makeLiveManager([])
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    typeQuery(container, 'Frost42')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    const reqId = searchSpy.mock.calls[0][0]
    act(() => {
      resultHandlers[0]({
        requestId: reqId,
        path: '/ws/note.md',
        totalInFile: 1,
        matches: [{ line: '段落二 abc Frost42', lineNumber: 2, ranges: [[8, 15]] }],
      })
    })
    expect(container.querySelectorAll('.wb-searchfile')).toHaveLength(1)

    // Now open note.md as a live MarkdownCard -> no duplicate row.
    const card = mountMarkdownCard('/ws/note.md', '段落一\n段落二 abc Frost42')
    act(() => {
      mgr.cards.push(card)
      mgr.notifyChange()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(container.querySelectorAll('.wb-searchfile')).toHaveLength(1)
    expect(container.querySelector('.wb-searchfile')?.getAttribute('data-source')).toBe('open')

    // Delete Frost42 in the open card (unsaved) -> matches drop to 0.
    act(() => {
      const line2 = card.view.state.doc.line(2)
      card.view.dispatch({ changes: { from: line2.from, to: line2.to, insert: '段落二' } })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)

    // A late-arriving disk search event for the open file must NOT resurrect the deleted match.
    act(() => {
      resultHandlers[0]({
        requestId: reqId,
        path: '/ws/note.md',
        totalInFile: 1,
        matches: [{ line: '段落二 abc Frost42', lineNumber: 2, ranges: [[8, 15]] }],
      })
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)
  })

  it('performs zero per-keystroke doc.toString or scan during continuous typing, and skips work while hidden', async () => {
    vi.useFakeTimers()
    const card = mountMarkdownCard('/ws/long.md', 'line\n'.repeat(200) + 'tail')
    const mgr = makeLiveManager([card])

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    typeQuery(container, 'Frost42')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })

    const toStringSpy = vi.spyOn(Text.prototype, 'toString')
    const iterLinesSpy = vi.spyOn(Text.prototype, 'iterLines')

    // Simulate 15 rapid keystrokes spaced 50ms apart (continuous typing).
    for (let i = 0; i < 15; i++) {
      act(() => {
        const len = card.view.state.doc.length
        card.view.dispatch({ changes: { from: len, insert: 'a' } })
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
    }
    // Zero doc.toString and zero SearchPanel iterLines scans during continuous typing!
    expect(toStringSpy).not.toHaveBeenCalled()
    expect(iterLinesSpy).not.toHaveBeenCalled()

    // Once typing pauses past MarkdownCard's 300ms idle debounce + coalesce window,
    // SearchPanel scans once via iterLines (no disk rescan).
    const searchWorkspaceSpy = vi.spyOn(platform, 'searchWorkspace')
    searchWorkspaceSpy.mockClear()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(iterLinesSpy).toHaveBeenCalledTimes(1)
    expect(searchWorkspaceSpy).not.toHaveBeenCalled()

    // While sidebar is collapsed, edits perform zero scans until reopened.
    iterLinesSpy.mockClear()
    act(() => {
      setUi({ sidebarOpen: false })
    })
    act(() => {
      const len = card.view.state.doc.length
      card.view.dispatch({ changes: { from: len, insert: ' Frost42' } })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(iterLinesSpy).not.toHaveBeenCalled()

    // Re-opening the sidebar refreshes immediately and shows the newly typed hit.
    act(() => {
      setUi({ sidebarOpen: true })
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(1)
    expect(container.querySelector('.wb-searchhit')?.textContent).toBe('Frost42')
  })

  it('re-checks affected disk file when closing unmodified, discarding edits, or saving deletions (1, 1, 0) without full workspace rescan', async () => {
    vi.useFakeTimers()
    const diskFiles = new Map<string, string>([['/ws/Plain.md', 'Hello needle']])
    const readSpy = vi.spyOn(platform, 'readTextFile').mockImplementation(async (p) => {
      const content = diskFiles.get(p)
      if (content === undefined) throw new Error('ENOENT')
      return content
    })
    const resultHandlers: Array<(payload: SearchResultEvent) => void> = []
    vi.spyOn(platform, 'onSearchResult').mockImplementation((cb) => {
      resultHandlers.push(cb)
      return () => {}
    })
    const searchSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)

    const mgr = makeLiveManager([])
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    // 1. Search `needle` -> disk hit for closed Plain.md.
    typeQuery(container, 'needle')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    const reqId = searchSpy.mock.calls[0][0]
    act(() => {
      resultHandlers[0]({
        requestId: reqId,
        path: '/ws/Plain.md',
        totalInFile: 1,
        matches: [{ line: 'Hello needle', lineNumber: 1, ranges: [[6, 12]] }],
      })
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(1)

    // Case (a): open Plain.md, then close unmodified -> must stay 1 match (disk re-checked, no workspace rescan).
    const cardA = mountMarkdownCard('/ws/Plain.md', diskFiles.get('/ws/Plain.md')!)
    act(() => {
      mgr.cards.push(cardA)
      mgr.notifyChange()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(container.querySelector('.wb-searchfile')?.getAttribute('data-source')).toBe('open')
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(1)

    await act(async () => {
      mgr.cards = []
      mgr.notifyChange()
      await vi.advanceTimersByTimeAsync(100)
      await Promise.resolve()
    })
    expect(readSpy).toHaveBeenCalledWith('/ws/Plain.md')
    expect(searchSpy).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(1)
    expect(container.querySelector('.wb-searchfile')?.getAttribute('data-source')).toBe('disk')

    // Case (b): open Plain.md, delete match in memory (0 while open), discard & close -> disk still has match (1).
    const cardB = mountMarkdownCard('/ws/Plain.md', diskFiles.get('/ws/Plain.md')!)
    act(() => {
      mgr.cards.push(cardB)
      mgr.notifyChange()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    act(() => {
      cardB.view.dispatch({
        changes: { from: 0, to: cardB.view.state.doc.length, insert: 'Hello' },
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)

    await act(async () => {
      mgr.cards = []
      mgr.notifyChange()
      await vi.advanceTimersByTimeAsync(100)
      await Promise.resolve()
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(1)

    // Case (c): open Plain.md, delete match, save to disk, then close -> stays 0 (never restores stale cache!).
    const cardC = mountMarkdownCard('/ws/Plain.md', diskFiles.get('/ws/Plain.md')!)
    act(() => {
      mgr.cards.push(cardC)
      mgr.notifyChange()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    act(() => {
      cardC.view.dispatch({
        changes: { from: 0, to: cardC.view.state.doc.length, insert: 'Hello' },
      })
    })
    diskFiles.set('/ws/Plain.md', 'Hello')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)

    await act(async () => {
      mgr.cards = []
      mgr.notifyChange()
      await vi.advanceTimersByTimeAsync(100)
      await Promise.resolve()
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)
    expect(searchSpy).toHaveBeenCalledTimes(1)
  })

  it('keeps Chinese whole-word disk hits valid on click and selects exact Chinese match without clearing results', async () => {
    vi.useFakeTimers()
    const resultHandlers: Array<(payload: SearchResultEvent) => void> = []
    vi.spyOn(platform, 'onSearchResult').mockImplementation((cb) => {
      resultHandlers.push(cb)
      return () => {}
    })
    const searchSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)

    const cnCard = mountMarkdownCard('/ws/CN.md', '说明\n中文\n「中文」\n这是中文词')
    const mgr = makeLiveManager([])
    mgr.open = vi.fn(async (p: string) => {
      if (p === '/ws/CN.md' && !mgr.cards.includes(cnCard)) {
        mgr.cards.push(cnCard)
        mgr.notifyChange()
      }
      return cnCard
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    // Enable whole-word toggle (3rd toggle button: Aa, .*, ⌈w⌉).
    const wholeWordBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.wb-searchtoggle'),
    )[2]
    act(() => {
      wholeWordBtn.click()
    })
    typeQuery(container, '中文')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    const reqId = searchSpy.mock.calls[0][0]
    // Simulate Rust search_file UTF-16 output for CN.md (lines 2 and 3, excluding line 4).
    act(() => {
      resultHandlers[0]({
        requestId: reqId,
        path: '/ws/CN.md',
        totalInFile: 2,
        matches: [
          {
            line: '中文',
            lineNumber: 2,
            ranges: [[0, 2]],
            clipped: false,
            clippedStart: false,
            clippedEnd: false,
            snippetOffset: 0,
          },
          {
            line: '「中文」',
            lineNumber: 3,
            ranges: [[1, 3]],
            clipped: false,
            clippedStart: false,
            clippedEnd: false,
            snippetOffset: 0,
          },
        ],
      })
    })
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchmatch'))
    expect(rows).toHaveLength(2)
    expect(rows[0].querySelector('.wb-searchhit')?.textContent).toBe('中文')
    expect(rows[1].querySelector('.wb-searchhit')?.textContent).toBe('中文')

    // Clicking line 2 hit opens CN.md, selects exact "中文" on line 2, and preserves both matches.
    await act(async () => {
      rows[0].click()
      await vi.advanceTimersByTimeAsync(100)
      await Promise.resolve()
    })
    const sel = cnCard.view.state.selection.main
    expect(cnCard.view.state.sliceDoc(sel.from, sel.to)).toBe('中文')
    expect(cnCard.view.state.doc.lineAt(sel.from).number).toBe(2)
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(2)
    expect(container.querySelector('.wb-searchsummary')?.textContent).toContain(
      tn('unit.matches', 2),
    )
  })

  it('never jumps to the wrong paragraph when multiple paragraphs share the query across insert-above, delete-above, and delete-target', async () => {
    vi.useFakeTimers()
    const card = mountMarkdownCard('/ws/multi.md', 'A Frost42\nB Frost42')
    const mgr = makeLiveManager([card])

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    typeQuery(container, 'Frost42')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    let rows = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchmatch'))
    expect(rows).toHaveLength(2)

    // 1. Insert `Intro\n` at top; immediately click stale B row (old line 2) BEFORE idle refresh.
    // Must jump to line 3 ("B Frost42"), NOT line 2 ("A Frost42")!
    act(() => {
      card.view.dispatch({ changes: { from: 0, insert: 'Intro\n' } })
    })
    await act(async () => {
      rows[1].click()
      await Promise.resolve()
    })
    let sel = card.view.state.selection.main
    expect(card.view.state.sliceDoc(sel.from, sel.to)).toBe('Frost42')
    expect(card.view.state.doc.lineAt(sel.from).number).toBe(3)
    expect(card.view.state.doc.lineAt(sel.from).text).toBe('B Frost42')
    expect(
      Array.from(container.querySelectorAll('.wb-searchlineno')).map((el) => el.textContent),
    ).toEqual(['2', '3'])

    // 2. Delete `Intro\n` above; immediately click stale B row (old line 3) BEFORE idle refresh.
    // Must jump to line 2 ("B Frost42").
    rows = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchmatch'))
    act(() => {
      card.view.dispatch({ changes: { from: 0, to: 6, insert: '' } })
    })
    await act(async () => {
      rows[1].click()
      await Promise.resolve()
    })
    sel = card.view.state.selection.main
    expect(card.view.state.sliceDoc(sel.from, sel.to)).toBe('Frost42')
    expect(card.view.state.doc.lineAt(sel.from).number).toBe(2)
    expect(card.view.state.doc.lineAt(sel.from).text).toBe('B Frost42')

    // 3. Add a third paragraph C Frost42, wait for refresh, then delete B so C shifts into line 2.
    // Clicking stale B BEFORE idle refresh must NOT select/flash C; it must only refresh the list!
    act(() => {
      card.view.dispatch({
        changes: { from: card.view.state.doc.length, insert: '\nC Frost42' },
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    rows = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchmatch'))
    expect(rows).toHaveLength(3)

    act(() => {
      const line2 = card.view.state.doc.line(2)
      card.view.dispatch({
        changes: { from: line2.from, to: line2.to + 1, insert: '' },
        selection: { anchor: 0 },
      })
    })
    await act(async () => {
      rows[1].click()
      await Promise.resolve()
    })
    // Selection stays untouched at anchor 0 (NOT jumping to C on line 2), no flash, list refreshed to A + C.
    expect(card.view.state.selection.main.from).toBe(0)
    expect(card.view.state.selection.main.to).toBe(0)
    expect(card.view.dom.querySelector('.wb-searchflash-line')).toBeNull()
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(2)
    expect(
      Array.from(container.querySelectorAll('.wb-searchlinetext')).map((el) => el.textContent),
    ).toEqual(['A Frost42', 'C Frost42'])
  })

  it.each([true, false])(
    'maps pending clicks across an idle refresh (target deleted: %s)',
    async (deleted) => {
      vi.useFakeTimers()
      const card = mountMarkdownCard('/ws/slow.md', 'A Frost42\nB Frost42\nC Frost42')
      const mgr = makeLiveManager([card])
      let release!: () => void
      const pending = new Promise<void>((resolve) => {
        release = resolve
      })
      mgr.open.mockImplementationOnce(async () => {
        await pending
        return card
      })
      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)
      act(() => root!.render(<SearchPanel manager={mgr as unknown as CardManager} />))
      typeQuery(container, 'Frost42')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250)
      })
      act(() => {
        container!.querySelectorAll<HTMLElement>('.wb-searchmatch')[1].click()
      })
      act(() => {
        const doc = card.view.state.doc
        const changes = deleted
          ? { from: doc.line(2).from, to: doc.line(3).from }
          : { from: 0, insert: 'Intro\n' }
        card.view.dispatch({ changes, selection: { anchor: 0 } })
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })
      act(() => {
        card.view.dispatch({ changes: { from: 0, insert: 'x' }, selection: { anchor: 0 } })
      })
      await act(async () => {
        release()
        await pending
      })
      const sel = card.view.state.selection.main
      if (deleted) {
        expect([sel.from, sel.to]).toEqual([0, 0])
        expect(card.view.dom.querySelector('.wb-searchflash-line')).toBeNull()
        expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(2)
      } else {
        expect(card.view.state.doc.lineAt(sel.from).text).toBe('B Frost42')
        expect(card.view.state.sliceDoc(sel.from, sel.to)).toBe('Frost42')
        expect(card.view.dom.querySelector('.wb-searchflash-line')?.textContent).toBe('B Frost42')
      }
    },
  )

  it('rejects stale B click when B2 Frost42 shifts into line 2, while preserving same-line offset via CM6 ChangeDesc', async () => {
    vi.useFakeTimers()
    const card = mountMarkdownCard('/ws/b2.md', 'A Frost42\nB Frost42\nB2 Frost42')
    const mgr = makeLiveManager([card])

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    typeQuery(container, 'Frost42')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchmatch'))
    expect(rows).toHaveLength(3)

    // Delete line 2 ("B Frost42\n") so "B2 Frost42" shifts into line 2.
    act(() => {
      const line2 = card.view.state.doc.line(2)
      card.view.dispatch({
        changes: { from: line2.from, to: line2.to + 1, insert: '' },
        selection: { anchor: 0 },
      })
    })

    // Immediately click stale B row BEFORE idle refresh: must NOT select B2's Frost42!
    await act(async () => {
      rows[1].click()
      await Promise.resolve()
    })
    expect(card.view.state.selection.main.from).toBe(0)
    expect(card.view.state.selection.main.to).toBe(0)
    expect(card.view.dom.querySelector('.wb-searchflash-line')).toBeNull()
    expect(
      Array.from(container.querySelectorAll('.wb-searchlinetext')).map((el) => el.textContent),
    ).toEqual(['A Frost42', 'B2 Frost42'])

    // Same-line edit before B2's Frost42: immediate stale click BEFORE idle refresh maps accurately via ChangeDesc!
    const refreshedRows = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchmatch'))
    act(() => {
      const line2 = card.view.state.doc.line(2)
      card.view.dispatch({ changes: { from: line2.from, insert: 'prefix ' } })
    })
    await act(async () => {
      refreshedRows[1].click()
      await Promise.resolve()
    })
    const sel = card.view.state.selection.main
    expect(card.view.state.sliceDoc(sel.from, sel.to)).toBe('Frost42')
    expect(card.view.state.doc.lineAt(sel.from).text).toBe('prefix B2 Frost42')
  })

  it('renders exact UTF-16 marks and selects exact ranges on first click for front-clipped, tail-clipped, and mixed CJK/ASCII multi-hit disk results', async () => {
    vi.useFakeTimers()
    const resultHandlers: Array<(payload: SearchResultEvent) => void> = []
    vi.spyOn(platform, 'onSearchResult').mockImplementation((cb) => {
      resultHandlers.push(cb)
      return () => {}
    })
    const searchSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)

    const longLine = `${'中'.repeat(120)} Orbit95 结尾`
    const longCard = mountMarkdownCard('/ws/Long.md', `说明\n${longLine}`)
    const tailCard = mountMarkdownCard('/ws/Tail.md', `Orbit95 ${'中'.repeat(120)}`)
    const mixedCard = mountMarkdownCard('/ws/Mixed.md', '说明\n中文测试 Spark89 Spark89')
    const byPath = new Map([
      ['/ws/Long.md', longCard],
      ['/ws/Tail.md', tailCard],
      ['/ws/Mixed.md', mixedCard],
    ])
    const mgr = makeLiveManager([])
    mgr.open = vi.fn(async (p: string) => {
      const c = byPath.get(p) ?? null
      if (c && !mgr.cards.includes(c)) {
        mgr.cards.push(c)
        mgr.notifyChange()
      }
      return c
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    // 1. Front-clipped Long.md + Tail-clipped Tail.md
    typeQuery(container, 'Orbit95')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    const req1 = searchSpy.mock.calls[0][0]
    act(() => {
      resultHandlers[0]({
        requestId: req1,
        path: '/ws/Long.md',
        totalInFile: 1,
        matches: [
          {
            line: `${'中'.repeat(13)} Orbit95 结尾`,
            lineNumber: 2,
            ranges: [[14, 21]],
            clipped: true,
            clippedStart: true,
            clippedEnd: false,
            snippetOffset: 107,
          },
        ],
      })
      resultHandlers[0]({
        requestId: req1,
        path: '/ws/Tail.md',
        totalInFile: 1,
        matches: [
          {
            line: `Orbit95 ${'中'.repeat(90)}`,
            lineNumber: 1,
            ranges: [[0, 7]],
            clipped: false,
            clippedStart: false,
            clippedEnd: true,
            snippetOffset: 0,
          },
        ],
      })
    })
    const orbitRows = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchmatch'))
    expect(orbitRows).toHaveLength(2)
    expect(orbitRows[0].querySelector('.wb-searchhit')?.textContent).toBe('Orbit95')
    expect(orbitRows[1].querySelector('.wb-searchhit')?.textContent).toBe('Orbit95')

    // First click on Long.md selects exact [124, 131) ("Orbit95")
    await act(async () => {
      orbitRows[0].click()
      await vi.advanceTimersByTimeAsync(100)
      await Promise.resolve()
    })
    expect(longCard.view.state.selection.main.from).toBe(124)
    expect(longCard.view.state.selection.main.to).toBe(131)
    expect(longCard.view.state.sliceDoc(124, 131)).toBe('Orbit95')

    // First click on Tail.md selects exact [0, 7) ("Orbit95")
    const tailRow = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchfile'))
      .find((el) => el.textContent?.includes('Tail.md'))!
      .querySelector<HTMLElement>('.wb-searchmatch')!
    await act(async () => {
      tailRow.click()
      await vi.advanceTimersByTimeAsync(100)
      await Promise.resolve()
    })
    expect(tailCard.view.state.selection.main.from).toBe(0)
    expect(tailCard.view.state.selection.main.to).toBe(7)

    // 2. Mixed CJK + ASCII multi-hit: "中文测试 Spark89 Spark89"
    typeQuery(container, 'Spark89')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    const req2 = searchSpy.mock.calls[1][0]
    act(() => {
      resultHandlers[0]({
        requestId: req2,
        path: '/ws/Mixed.md',
        totalInFile: 2,
        matches: [
          {
            line: '中文测试 Spark89 Spark89',
            lineNumber: 2,
            ranges: [
              [5, 12],
              [13, 20],
            ],
            clipped: false,
            clippedStart: false,
            clippedEnd: false,
            snippetOffset: 0,
          },
        ],
      })
    })
    const mixedMarks = Array.from(container.querySelectorAll<HTMLElement>('.wb-searchhit')).map(
      (el) => el.textContent,
    )
    expect(mixedMarks).toEqual(['Spark89', 'Spark89'])

    // First click selects the FIRST Spark89 at [8, 15)
    const mixedRow = container.querySelector<HTMLElement>('.wb-searchmatch')!
    await act(async () => {
      mixedRow.click()
      await vi.advanceTimersByTimeAsync(100)
      await Promise.resolve()
    })
    expect(mixedCard.view.state.selection.main.from).toBe(8)
    expect(mixedCard.view.state.selection.main.to).toBe(15)
    expect(mixedCard.view.state.sliceDoc(8, 15)).toBe('Spark89')
  })

  it('ignores stale workspace search-result events arriving either before or after single-file disk recheck for the same requestId', async () => {
    vi.useFakeTimers()
    const diskFiles = new Map<string, string>([['/ws/Race.md', 'Hello needle']])
    vi.spyOn(platform, 'readTextFile').mockImplementation(async (p) => diskFiles.get(p) ?? '')
    const resultHandlers: Array<(payload: SearchResultEvent) => void> = []
    vi.spyOn(platform, 'onSearchResult').mockImplementation((cb) => {
      resultHandlers.push(cb)
      return () => {}
    })
    const searchSpy = vi.spyOn(platform, 'searchWorkspace').mockResolvedValue(undefined)

    const mgr = makeLiveManager([])
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<SearchPanel manager={mgr as unknown as CardManager} />)
    })

    // Start search while Race.md is closed (no search-result delivered yet).
    typeQuery(container, 'needle')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    const reqId = searchSpy.mock.calls[0][0]

    // Open Race.md, delete "needle", save new content to disk, and close Race.md.
    const card = mountMarkdownCard('/ws/Race.md', 'Hello needle')
    act(() => {
      mgr.cards.push(card)
      mgr.notifyChange()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    act(() => {
      card.view.dispatch({ changes: { from: 0, to: card.view.state.doc.length, insert: 'Hello' } })
    })
    diskFiles.set('/ws/Race.md', 'Hello')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    await act(async () => {
      mgr.cards = []
      mgr.notifyChange()
      await vi.advanceTimersByTimeAsync(100)
      await Promise.resolve()
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)

    // Order B: late search-result with SAME requestId arrives AFTER single-file recheck -> MUST stay 0!
    act(() => {
      resultHandlers[0]({
        requestId: reqId,
        path: '/ws/Race.md',
        totalInFile: 1,
        matches: [{ line: 'Hello needle', lineNumber: 1, ranges: [[6, 12]] }],
      })
    })
    expect(container.querySelectorAll('.wb-searchmatch')).toHaveLength(0)
  })
})
