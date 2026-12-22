// Code block copy extraction, opening-fence language rewriting, language
// catalog/search, and floating language picker for hybrid-mode code blocks
// (Issue #60). Pure document helpers have no DOM dependency and are tested
// directly in Node; the floating picker mounts on document.body so it never
// mutates widget DOM observed by CM6 and is never clipped by editor overflow.
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import type { SyntaxNode } from '@lezer/common'
import { t } from '../../i18n'
import { createDomIcon } from '../../ui/domIcons'

export interface LanguageOption {
  /** Canonical Markdown fence tag inserted after ``` (empty string for plain text). */
  tag: string
  /** Human-readable display label. */
  name: string
  /** Lowercased search aliases (includes extensions & alternate names). */
  aliases: readonly string[]
  /** True for the synthetic "Plain Text" entry that clears the fence tag. */
  isPlain?: boolean
}

const PREFERRED_TAG: Record<string, string> = {
  'C++': 'cpp',
  'C#': 'csharp',
  Shell: 'bash',
}

const POPULAR_ORDER: readonly string[] = [
  'typescript',
  'javascript',
  'python',
  'rust',
  'go',
  'java',
  'c',
  'cpp',
  'csharp',
  'bash',
  'json',
  'yaml',
  'html',
  'css',
  'sql',
  'markdown',
  'toml',
  'dockerfile',
  'tsx',
  'jsx',
  'swift',
  'kotlin',
  'ruby',
  'php',
  'xml',
  'latex',
]

let cachedLangEntries: readonly LanguageOption[] | null = null

function buildLanguageEntries(): readonly LanguageOption[] {
  if (cachedLangEntries) return cachedLangEntries
  const entries: LanguageOption[] = []
  const seenTags = new Set<string>()
  for (const desc of languages) {
    const singleTokenAliases = desc.alias.filter((a) => !/\s/.test(a))
    if (singleTokenAliases.length === 0) continue
    const lowerName = desc.name.toLowerCase()
    const tag =
      PREFERRED_TAG[desc.name] ??
      singleTokenAliases.find((a) => a.toLowerCase() === lowerName) ??
      singleTokenAliases[0]
    const normTag = tag.toLowerCase()
    if (seenTags.has(normTag)) continue
    seenTags.add(normTag)
    const aliasSet = new Set<string>()
    aliasSet.add(normTag)
    aliasSet.add(lowerName)
    for (const a of desc.alias) aliasSet.add(a.toLowerCase())
    for (const ext of desc.extensions) aliasSet.add(ext.toLowerCase())
    entries.push({
      tag: normTag,
      name: desc.name,
      aliases: Array.from(aliasSet),
    })
  }
  const rank = new Map<string, number>()
  POPULAR_ORDER.forEach((tag, idx) => rank.set(tag, idx))
  entries.sort((a, b) => {
    const ra = rank.get(a.tag)
    const rb = rank.get(b.tag)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra !== undefined) return -1
    if (rb !== undefined) return 1
    return a.name.localeCompare(b.name)
  })
  cachedLangEntries = entries
  return entries
}

/** Returns the full language catalog (Plain Text first, then popular languages,
 * then the remaining CodeMirror-supported languages alphabetically). */
export function getLanguageCatalog(plainTextLabel = t('codeblock.plainText')): LanguageOption[] {
  return [
    {
      tag: '',
      name: plainTextLabel,
      aliases: ['plain', 'text', 'plaintext', 'none'],
      isPlain: true,
    },
    ...buildLanguageEntries(),
  ]
}

/** Extracts the leading whitespace-delimited language token from a fence info string. */
export function fenceLanguageToken(info: string): string {
  const m = /^\S+/.exec(info.trim())
  return m ? m[0] : ''
}

/** True when `option` corresponds to the fence's current language token. */
export function matchesCurrentLanguage(option: LanguageOption, currentToken: string): boolean {
  const norm = currentToken.trim().toLowerCase()
  if (!norm) return option.tag === ''
  if (option.tag === '') return false
  if (option.tag === norm || option.name.toLowerCase() === norm) return true
  return option.aliases.includes(norm)
}

/** Filters and ranks language options by search query (exact > prefix > substring). */
export function filterLanguages(
  options: readonly LanguageOption[],
  query: string,
): LanguageOption[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...options]
  const scored: { option: LanguageOption; rank: number; index: number }[] = []
  for (let i = 0; i < options.length; i++) {
    const opt = options[i]
    const nameLower = opt.name.toLowerCase()
    const tagLower = opt.tag.toLowerCase()
    let best = 3
    if (tagLower === q || nameLower === q || opt.aliases.includes(q)) {
      best = 0
    } else if (
      (tagLower !== '' && tagLower.startsWith(q)) ||
      nameLower.startsWith(q) ||
      opt.aliases.some((a) => a.startsWith(q))
    ) {
      best = 1
    } else if (
      nameLower.includes(q) ||
      (tagLower !== '' && tagLower.includes(q)) ||
      opt.aliases.some((a) => a.includes(q))
    ) {
      best = 2
    }
    if (best < 3) scored.push({ option: opt, rank: best, index: i })
  }
  scored.sort((a, b) => a.rank - b.rank || a.index - b.index)
  return scored.map((s) => s.option)
}

/** Locates the `FencedCode` syntax node whose opening fence lies on the same line as `pos`. */
export function findFencedCodeAt(state: EditorState, pos: number): SyntaxNode | null {
  const clamped = Math.max(0, Math.min(pos, state.doc.length))
  const line = state.doc.lineAt(clamped)
  let found: SyntaxNode | null = null
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (node.name === 'FencedCode') {
        const openLine = state.doc.lineAt(node.from)
        if (openLine.from === line.from) {
          found = node.node
          return false
        }
      }
      return undefined
    },
  })
  return found
}

/** Parses blockquote markers and leading space indentation preceding an opening fence. */
function parseFencePrefix(prefix: string): { quoteDepth: number; indent: number } {
  let rest = prefix
  let quoteDepth = 0
  while (true) {
    const m = /^\s{0,3}> ?/.exec(rest)
    if (!m) break
    quoteDepth += 1
    rest = rest.slice(m[0].length)
  }
  let indent = 0
  while (indent < rest.length && rest[indent] === ' ') indent += 1
  return { quoteDepth, indent }
}

function stripLinePrefix(line: string, quoteDepth: number, indent: number): string {
  let rest = line
  for (let i = 0; i < quoteDepth; i++) {
    const m = /^\s{0,3}> ?/.exec(rest)
    if (!m) break
    rest = rest.slice(m[0].length)
  }
  let stripped = 0
  while (stripped < indent && stripped < rest.length && rest[stripped] === ' ') {
    stripped += 1
  }
  return stripped > 0 ? rest.slice(stripped) : rest
}

/**
 * Extracts the exact code content inside the fenced code block whose opening
 * fence sits on the line containing `fenceLinePos`:
 * - Excludes opening and closing fence lines.
 * - Preserves internal indentation (stripping only the opening fence's own
 *   CommonMark indent / enclosing blockquote prefix).
 * - Preserves trailing blank lines inside the block without adding a phantom
 *   trailing newline when none exists.
 */
export function extractFencedCodeContent(state: EditorState, fenceLinePos: number): string | null {
  const fenced = findFencedCodeAt(state, fenceLinePos)
  if (!fenced) return null
  const openLine = state.doc.lineAt(fenced.from)
  const marks = fenced.getChildren('CodeMark')
  const lastMark = marks.length >= 2 ? marks[marks.length - 1] : null
  const hasClosing = lastMark !== null && lastMark.from > openLine.to
  const firstContentNo = openLine.number + 1
  const lastContentNo = hasClosing
    ? state.doc.lineAt(lastMark.from).number - 1
    : state.doc.lineAt(fenced.to).number
  if (firstContentNo > lastContentNo) return ''

  const { quoteDepth, indent } = parseFencePrefix(state.doc.sliceString(openLine.from, fenced.from))
  const out: string[] = []
  for (let n = firstContentNo; n <= lastContentNo; n++) {
    out.push(stripLinePrefix(state.doc.line(n).text, quoteDepth, indent))
  }
  return out.join('\n')
}

/**
 * Extracts the code content of the fenced code block containing the current
 * selection head (`state.selection.main.head`), or `null` when the caret is
 * not inside a `FencedCode` node.
 */
export function extractFencedCodeAtCursor(state: EditorState): string | null {
  const pos = state.selection.main.head
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1)
  while (node && node.name !== 'FencedCode') {
    node = node.parent
  }
  if (!node) {
    node = syntaxTree(state).resolveInner(pos, 1)
    while (node && node.name !== 'FencedCode') {
      node = node.parent
    }
  }
  if (!node) return null
  return extractFencedCodeContent(state, node.from)
}

/**
 * Computes the minimal single-line change that rewrites only the language
 * token on the opening fence line (preserving fence style/length, leading
 * indentation, blockquote prefix, and any trailing info metadata). Returns
 * null when the fence cannot be located, the tag is invalid, or no change is
 * needed.
 */
export function rewriteFenceLanguage(
  state: EditorState,
  fenceLinePos: number,
  newLang: string,
): { from: number; to: number; insert: string } | null {
  const fenced = findFencedCodeAt(state, fenceLinePos)
  if (!fenced) return null
  const openLine = state.doc.lineAt(fenced.from)
  const openMark = fenced
    .getChildren('CodeMark')
    .find((m) => m.from >= openLine.from && m.to <= openLine.to)
  if (!openMark) return null

  const trimmed = newLang.trim()
  if (/\s/.test(trimmed)) return null
  const fenceChar = state.doc.sliceString(openMark.from, openMark.from + 1)
  if (fenceChar === '`' && trimmed.includes('`')) return null

  const info = fenced.getChild('CodeInfo')
  if (info && info.from >= openLine.from && info.to <= openLine.to) {
    const infoText = state.doc.sliceString(info.from, info.to)
    const m = /^\S+/.exec(infoText)
    const currentToken = m ? m[0] : ''
    const tokenEnd = info.from + currentToken.length
    if (trimmed === currentToken) return null
    if (trimmed === '') {
      const rest = state.doc.sliceString(tokenEnd, openLine.to)
      if (rest.trim() === '') {
        return { from: openMark.to, to: openLine.to, insert: '' }
      }
      return { from: info.from, to: tokenEnd, insert: '' }
    }
    return { from: info.from, to: tokenEnd, insert: trimmed }
  }

  if (trimmed === '') return null
  return { from: openMark.to, to: openLine.to, insert: trimmed }
}

// ---- Floating language picker popover (mounted on document.body) ----

interface ActivePicker {
  anchor: HTMLElement
  view: EditorView
  close: (restoreFocus: boolean) => void
}

let activePicker: ActivePicker | null = null

/** Closes any open language picker (optionally restricted to one EditorView). */
export function closeActiveLanguagePicker(view?: EditorView): void {
  if (!activePicker) return
  if (view && activePicker.view !== view) return
  activePicker.close(false)
}

/** Closes the active language picker if its anchor sits inside `container`. */
export function closeLanguagePickerIn(container: HTMLElement): void {
  if (activePicker && container.contains(activePicker.anchor)) {
    activePicker.close(false)
  }
}

export interface OpenLanguagePickerOptions {
  view: EditorView
  anchor: HTMLElement
  currentLang: string
  onSelect: (tag: string) => void
}

let pickerListSeq = 0

function positionPicker(popover: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect()
  const vw = window.innerWidth || 1024
  const vh = window.innerHeight || 768
  const width = 224
  const maxHeight = 290
  const gap = 4
  const left = Math.max(8, Math.min(rect.left, vw - width - 8))
  const spaceBelow = vh - rect.bottom - gap
  const openAbove = spaceBelow < 180 && rect.top > spaceBelow
  popover.style.left = `${Math.round(left)}px`
  if (openAbove) {
    popover.style.top = ''
    popover.style.bottom = `${Math.round(Math.max(8, vh - rect.top + gap))}px`
  } else {
    popover.style.bottom = ''
    popover.style.top = `${Math.round(Math.min(rect.bottom + gap, vh - Math.min(maxHeight, 120)))}px`
  }
}

/**
 * Opens (or toggles closed if already open on the same anchor) the searchable
 * language picker popover. Supports ArrowUp/ArrowDown/Enter/Escape keyboard
 * navigation on its own search input without adding any window keydown listener.
 */
export function openLanguagePicker(opts: OpenLanguagePickerOptions): void {
  const { view, anchor, currentLang, onSelect } = opts
  if (activePicker && activePicker.anchor === anchor) {
    activePicker.close(true)
    return
  }
  closeActiveLanguagePicker()

  const currentToken = fenceLanguageToken(currentLang)
  const catalog = getLanguageCatalog()
  const listId = `wb-lang-list-${++pickerListSeq}`

  const popover = document.createElement('div')
  popover.className = 'wb-lang-picker'
  popover.setAttribute('role', 'dialog')
  popover.setAttribute('aria-label', t('codeblock.languageAria'))

  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'wb-lang-picker-input'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.placeholder = t('codeblock.searchLanguage')
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-autocomplete', 'list')
  input.setAttribute('aria-expanded', 'true')
  input.setAttribute('aria-controls', listId)

  const list = document.createElement('div')
  list.id = listId
  list.className = 'wb-lang-picker-list'
  list.setAttribute('role', 'listbox')

  popover.appendChild(input)
  popover.appendChild(list)

  let filtered: LanguageOption[] = catalog
  let activeIndex = Math.max(
    0,
    catalog.findIndex((o) => matchesCurrentLanguage(o, currentToken)),
  )
  let itemButtons: HTMLButtonElement[] = []
  let closed = false

  const close = (restoreFocus: boolean): void => {
    if (closed) return
    closed = true
    if (activePicker?.anchor === anchor) activePicker = null
    anchor.setAttribute('aria-expanded', 'false')
    document.removeEventListener('mousedown', onDocMouseDown, true)
    window.removeEventListener('resize', onViewportChange)
    view.scrollDOM.removeEventListener('scroll', onViewportChange)
    popover.remove()
    if (restoreFocus && view.dom.isConnected) {
      view.focus()
    }
  }

  const commit = (option: LanguageOption | undefined): void => {
    if (!option) return
    close(false)
    onSelect(option.tag)
    if (view.dom.isConnected) view.focus()
  }

  const updateActive = (next: number, scroll: boolean): void => {
    if (itemButtons.length === 0) {
      activeIndex = -1
      input.removeAttribute('aria-activedescendant')
      return
    }
    activeIndex = ((next % itemButtons.length) + itemButtons.length) % itemButtons.length
    itemButtons.forEach((btn, idx) => {
      const active = idx === activeIndex
      btn.classList.toggle('is-active', active)
      btn.setAttribute('aria-selected', active ? 'true' : 'false')
    })
    const activeBtn = itemButtons[activeIndex]
    input.setAttribute('aria-activedescendant', activeBtn.id)
    if (scroll) activeBtn.scrollIntoView?.({ block: 'nearest' })
  }

  const renderList = (resetToCurrent: boolean): void => {
    filtered = filterLanguages(catalog, input.value)
    list.textContent = ''
    itemButtons = []
    if (filtered.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'wb-lang-picker-empty'
      empty.textContent = t('codeblock.noLanguageMatch')
      list.appendChild(empty)
      updateActive(-1, false)
      return
    }
    filtered.forEach((opt, idx) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.id = `${listId}-opt-${idx}`
      btn.className = 'wb-lang-picker-item'
      btn.setAttribute('role', 'option')
      btn.dataset.tag = opt.tag
      const isCurrent = matchesCurrentLanguage(opt, currentToken)
      if (isCurrent) btn.classList.add('is-current')

      const nameSpan = document.createElement('span')
      nameSpan.className = 'wb-lang-picker-name'
      if (isCurrent) {
        nameSpan.appendChild(
          createDomIcon('check', { size: 12, className: 'wb-lang-picker-check' }),
        )
      }
      nameSpan.appendChild(document.createTextNode(opt.name))
      btn.appendChild(nameSpan)

      if (opt.tag) {
        const tagSpan = document.createElement('span')
        tagSpan.className = 'wb-lang-picker-tag'
        tagSpan.textContent = opt.tag
        btn.appendChild(tagSpan)
      }

      btn.addEventListener('mouseenter', () => updateActive(idx, false))
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault() // keep input focus stable until click commits
      })
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        commit(opt)
      })
      list.appendChild(btn)
      itemButtons.push(btn)
    })
    const initialIdx = resetToCurrent
      ? Math.max(
          0,
          filtered.findIndex((o) => matchesCurrentLanguage(o, currentToken)),
        )
      : 0
    updateActive(initialIdx, resetToCurrent)
  }

  input.addEventListener('input', () => renderList(false))
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      updateActive(activeIndex + 1, true)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      updateActive(activeIndex - 1, true)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      if (activeIndex >= 0 && activeIndex < filtered.length) {
        commit(filtered[activeIndex])
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close(true)
    }
  })

  const onDocMouseDown = (e: MouseEvent): void => {
    const target = e.target as Node | null
    if (target && (popover.contains(target) || anchor.contains(target))) return
    close(false)
  }
  const onViewportChange = (): void => close(false)

  document.body.appendChild(popover)
  positionPicker(popover, anchor)
  renderList(true)

  anchor.setAttribute('aria-expanded', 'true')
  activePicker = { anchor, view, close }

  document.addEventListener('mousedown', onDocMouseDown, true)
  window.addEventListener('resize', onViewportChange)
  view.scrollDOM.addEventListener('scroll', onViewportChange, { passive: true })

  input.focus()
}
