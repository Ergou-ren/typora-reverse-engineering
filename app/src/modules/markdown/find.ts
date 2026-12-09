// Find & replace: custom panel over @codemirror/search. Commands are
// registered through the module system (ADR 0002) — the upstream
// searchKeymap is never installed literally.
import { t } from '../../i18n'
import {
  SearchQuery,
  setSearchQuery,
  openSearchPanel,
  closeSearchPanel,
  findNext,
  findPrevious,
  replaceNext,
  replaceAll,
  selectMatches,
  getSearchQuery,
} from '@codemirror/search'
import type { EditorView, Panel } from '@codemirror/view'
import { Text } from '@codemirror/state'
import type { Command, Binding, CommandContext } from '../../commands/types'

const SCOPE = 'module:markdown' as const

/** Whether the replace row should be visible next time the panel opens or
 * updates. Set by the find.open / find.replace commands. */
let replaceRowWanted = false

/** Counts matches of `query` in `doc`, stopping at `cap` (returns cap when
 * the cap is hit — the UI shows "1000+"). Pure; used by the panel (debounced)
 * and directly unit-tested. */
export function countMatches(doc: Text, query: SearchQuery, cap: number): number {
  if (!query.valid || query.search === '') return 0
  let count = 0
  const cursor = query.getCursor(doc)
  for (;;) {
    const next = cursor.next()
    if (next.done) break
    count++
    if (count >= cap) return cap
  }
  return count
}

const COUNT_CAP = 1000
const COUNT_DEBOUNCE_MS = 150

function queryFromInputs(
  searchInput: HTMLInputElement,
  replaceInput: HTMLInputElement,
  caseBox: HTMLInputElement,
  regexBox: HTMLInputElement,
  wordBox: HTMLInputElement,
): SearchQuery {
  return new SearchQuery({
    search: searchInput.value,
    replace: replaceInput.value,
    caseSensitive: caseBox.checked,
    regexp: regexBox.checked,
    wholeWord: wordBox.checked,
  })
}

export function createSearchPanel(view: EditorView): Panel {
  const dom = document.createElement('div')
  dom.className = 'wb-search-panel'

  const searchInput = document.createElement('input')
  searchInput.className = 'wb-search-input'
  searchInput.placeholder = t('find.find')
  searchInput.setAttribute('aria-label', t('find.find'))

  const count = document.createElement('span')
  count.className = 'wb-search-count'

  const prevBtn = document.createElement('button')
  prevBtn.textContent = '↑'
  prevBtn.title = t('find.prevMatch')
  prevBtn.className = 'wb-search-btn'
  const nextBtn = document.createElement('button')
  nextBtn.textContent = '↓'
  nextBtn.title = t('find.nextMatch')
  nextBtn.className = 'wb-search-btn'

  const caseBox = document.createElement('input')
  caseBox.type = 'checkbox'
  caseBox.id = 'wb-search-case'
  const regexBox = document.createElement('input')
  regexBox.type = 'checkbox'
  regexBox.id = 'wb-search-regex'
  const wordBox = document.createElement('input')
  wordBox.type = 'checkbox'
  wordBox.id = 'wb-search-word'
  const mkToggle = (box: HTMLInputElement, label: string, title: string) => {
    const l = document.createElement('label')
    l.className = 'wb-search-toggle'
    l.title = title
    l.append(box, document.createTextNode(label))
    return l
  }

  const closeBtn = document.createElement('button')
  closeBtn.textContent = '×'
  closeBtn.title = t('find.close')
  closeBtn.className = 'wb-search-btn wb-search-close'

  const findRow = document.createElement('div')
  findRow.className = 'wb-search-row'
  findRow.append(
    searchInput,
    count,
    prevBtn,
    nextBtn,
    mkToggle(caseBox, 'Aa', t('find.matchCase')),
    mkToggle(regexBox, '.*', t('find.regex')),
    mkToggle(wordBox, 'W', t('find.wholeWord')),
    closeBtn,
  )

  const replaceInput = document.createElement('input')
  replaceInput.className = 'wb-search-input'
  replaceInput.placeholder = t('find.replace')
  replaceInput.setAttribute('aria-label', t('find.replace'))
  for (const el of [searchInput, replaceInput]) {
    el.autocomplete = 'off'
    el.spellcheck = false
    el.setAttribute('autocorrect', 'off')
    el.setAttribute('autocapitalize', 'off')
  }
  const replaceBtn = document.createElement('button')
  replaceBtn.textContent = t('find.replace')
  replaceBtn.className = 'wb-search-btn wb-search-action'
  const replaceAllBtn = document.createElement('button')
  replaceAllBtn.textContent = t('find.replaceAll')
  replaceAllBtn.title = 'Replace all'
  replaceAllBtn.className = 'wb-search-btn wb-search-action'
  const replaceRow = document.createElement('div')
  replaceRow.className = 'wb-search-row'
  replaceRow.append(replaceInput, replaceBtn, replaceAllBtn)

  dom.append(findRow, replaceRow)

  const commit = () => {
    const q = queryFromInputs(searchInput, replaceInput, caseBox, regexBox, wordBox)
    view.dispatch({ effects: setSearchQuery.of(q) })
    scheduleCount()
  }

  let countTimer: ReturnType<typeof setTimeout> | null = null
  const runCount = () => {
    const q = queryFromInputs(searchInput, replaceInput, caseBox, regexBox, wordBox)
    if (!q.valid || q.search === '') {
      count.textContent = ''
      return
    }
    const n = countMatches(view.state.doc, q, COUNT_CAP)
    count.textContent = n >= COUNT_CAP ? `${COUNT_CAP}+` : String(n)
  }
  const scheduleCount = () => {
    if (countTimer) clearTimeout(countTimer)
    countTimer = setTimeout(runCount, COUNT_DEBOUNCE_MS)
  }

  for (const input of [searchInput, replaceInput]) {
    input.addEventListener('input', commit)
  }
  for (const box of [caseBox, regexBox, wordBox]) {
    box.addEventListener('change', commit)
  }

  const goNext = () => {
    commit()
    findNext(view)
  }
  const goPrev = () => {
    commit()
    findPrevious(view)
  }
  nextBtn.addEventListener('click', goNext)
  prevBtn.addEventListener('click', goPrev)
  replaceBtn.addEventListener('click', () => {
    commit()
    replaceNext(view)
    scheduleCount()
  })
  replaceAllBtn.addEventListener('click', () => {
    commit()
    replaceAll(view)
    scheduleCount()
  })
  closeBtn.addEventListener('click', () => {
    closeSearchPanel(view)
    view.focus()
  })

  // Explicit Tab chain: find → replace (when visible) → Replace → All →
  // find. WKWebView doesn't reliably move focus through form controls on
  // macOS, so the panel owns its focus order.
  const focusables = () => {
    const list: HTMLElement[] = [searchInput]
    if (replaceRowWanted) list.push(replaceInput, replaceBtn, replaceAllBtn)
    return list
  }
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Tab') {
      e.preventDefault()
      const list = focusables()
      const idx = list.indexOf(document.activeElement as HTMLElement)
      const next = list[(idx + (e.shiftKey ? list.length - 1 : 1)) % list.length]
      next.focus()
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.shiftKey) goPrev()
      else goNext()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeSearchPanel(view)
      view.focus()
    }
  }
  searchInput.addEventListener('keydown', onKey)
  replaceInput.addEventListener('keydown', onKey)

  // Initialize inputs from the current query
  const initial = getSearchQuery(view.state)
  if (initial.valid) {
    searchInput.value = initial.search
    replaceInput.value = initial.replace
    caseBox.checked = initial.caseSensitive
    regexBox.checked = initial.regexp
    wordBox.checked = initial.wholeWord
  }

  const applyReplaceVisibility = () => {
    replaceRow.style.display = replaceRowWanted ? '' : 'none'
  }
  applyReplaceVisibility()

  return {
    dom,
    // CM places panels top/bottom by this property — without it the panel is
    // treated as a bottom panel and rendered after the document content.
    get top() {
      return true
    },
    mount() {
      searchInput.focus()
      searchInput.select()
      scheduleCount()
    },
    update() {
      applyReplaceVisibility()
      // The query object in state may have changed (e.g. prefill) — sync
      // inputs when they differ and recount, still debounced.
      const q = getSearchQuery(view.state)
      if (q.valid && q.search !== searchInput.value && document.activeElement !== searchInput) {
        searchInput.value = q.search
      }
      scheduleCount()
    },
  }
}

/** Opens the panel; when the selection is a single-line non-empty range the
 * query is prefilled with it. */
function openPanel(view: EditorView, withReplace: boolean): boolean {
  replaceRowWanted = withReplace
  const { main } = view.state.selection
  if (!main.empty) {
    const fromLine = view.state.doc.lineAt(main.from)
    if (main.to <= fromLine.to) {
      const text = view.state.sliceDoc(main.from, main.to)
      if (text.length > 0) {
        const cur = getSearchQuery(view.state)
        const q = new SearchQuery({
          search: text,
          replace: cur.valid ? cur.replace : '',
          caseSensitive: cur.valid ? cur.caseSensitive : false,
          regexp: cur.valid ? cur.regexp : false,
          wholeWord: cur.valid ? cur.wholeWord : false,
        })
        view.dispatch({ effects: setSearchQuery.of(q) })
      }
    }
  }
  return openSearchPanel(view)
}

interface PdfFindTarget {
  openFind(): boolean
  findNext(): boolean
  findPrevious(): boolean
}

function pdfFindTarget(ctx: CommandContext): PdfFindTarget | null {
  const card = ctx.card
  if (!card || card.kind !== 'pdf') return null
  const candidate = card as typeof card & Partial<PdfFindTarget>
  if (
    typeof candidate.openFind === 'function' &&
    typeof candidate.findNext === 'function' &&
    typeof candidate.findPrevious === 'function'
  ) {
    return candidate as PdfFindTarget
  }
  return null
}

function dispatchFindCommand(
  id: string,
  title: string,
  markdownFn: (view: EditorView) => boolean,
  pdfMethod: keyof PdfFindTarget,
  titleKey: import('../../i18n').Key,
): Command {
  return {
    id,
    title,
    titleKey,
    scope: 'global',
    widgetSafe: true,
    run(ctx) {
      const pdf = pdfFindTarget(ctx)
      if (pdf) return pdf[pdfMethod]()
      if (!ctx.editor) return false
      return markdownFn(ctx.editor)
    },
  }
}

function findCommand(
  id: string,
  title: string,
  fn: (view: EditorView) => boolean,
  titleKey?: import('../../i18n').Key,
): Command {
  return {
    id,
    title,
    titleKey,
    scope: SCOPE,
    widgetSafe: true,
    run(ctx) {
      if (!ctx.editor) return false
      return fn(ctx.editor)
    },
  }
}

export function findCommands(): { commands: Command[]; bindings: Binding[] } {
  const commands: Command[] = [
    dispatchFindCommand(
      'find.open',
      'Find…',
      (v) => openPanel(v, false),
      'openFind',
      'cmd.find.open',
    ),
    findCommand('find.replace', 'Find and Replace…', (v) => openPanel(v, true), 'cmd.find.replace'),
    dispatchFindCommand('find.next', 'Find Next', (v) => findNext(v), 'findNext', 'cmd.find.next'),
    dispatchFindCommand(
      'find.previous',
      'Find Previous',
      (v) => findPrevious(v),
      'findPrevious',
      'cmd.find.previous',
    ),
    findCommand('find.selectAllMatches', 'Select All Matches', (v) => selectMatches(v)),
  ]
  const bindings: Binding[] = [
    { key: 'Mod-f', command: 'find.open' },
    { key: 'Mod-Alt-f', command: 'find.replace' },
    { key: 'Mod-g', command: 'find.next' },
    { key: 'Mod-Shift-g', command: 'find.previous' },
  ]
  return { commands, bindings }
}
