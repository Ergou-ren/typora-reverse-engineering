// Image resize & caption write-back helpers + floating context menu (Issue #61,
// ADR 0012 §2.4, ADR 0013 §2.4).
//
// Pure functions (parsing, HTML/Markdown formatting, CM6 change computation)
// have zero DOM dependencies and run in Node unit tests. The interactive drag
// handle and context menu wire cleanly onto ImageWidget, BlockHtmlWidget, and
// single-<img> InlineHtmlWidget without introducing any window/document keydown
// listeners or post-toDOM childList mutations inside CM6 widgets.
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { t } from '../../i18n'
import { createDomIcon } from '../../ui/domIcons'
import { closeActiveLanguagePicker } from './codeBlock'
import {
  decodeMarkdownTitle,
  formatOriginalMarkdownImg,
  formatResizedHtmlImg,
  parseMarkdownTitle,
  parseStandaloneImgTag,
  unwrapAngleDest,
} from './images'
import { EMPTY_LINK_REFS, linkDefinitionsField, parseLinkOrImageNode } from './linkRefs'

export {
  decodeBasicHtmlEntities,
  decodeMarkdownTitle,
  escapeHtmlAttr,
  formatOriginalMarkdownImg,
  formatResizedHtmlImg,
  parseMarkdownTitle,
  parseStandaloneImgTag,
  unwrapAngleDest,
  type ParsedHtmlImg,
} from './images'

export const MIN_IMAGE_WIDTH_PX = 24

export type ImageResizeTarget =
  { kind: 'px'; width: number } | { kind: 'percent'; percent: 25 | 50 | 100 } | { kind: 'original' }

export interface ParsedImageSource {
  from: number
  to: number
  kind: 'markdown' | 'html'
  src: string
  alt: string
  title: string | null
  currentWidth: string | null
}

function trimTagRange(
  state: EditorState,
  nodeFrom: number,
  nodeTo: number,
): { from: number; to: number } {
  let from = nodeFrom
  let to = nodeTo
  while (from < to && /[ \t\r\n]/.test(state.doc.sliceString(from, from + 1))) from++
  while (to > from && /[ \t\r\n]/.test(state.doc.sliceString(to - 1, to))) to--
  return { from, to }
}

function parseImageNode(state: EditorState, node: SyntaxNode): ParsedImageSource | null {
  const parsed = parseLinkOrImageNode(node, state.doc)
  if (!parsed) return null
  const alt = state.doc.sliceString(parsed.open.to, parsed.close.from)
  if (parsed.kind === 'inline') {
    if (parsed.rawDest === null) return null
    const titleNode = node.getChild('LinkTitle')
    const rawTitle = titleNode ? state.doc.sliceString(titleNode.from, titleNode.to) : null
    const decodedTitle = rawTitle !== null ? parseMarkdownTitle(rawTitle) : null
    return {
      from: node.from,
      to: node.to,
      kind: 'markdown',
      src: unwrapAngleDest(parsed.rawDest),
      alt,
      title: decodedTitle !== null && decodedTitle !== '' ? decodedTitle : null,
      currentWidth: null,
    }
  }
  const linkRefs = state.field(linkDefinitionsField, false) ?? EMPTY_LINK_REFS
  const def = linkRefs.get(parsed.normalizedLabel)
  if (!def) return null
  const decodedTitle = def.title !== null ? decodeMarkdownTitle(def.title) : null
  return {
    from: node.from,
    to: node.to,
    kind: 'markdown',
    src: unwrapAngleDest(def.rawDest),
    alt,
    title: decodedTitle !== null && decodedTitle !== '' ? decodedTitle : null,
    currentWidth: null,
  }
}

/**
 * Locates the Markdown `Image` or standalone HTML `<img>` (`HTMLBlock` /
 * `HTMLTag`) at or covering `pos`.
 */
export function findImageAt(state: EditorState, pos: number): ParsedImageSource | null {
  const clamped = Math.max(0, Math.min(pos, state.doc.length))
  const line = state.doc.lineAt(clamped)
  const tree = syntaxTree(state)

  // First check direct ancestry around `clamped` (handles both left/right bias).
  for (const side of [-1, 1] as const) {
    let cur: SyntaxNode | null = tree.resolveInner(clamped, side)
    while (cur) {
      if (cur.name === 'Image') {
        const res = parseImageNode(state, cur)
        if (res) return res
      } else if (cur.name === 'HTMLTag' || cur.name === 'HTMLBlock') {
        const { from, to } = trimTagRange(state, cur.from, cur.to)
        const htmlImg = parseStandaloneImgTag(state.doc.sliceString(from, to))
        if (htmlImg) {
          return {
            from,
            to,
            kind: 'html',
            src: htmlImg.src,
            alt: htmlImg.alt,
            title: htmlImg.title,
            currentWidth: htmlImg.width,
          }
        }
      }
      cur = cur.parent
    }
  }

  // Fallback: scan nodes on the same line (covers block widgets where posAtDOM
  // resolves to line start before leading whitespace).
  let found: ParsedImageSource | null = null
  tree.iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (found) return false
      if (node.from <= clamped && clamped <= node.to) {
        if (node.name === 'Image') {
          found = parseImageNode(state, node.node)
          if (found) return false
        } else if (node.name === 'HTMLTag' || node.name === 'HTMLBlock') {
          const { from, to } = trimTagRange(state, node.from, node.to)
          const htmlImg = parseStandaloneImgTag(state.doc.sliceString(from, to))
          if (htmlImg) {
            found = {
              from,
              to,
              kind: 'html',
              src: htmlImg.src,
              alt: htmlImg.alt,
              title: htmlImg.title,
              currentWidth: htmlImg.width,
            }
            return false
          }
        }
      }
      return undefined
    },
  })
  return found
}

/**
 * Computes the minimal single-transaction document change that applies `target`
 * to the image at `pos`. Returns `null` when no image is found or no text
 * change is needed.
 */
export function computeImageResizeChange(
  state: EditorState,
  pos: number,
  target: ImageResizeTarget,
): { from: number; to: number; insert: string } | null {
  const parsed = findImageAt(state, pos)
  if (!parsed) return null

  let insert: string
  if (target.kind === 'original') {
    if (parsed.kind === 'markdown') return null
    insert = formatOriginalMarkdownImg(parsed)
  } else if (target.kind === 'px') {
    const px = Math.max(MIN_IMAGE_WIDTH_PX, Math.round(target.width))
    insert = formatResizedHtmlImg(parsed, String(px))
  } else {
    insert = formatResizedHtmlImg(parsed, `${target.percent}%`)
  }

  const existing = state.doc.sliceString(parsed.from, parsed.to)
  if (insert === existing) return null
  return { from: parsed.from, to: parsed.to, insert }
}

/**
 * Applies CSS layout rules on `.wb-image-frame` + `<img>` so percentage widths
 * (e.g. `width="50%"`) resolve against the full editor column width while
 * pixel widths and natural sizes let the frame hug the image tightly.
 */
export function applyImageWidthLayout(
  frame: HTMLElement,
  img: HTMLImageElement,
  widthAttr: string | null,
): void {
  const trimmed = widthAttr?.trim() ?? ''
  if (/^\d+(?:\.\d+)?%$/.test(trimmed)) {
    frame.style.width = trimmed
    img.style.width = '100%'
    img.style.height = 'auto'
  } else if (/^\d+(?:\.\d+)?(?:px)?$/i.test(trimmed)) {
    const px = trimmed.endsWith('px') ? trimmed : `${trimmed}px`
    frame.style.width = ''
    img.style.width = px
    img.style.height = 'auto'
  } else {
    frame.style.width = ''
    img.style.width = ''
    img.style.height = 'auto'
  }
}

// ---- Floating right-click context menu (mounted on document.body) ----

interface ActiveImageMenu {
  anchor: HTMLElement
  view: EditorView
  close: () => void
}

let activeMenu: ActiveImageMenu | null = null

/** Closes any open image resize context menu (optionally scoped to one view). */
export function closeActiveImageResizeMenu(view?: EditorView): void {
  if (!activeMenu) return
  if (view && activeMenu.view !== view) return
  activeMenu.close()
}

/** Closes the active image resize menu if its anchor lives inside `container`. */
export function closeImageResizeMenuIn(container: HTMLElement): void {
  if (activeMenu && container.contains(activeMenu.anchor)) {
    activeMenu.close()
  }
}

interface MenuChoice {
  labelKey: 'image.resize.25' | 'image.resize.50' | 'image.resize.100' | 'image.resize.original'
  target: ImageResizeTarget
  separatorBefore?: boolean
  active: (currentWidth: string | null, isMarkdown: boolean) => boolean
}

const MENU_CHOICES: readonly MenuChoice[] = [
  {
    labelKey: 'image.resize.25',
    target: { kind: 'percent', percent: 25 },
    active: (w) => w?.trim() === '25%',
  },
  {
    labelKey: 'image.resize.50',
    target: { kind: 'percent', percent: 50 },
    active: (w) => w?.trim() === '50%',
  },
  {
    labelKey: 'image.resize.100',
    target: { kind: 'percent', percent: 100 },
    active: (w) => w?.trim() === '100%',
  },
  {
    labelKey: 'image.resize.original',
    target: { kind: 'original' },
    separatorBefore: true,
    active: (w, isMd) => isMd || !w,
  },
]

function positionMenu(menu: HTMLElement, x: number, y: number): void {
  const margin = 8
  const rect = menu.getBoundingClientRect()
  const w = rect.width || 152
  const h = rect.height || 148
  const left = Math.max(margin, Math.min(x, window.innerWidth - w - margin))
  const top = Math.max(margin, Math.min(y, window.innerHeight - h - margin))
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`
}

export function openImageResizeMenu(opts: {
  view: EditorView
  anchor: HTMLElement
  clientX: number
  clientY: number
  currentWidth: string | null
  isMarkdown: boolean
  onSelect: (target: ImageResizeTarget) => void
}): void {
  closeActiveLanguagePicker()
  closeActiveImageResizeMenu()
  if (opts.view.state.readOnly) return

  const menu = document.createElement('div')
  menu.className = 'wb-image-menu'
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', t('image.resize.menuAria'))
  menu.tabIndex = -1

  const buttons: HTMLButtonElement[] = []

  const close = (): void => {
    if (activeMenu?.anchor === opts.anchor) activeMenu = null
    document.removeEventListener('mousedown', onDocMouseDown, true)
    document.removeEventListener('contextmenu', onDocMouseDown, true)
    document.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onWindowEvent)
    window.removeEventListener('blur', onWindowEvent)
    menu.remove()
  }

  const onDocMouseDown = (e: Event): void => {
    if (e.target instanceof Node && menu.contains(e.target)) return
    close()
  }
  const onScroll = (e: Event): void => {
    if (e.target instanceof Node && menu.contains(e.target)) return
    close()
  }
  const onWindowEvent = (): void => {
    close()
  }

  for (const choice of MENU_CHOICES) {
    if (choice.separatorBefore) {
      const sep = document.createElement('div')
      sep.className = 'wb-image-menu-sep'
      sep.setAttribute('role', 'separator')
      menu.appendChild(sep)
    }
    const isActive = choice.active(opts.currentWidth, opts.isMarkdown)
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = isActive ? 'wb-image-menu-item is-active' : 'wb-image-menu-item'
    btn.setAttribute('role', 'menuitemradio')
    btn.setAttribute('aria-checked', isActive ? 'true' : 'false')

    const check = document.createElement('span')
    check.className = 'wb-image-menu-check'
    check.setAttribute('aria-hidden', 'true')
    if (isActive) check.appendChild(createDomIcon('check', { size: 12 }))
    btn.appendChild(check)

    const label = document.createElement('span')
    label.textContent = t(choice.labelKey)
    btn.appendChild(label)

    btn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      close()
      opts.onSelect(choice.target)
    })
    menu.appendChild(btn)
    buttons.push(btn)
  }

  // Element-scoped keydown listener (ADR 0002 / guard.test.ts: never attach to window/document).
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
      opts.view.focus()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
      const dir = e.key === 'ArrowDown' ? 1 : -1
      const next =
        idx < 0 ? (dir > 0 ? 0 : buttons.length - 1) : (idx + dir + buttons.length) % buttons.length
      buttons[next]?.focus()
    }
  })

  document.body.appendChild(menu)
  positionMenu(menu, opts.clientX, opts.clientY)
  menu.focus()

  activeMenu = { anchor: opts.anchor, view: opts.view, close }
  document.addEventListener('mousedown', onDocMouseDown, true)
  document.addEventListener('contextmenu', onDocMouseDown, true)
  document.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onWindowEvent)
  window.addEventListener('blur', onWindowEvent)
}

/**
 * Wires bottom-right corner drag resizing and right-click preset menu onto an
 * image preview frame. Resolves live document positions via `view.posAtDOM`
 * at interaction time so DOM reuse across edits above the image never writes
 * to a stale offset.
 */
export function wireImageResizeControls(opts: {
  view: EditorView
  host: HTMLElement
  frame: HTMLElement
  img: HTMLImageElement
  handle: HTMLElement
  currentWidth: string | null
  isMarkdown: boolean
}): void {
  const { view, host, frame, img, handle, currentWidth, isMarkdown } = opts
  if (view.state.readOnly) {
    handle.style.display = 'none'
    return
  }

  const commitResize = (target: ImageResizeTarget): void => {
    if (!host.isConnected || view.state.readOnly) return
    const pos = view.posAtDOM(host)
    if (pos < 0) return
    const change = computeImageResizeChange(view.state, pos, target)
    if (!change) return
    view.dispatch({ changes: change, userEvent: 'input.resize' })
  }

  // Right-click menu on the image frame.
  frame.addEventListener('contextmenu', (e) => {
    if (view.state.readOnly) return
    e.preventDefault()
    e.stopPropagation()
    openImageResizeMenu({
      view,
      anchor: frame,
      clientX: e.clientX,
      clientY: e.clientY,
      currentWidth,
      isMarkdown,
      onSelect: commitResize,
    })
  })

  // Prevent mousedown on the resize handle from moving the caret / revealing raw source.
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
  })

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || view.state.readOnly) return
    e.preventDefault()
    e.stopPropagation()
    closeActiveImageResizeMenu()

    const imgRect = img.getBoundingClientRect()
    const startWidth = Math.max(
      MIN_IMAGE_WIDTH_PX,
      Math.round(imgRect.width || img.naturalWidth || 200),
    )
    const container =
      (host.closest('.cm-content') as HTMLElement | null) ?? host.parentElement ?? document.body
    const containerRect = container.getBoundingClientRect()
    const maxWidth = Math.max(startWidth, Math.round(containerRect.width || 1200))

    const startX = e.clientX
    const prevFrameWidth = frame.style.width
    const prevImgWidth = img.style.width
    let currentPx = startWidth
    let moved = false

    frame.classList.add('is-resizing')
    handle.dataset.size = `${startWidth}px`

    const onMove = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX
      if (Math.abs(dx) >= 2) moved = true
      currentPx = Math.max(MIN_IMAGE_WIDTH_PX, Math.min(maxWidth, Math.round(startWidth + dx)))
      frame.style.width = `${currentPx}px`
      img.style.width = '100%'
      handle.dataset.size = `${currentPx}px`
    }

    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      frame.classList.remove('is-resizing')
      delete handle.dataset.size
    }

    const onCancel = (): void => {
      cleanup()
      frame.style.width = prevFrameWidth
      img.style.width = prevImgWidth
    }

    const onUp = (): void => {
      cleanup()
      if (!moved || currentPx === startWidth) {
        frame.style.width = prevFrameWidth
        img.style.width = prevImgWidth
        return
      }
      commitResize({ kind: 'px', width: currentPx })
      view.requestMeasure()
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  })
}
