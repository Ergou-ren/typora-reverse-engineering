// PDF document-find panel. It deliberately reuses the Markdown search
// panel's CSS classes and row layout, minus the replace row and regex toggle
// (PDFs are read-only and document find is plain text).
import { t } from '../../i18n'
import { createDomIcon } from '../../ui/domIcons'

export interface PdfFindPanelState {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
}

export interface PdfFindPanelCallbacks {
  onQueryChange(state: PdfFindPanelState): void
  onNext(): void
  onPrevious(): void
  onClose(): void
}

export interface PdfFindPanel {
  dom: HTMLDivElement
  input: HTMLInputElement
  setCount(current: number, total: number, visible?: boolean): void
  focusInput(): void
}

export function createPdfFindPanel(
  initial: PdfFindPanelState,
  callbacks: PdfFindPanelCallbacks,
): PdfFindPanel {
  const dom = document.createElement('div')
  dom.className = 'wb-search-panel wb-pdf-find-panel'

  const searchInput = document.createElement('input')
  searchInput.className = 'wb-search-input'
  searchInput.placeholder = t('find.find')
  searchInput.setAttribute('aria-label', t('find.find'))
  searchInput.autocomplete = 'off'
  searchInput.spellcheck = false
  searchInput.setAttribute('autocorrect', 'off')
  searchInput.setAttribute('autocapitalize', 'off')
  searchInput.value = initial.query

  const count = document.createElement('span')
  count.className = 'wb-search-count'

  const prevBtn = document.createElement('button')
  prevBtn.type = 'button'
  prevBtn.appendChild(createDomIcon('arrow-up', { size: 14 }))
  prevBtn.title = t('find.prevMatch')
  prevBtn.setAttribute('aria-label', t('find.prevMatch'))
  prevBtn.className = 'wb-search-btn wb-search-iconbtn'

  const nextBtn = document.createElement('button')
  nextBtn.type = 'button'
  nextBtn.appendChild(createDomIcon('arrow-down', { size: 14 }))
  nextBtn.title = t('find.nextMatch')
  nextBtn.setAttribute('aria-label', t('find.nextMatch'))
  nextBtn.className = 'wb-search-btn wb-search-iconbtn'

  const caseBox = document.createElement('input')
  caseBox.type = 'checkbox'
  caseBox.checked = initial.caseSensitive
  const wordBox = document.createElement('input')
  wordBox.type = 'checkbox'
  wordBox.checked = initial.wholeWord

  const mkToggle = (box: HTMLInputElement, label: string, title: string) => {
    const l = document.createElement('label')
    l.className = 'wb-search-toggle'
    l.title = title
    l.append(box, document.createTextNode(label))
    return l
  }

  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.appendChild(createDomIcon('x', { size: 14 }))
  closeBtn.title = t('find.close')
  closeBtn.setAttribute('aria-label', t('find.close'))
  closeBtn.className = 'wb-search-btn wb-search-iconbtn wb-search-close'

  const row = document.createElement('div')
  row.className = 'wb-search-row'
  row.append(
    searchInput,
    count,
    prevBtn,
    nextBtn,
    mkToggle(caseBox, 'Aa', t('find.matchCase')),
    mkToggle(wordBox, 'W', t('find.wholeWord')),
    closeBtn,
  )
  dom.append(row)

  const state = (): PdfFindPanelState => ({
    query: searchInput.value,
    caseSensitive: caseBox.checked,
    wholeWord: wordBox.checked,
  })
  let lastCommittedKey: string | null = null
  const commit = () => {
    const next = state()
    const key = JSON.stringify(next)
    if (key === lastCommittedKey) return
    lastCommittedKey = key
    callbacks.onQueryChange(next)
  }
  const refocusInput = () => searchInput.focus({ preventScroll: true })

  let composing = false
  searchInput.addEventListener('compositionstart', () => {
    composing = true
  })
  searchInput.addEventListener('compositionend', () => {
    composing = false
    commit()
  })
  searchInput.addEventListener('input', () => {
    if (!composing) commit()
  })
  caseBox.addEventListener('change', () => {
    commit()
    refocusInput()
  })
  wordBox.addEventListener('change', () => {
    commit()
    refocusInput()
  })
  nextBtn.addEventListener('click', () => {
    callbacks.onNext()
    refocusInput()
  })
  prevBtn.addEventListener('click', () => {
    callbacks.onPrevious()
    refocusInput()
  })
  closeBtn.addEventListener('click', () => callbacks.onClose())

  dom.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.stopPropagation()
      e.preventDefault()
      if (e.shiftKey) callbacks.onPrevious()
      else callbacks.onNext()
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      e.preventDefault()
      callbacks.onClose()
    }
  })

  return {
    dom,
    input: searchInput,
    setCount(current, total, visible = true) {
      count.textContent = visible ? `${current} / ${total}` : ''
    },
    focusInput() {
      searchInput.focus()
      searchInput.select()
    },
  }
}
