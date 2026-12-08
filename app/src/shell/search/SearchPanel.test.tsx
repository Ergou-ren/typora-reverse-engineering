// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { SearchPanel } from './SearchPanel'
import { platform } from '../../platform'
import { setUi } from '../uiStore'
import { t, setLocale, resetLocaleForTests } from '../../i18n'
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
})
