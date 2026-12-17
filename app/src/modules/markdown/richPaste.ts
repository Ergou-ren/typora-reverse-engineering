// Rich-text HTML paste -> Markdown (ADR 0013 §2.3, Issue #58).
// Flow: DOMPurify (`sanitizeForRichPaste`) strips scripts/styles/comments/
// Office markup -> lazy-loaded Turndown + custom GFM rules converts to clean
// Markdown -> `data:image/*` entries import via `imageImport` -> single
// undoable CM6 transaction inserts plain Markdown text.
import type TurndownService from 'turndown'
import type { EditorState, Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { imageMarkdown, pastedImageName, type ImageImportOptions } from './imageImport'
import { t, tn } from '../../i18n'
import type { NotifyFn } from '../../shell/uiStore'

/** ADR 0013 §2.3: HTML above 2 MiB falls back to plain-text paste. */
export const MAX_RICH_PASTE_BYTES = 2 * 1024 * 1024

export interface DataImageEntry {
  placeholder: string
  alt: string
  bytes: Uint8Array
  mime: string
}

export interface HtmlToMarkdownResult {
  markdown: string
  dataImages: DataImageEntry[]
  skippedImages: number
}

export interface RichPasteOptions {
  imageImport?: ImageImportOptions
  notify?: NotifyFn
}

type TurndownConstructor = typeof TurndownService

let turndownPromise: Promise<TurndownConstructor> | null = null

async function loadTurndown(): Promise<TurndownConstructor> {
  if (!turndownPromise) {
    turndownPromise = import('turndown').then((mod) => mod.default)
  }
  return turndownPromise
}

// Block contexts where rich paste must fall back to plain text.
const PLAIN_ONLY_BLOCKS = new Set(['FencedCode', 'CodeBlock', 'BlockMath', 'FrontMatter'])
// Inline contexts where being strictly inside (or partially crossing) must
// fall back to plain text.
const PLAIN_ONLY_INLINE = new Set(['InlineCode', 'InlineMath'])

/**
 * Returns true iff rich-text paste is allowed at the current selection.
 * Inside code blocks, inline code, math, or front matter, returns false so
 * plain text is pasted instead (ADR 0013 §2.3). Uses O(log N) syntax tree
 * lookups on selection positions only.
 */
export function canRichPasteAt(state: EditorState): boolean {
  const tree = syntaxTree(state)
  for (const range of state.selection.ranges) {
    if (range.empty) {
      const pos = range.from
      for (const side of [-1, 1] as const) {
        let cur: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, side)
        while (cur) {
          if (PLAIN_ONLY_BLOCKS.has(cur.name) && cur.from <= pos && pos <= cur.to) {
            return false
          }
          if (PLAIN_ONLY_INLINE.has(cur.name) && cur.from < pos && pos < cur.to) {
            return false
          }
          cur = cur.parent
        }
      }
    } else {
      let blocked = false
      tree.iterate({
        from: range.from,
        to: range.to,
        enter(node) {
          if (blocked) return false
          if (node.to <= range.from || node.from >= range.to) return false
          if (PLAIN_ONLY_BLOCKS.has(node.name)) {
            blocked = true
            return false
          }
          if (PLAIN_ONLY_INLINE.has(node.name) && (node.from < range.from || node.to > range.to)) {
            blocked = true
            return false
          }
          return undefined
        },
      })
      if (blocked) return false
    }
  }
  return true
}

/** Checks UTF-8 byte length against `MAX_RICH_PASTE_BYTES` (2 MiB). */
export function exceedsRichPasteLimit(html: string): boolean {
  if (html.length > MAX_RICH_PASTE_BYTES) return true
  // Fast path: even 4-byte UTF-8 chars cannot exceed limit if length * 4 <= limit.
  if (html.length * 4 <= MAX_RICH_PASTE_BYTES) return false
  return new TextEncoder().encode(html).byteLength > MAX_RICH_PASTE_BYTES
}

/** Decodes a supported `data:image/*;base64,...` URI into raw bytes + MIME. */
export function decodeDataImageUri(src: string): { mime: string; bytes: Uint8Array } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(src.trim())
  if (!match) return null
  const mime = match[1].toLowerCase()
  if (pastedImageName(new Date(0), mime) === null) return null
  const b64 = match[2].replace(/\s+/g, '')
  if (!b64) return null
  try {
    const bin = atob(b64)
    if (bin.length === 0) return null
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i)
    }
    return { mime, bytes }
  } catch {
    return null
  }
}

function wrapKeepingOuterSpaces(content: string, open: string, close = open): string {
  const lead = /^\s*/.exec(content)?.[0] ?? ''
  const trail = /\s*$/.exec(content)?.[0] ?? ''
  const core = content.slice(lead.length, content.length - trail.length)
  if (!core) return content
  return `${lead}${open}${core}${close}${trail}`
}

function isInsideHeading(node: Element): boolean {
  let cur: Element | null = node.parentElement
  while (cur) {
    if (/^H[1-6]$/.test(cur.nodeName)) return true
    cur = cur.parentElement
  }
  return false
}

function isWordListPara(el: Element | null): boolean {
  return Boolean(
    el && el.nodeName === 'P' && /\bMsoListParagraph/i.test(el.getAttribute('class') ?? ''),
  )
}

function isFeishuTodo(el: Element | null): boolean {
  if (!el || el.nodeName !== 'DIV') return false
  return (
    el.getAttribute('data-type')?.toLowerCase() === 'todo' ||
    el.getAttribute('data-checked') === 'true' ||
    el.getAttribute('data-checked') === 'false'
  )
}

function isInsideCode(node: Element): boolean {
  let cur: Element | null = node.parentElement
  while (cur) {
    const tag = cur.nodeName
    if (tag === 'PRE' || tag === 'CODE') return true
    cur = cur.parentElement
  }
  return false
}

function detectCodeLanguage(pre: Element): string {
  const tryClass = (el: Element | null): string => {
    if (!el) return ''
    const dataLang = el.getAttribute('data-language')?.trim()
    if (dataLang) return dataLang.toLowerCase()
    const cls = el.getAttribute('class') ?? ''
    const m1 = /\b(?:language|lang)-([a-zA-Z0-9_+#.-]+)/.exec(cls)
    if (m1) return m1[1].toLowerCase()
    const m2 = /\bhighlight-source-([a-zA-Z0-9_+#.-]+)/.exec(cls)
    if (m2) return m2[1].toLowerCase()
    return ''
  }

  const codeChild = pre.querySelector('code')
  return tryClass(codeChild) || tryClass(pre) || tryClass(pre.parentElement)
}

function extractPreText(pre: Element): string {
  const parts: string[] = []
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      parts.push(n.nodeValue ?? '')
      return
    }
    if (n.nodeType !== 1) return
    const el = n as Element
    const tag = el.nodeName
    if (tag === 'BR') {
      parts.push('\n')
      return
    }
    const isLineBlock = tag === 'DIV' || tag === 'P'
    if (isLineBlock && parts.length > 0 && !parts[parts.length - 1].endsWith('\n')) {
      parts.push('\n')
    }
    for (let c = el.firstChild; c; c = c.nextSibling) {
      walk(c)
    }
    if (isLineBlock && parts.length > 0 && !parts[parts.length - 1].endsWith('\n')) {
      parts.push('\n')
    }
  }
  walk(pre)
  return parts
    .join('')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\n$/, '')
}

function fenceForCode(code: string): string {
  let maxRun = 2
  for (const m of code.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length
  }
  return '`'.repeat(maxRun + 1)
}

function cellAlignment(cell: Element): string {
  const alignAttr = cell.getAttribute('align')?.trim().toLowerCase()
  const style = cell.getAttribute('style') ?? ''
  const styleMatch = /text-align\s*:\s*(left|center|right)\b/i.exec(style)
  const align = alignAttr || styleMatch?.[1].toLowerCase() || ''
  if (align === 'left') return ':---'
  if (align === 'center') return ':---:'
  if (align === 'right') return '---:'
  return '---'
}

function directTableRows(table: Element): Element[] {
  const rows: Element[] = []
  const collect = (parent: Element) => {
    for (let c = parent.firstElementChild; c; c = c.nextElementSibling) {
      const tag = c.nodeName
      if (tag === 'TR') {
        rows.push(c)
      } else if (tag === 'THEAD' || tag === 'TBODY' || tag === 'TFOOT') {
        collect(c)
      }
    }
  }
  collect(table)
  return rows
}

function detectCheckboxState(li: Element): boolean | null {
  const dataChecked = li.getAttribute('data-checked') ?? li.getAttribute('aria-checked')
  if (dataChecked === 'true') return true
  if (dataChecked === 'false') return false

  const findLeadingCheckbox = (el: Element): Element | null => {
    const first = el.firstElementChild
    if (!first) return null
    if (first.nodeName === 'INPUT' && first.getAttribute('type')?.toLowerCase() === 'checkbox') {
      return first
    }
    if (first.nodeName === 'P' || first.nodeName === 'DIV' || first.nodeName === 'LABEL') {
      return findLeadingCheckbox(first)
    }
    return null
  }
  const firstInput = findLeadingCheckbox(li)
  if (firstInput) {
    return firstInput.hasAttribute('checked')
  }
  return null
}

function isSafeLinkHref(href: string): boolean {
  const trimmed = href.trim()
  if (!trimmed) return false
  // eslint-disable-next-line no-control-regex -- reject control characters in URLs
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false
  const cleaned = trimmed.replace(/\s+/g, '')
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]+):/.exec(cleaned)
  if (!scheme) return true // relative URL or #anchor
  const s = scheme[1].toLowerCase()
  return s === 'http' || s === 'https' || s === 'mailto'
}

function formatLinkDest(href: string): string {
  const trimmed = href.trim()
  if (/[\s<>]/.test(trimmed)) return `<${trimmed}>`
  let depth = 0
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '(') depth++
    else if (trimmed[i] === ')') {
      depth--
      if (depth < 0) return `<${trimmed}>`
    }
  }
  return depth === 0 ? trimmed : `<${trimmed}>`
}

/** Normalizes converted Markdown while keeping fenced code blocks verbatim. */
function cleanMarkdownOutput(raw: string): string {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  let blankRun = 0

  for (const originalLine of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(originalLine)
    if (!inFence && fenceMatch) {
      inFence = true
      fenceChar = fenceMatch[1][0]
      fenceLen = fenceMatch[1].length
      blankRun = 0
      out.push(originalLine.trimEnd())
      continue
    }
    if (inFence) {
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`)
      out.push(originalLine)
      if (closeRe.test(originalLine)) {
        inFence = false
        fenceChar = ''
        fenceLen = 0
      }
      continue
    }

    const cleaned = originalLine
      .replace(/\u00a0/g, ' ')
      .replace(/[\u200b\ufeff]/g, '')
      .replace(/[ \t]+$/g, '')

    if (cleaned.length === 0) {
      blankRun++
      if (blankRun <= 1 && out.length > 0) out.push('')
    } else {
      blankRun = 0
      out.push(cleaned)
    }
  }

  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n')
}

function createRichPasteTurndown(
  TurndownCtor: TurndownConstructor,
  collector: { dataImages: DataImageEntry[]; skippedImages: number },
): TurndownService {
  const service = new TurndownCtor({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    fence: '```',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
  })

  // Drop bare checkbox inputs after the parent `listItem` rule reads their state.
  service.addRule('stripTaskCheckbox', {
    filter: (node) =>
      node.nodeName === 'INPUT' && node.getAttribute('type')?.toLowerCase() === 'checkbox',
    replacement: () => '',
  })

  // Google Docs wraps the entire clipboard payload in `<b style="font-weight:normal">`.
  service.addRule('googleDocsNormalBoldWrapper', {
    filter: (node) =>
      node.nodeName === 'B' &&
      /font-weight\s*:\s*(?:normal|400)\b/i.test(node.getAttribute('style') ?? ''),
    replacement: (content) => content,
  })

  // Inline formatting via CSS `style` on `<span>` (Google Docs, Word, Feishu).
  service.addRule('styledSpan', {
    filter: (node) => node.nodeName === 'SPAN' && node.hasAttribute('style') && !isInsideCode(node),
    replacement: (content, node) => {
      if (!content.trim()) return content
      const style = node.getAttribute('style') ?? ''
      const isBold =
        !isInsideHeading(node) && /font-weight\s*:\s*(?:bold|bolder|[6-9]00)\b/i.test(style)
      const isItalic = /font-style\s*:\s*italic\b/i.test(style)
      const isStrike = /text-decoration(?:-line)?\s*:[^;]*\bline-through\b/i.test(style)
      let out = content
      if (isStrike) out = wrapKeepingOuterSpaces(out, '~~')
      if (isItalic) out = wrapKeepingOuterSpaces(out, '*')
      if (isBold) out = wrapKeepingOuterSpaces(out, '**')
      return out
    },
  })

  // Strikethrough (`<del>`, `<s>`, `<strike>`).
  service.addRule('strikethrough', {
    filter: ['del', 's', 'strike'],
    replacement: (content) => wrapKeepingOuterSpaces(content, '~~'),
  })

  // Feishu standalone todo divs (`<div data-type="todo" data-checked="true">`).
  service.addRule('feishuTodoDiv', {
    filter: (node) => isFeishuTodo(node),
    replacement: (content, node) => {
      const checked =
        node.getAttribute('data-checked') === 'true' ||
        node.getAttribute('aria-checked') === 'true' ||
        Boolean(node.querySelector('input[type="checkbox"][checked]'))
      const text = content.trim().replace(/\n+/g, ' ')
      if (!text) return ''
      const lead = isFeishuTodo(node.previousElementSibling) ? '' : '\n\n'
      const trail = isFeishuTodo(node.nextElementSibling) ? '\n' : '\n\n'
      return `${lead}- [${checked ? 'x' : ' '}] ${text}${trail}`
    },
  })

  // Word list paragraphs (`<p class="MsoListParagraph">· item</p>`).
  service.addRule('wordListParagraph', {
    filter: (node) => isWordListPara(node),
    replacement: (content, node) => {
      const trimmed = content.replace(/\u00a0/g, ' ').trim()
      if (!trimmed) return ''
      const lead = isWordListPara(node.previousElementSibling) ? '' : '\n\n'
      const trail = isWordListPara(node.nextElementSibling) ? '\n' : '\n\n'
      const ordered = /^(\d+)[.)]\s+([\s\S]+)$/.exec(trimmed)
      if (ordered) return `${lead}${ordered[1]}. ${ordered[2].trim()}${trail}`
      const bullet = /^(?:[·•◦▪▫○●§\-*])\s+([\s\S]+)$/.exec(trimmed)
      if (bullet) return `${lead}- ${bullet[1].trim()}${trail}`
      return `${lead}- ${trimmed}${trail}`
    },
  })

  // Clean list items (single space after `-` / `1.`, 2-space nested indent, and GFM task lists).
  service.addRule('cleanListItem', {
    filter: 'li',
    replacement: (content, node) => {
      const checked = detectCheckboxState(node)
      let cleaned = content
        .replace(/^\n+/, '')
        .replace(/\n+$/, '')
        .replace(/\n{2,}(?=(?:- |\d+\. ))/g, '\n')
        .replace(/\n/gm, '\n  ')
      if (checked !== null) {
        cleaned = cleaned.replace(/^[ \t\u00a0]+/, '')
      }
      let prefix = '- '
      const parent = node.parentNode
      if (checked !== null) {
        prefix = checked ? '- [x] ' : '- [ ] '
      } else if (parent && parent.nodeName === 'OL') {
        const startAttr = (parent as Element).getAttribute('start')
        const start = startAttr ? Number.parseInt(startAttr, 10) : 1
        let idx = 0
        for (let sib = parent.firstElementChild; sib; sib = sib.nextElementSibling) {
          if (sib === node) break
          if (sib.nodeName === 'LI') idx++
        }
        prefix = `${(Number.isFinite(start) ? start : 1) + idx}. `
      }
      const suffix = node.nextElementSibling ? '\n' : ''
      return `${prefix}${cleaned}${suffix}`
    },
  })

  // Fenced code blocks: handles standard `<pre><code>`, GitHub `<div class="highlight-source-*"><pre>`,
  // and Feishu `<pre data-language="*">`.
  service.addRule('fencedCodeBlockCustom', {
    filter: (node) => node.nodeName === 'PRE',
    replacement: (_content, node) => {
      const lang = detectCodeLanguage(node)
      const code = extractPreText(node)
      const fence = fenceForCode(code)
      return `\n\n${fence}${lang}\n${code}\n${fence}\n\n`
    },
  })

  // GFM pipe tables.
  service.addRule('gfmTable', {
    filter: 'table',
    replacement: (_content, node) => {
      const rows = directTableRows(node)
      if (rows.length === 0) return ''
      const matrix: string[][] = []
      const aligns: string[] = []
      for (const tr of rows) {
        const cells = Array.from(tr.children).filter(
          (el) => el.nodeName === 'TH' || el.nodeName === 'TD',
        )
        if (cells.length === 0) continue
        const rowVals: string[] = []
        cells.forEach((cell, idx) => {
          if (matrix.length === 0) aligns[idx] = cellAlignment(cell)
          const rendered = service
            .turndown(cell)
            .replace(/\r?\n+/g, ' ')
            .replace(/\|/g, '\\|')
            .trim()
          rowVals.push(rendered)
        })
        matrix.push(rowVals)
      }
      if (matrix.length === 0) return ''
      const colCount = Math.max(...matrix.map((r) => r.length))
      if (colCount === 0) return ''

      const padRow = (r: string[]) => {
        const copy = r.slice()
        while (copy.length < colCount) copy.push('')
        return `| ${copy.join(' | ')} |`
      }
      const sepCells: string[] = []
      for (let i = 0; i < colCount; i++) sepCells.push(aligns[i] ?? '---')

      const header = padRow(matrix[0])
      const separator = `| ${sepCells.join(' | ')} |`
      const body = matrix.slice(1).map(padRow)
      return `\n\n${[header, separator, ...body].join('\n')}\n\n`
    },
  })

  // Links: drop empty GitHub heading anchors and unsafe schemes.
  service.addRule('safeLink', {
    filter: 'a',
    replacement: (content, node) => {
      const text = content.trim()
      if (!text) return ''
      const href = node.getAttribute('href')
      if (!href || !isSafeLinkHref(href)) return content
      const dest = formatLinkDest(href)
      const title = node.getAttribute('title')?.trim()
      const titlePart = title ? ` "${title.replace(/"/g, '\\"')}"` : ''
      return wrapKeepingOuterSpaces(content, '[', `](${dest}${titlePart})`)
    },
  })

  // Images (ADR 0013 §2.3): keep `https:`, queue `data:image/*` for import,
  // skip all other addresses (e.g. Word `file:///` temp files) and count them.
  service.addRule('richPasteImage', {
    filter: 'img',
    replacement: (_content, node) => {
      const src = (node.getAttribute('src') ?? '').trim()
      if (!src) return ''
      const alt = (node.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim()
      if (/^https:\/\//i.test(src)) {
        return imageMarkdown(src, alt)
      }
      if (/^data:image\//i.test(src)) {
        const decoded = decodeDataImageUri(src)
        if (decoded) {
          const placeholder = `WBRICHPASTEIMG${collector.dataImages.length}TOKEN`
          collector.dataImages.push({
            placeholder,
            alt,
            bytes: decoded.bytes,
            mime: decoded.mime,
          })
          return placeholder
        }
      }
      collector.skippedImages += 1
      return ''
    },
  })

  return service
}

/**
 * Sanitizes `rawHtml` via lazy-loaded DOMPurify (`sanitizeForRichPaste`) and
 * converts it to clean Markdown using lazy-loaded Turndown + custom GFM rules.
 * Neither library enters the cold-startup bundle.
 */
export async function htmlToMarkdown(rawHtml: string): Promise<HtmlToMarkdownResult> {
  const [{ sanitizeForRichPaste }, TurndownCtor] = await Promise.all([
    import('../export/sanitize'),
    loadTurndown(),
  ])
  const sanitized = sanitizeForRichPaste(rawHtml)
  if (!sanitized.trim()) {
    return { markdown: '', dataImages: [], skippedImages: 0 }
  }
  const collector = { dataImages: [] as DataImageEntry[], skippedImages: 0 }
  const service = createRichPasteTurndown(TurndownCtor, collector)
  const rawMd = service.turndown(sanitized)
  return {
    markdown: cleanMarkdownOutput(rawMd),
    dataImages: collector.dataImages,
    skippedImages: collector.skippedImages,
  }
}

/**
 * Resolves `data:image/*` placeholders via `imageImport`, returning the final
 * Markdown string and total number of skipped/failed images.
 */
export async function resolveRichPasteImages(
  result: HtmlToMarkdownResult,
  imageImport?: ImageImportOptions,
): Promise<{ markdown: string; skippedImages: number }> {
  let markdown = result.markdown
  let skipped = result.skippedImages

  if (result.dataImages.length > 0) {
    let docPath: string | null = null
    if (imageImport) {
      try {
        docPath = await imageImport.ensureDocPath()
      } catch {
        docPath = null
      }
    }
    for (const img of result.dataImages) {
      let replacement = ''
      if (docPath && imageImport) {
        try {
          const name = pastedImageName(new Date(), img.mime)
          if (name) {
            const rel = await imageImport.importImage(docPath, img.bytes, name, img.mime)
            replacement = imageMarkdown(rel, img.alt)
          } else {
            skipped += 1
          }
        } catch {
          skipped += 1
        }
      } else {
        skipped += 1
      }
      markdown = markdown.replace(img.placeholder, replacement)
    }
    markdown = cleanMarkdownOutput(markdown)
  }

  return { markdown, skippedImages: skipped }
}

/**
 * CM6 extension handling rich-text (`text/html`) paste (ADR 0013 §2.3).
 * Must be installed AFTER `imageImportExtension` and `pasteUrlExtension` so
 * pure image pastes and selected-text URL auto-linking take priority.
 */
export function richPasteExtension(opts: RichPasteOptions = {}): Extension {
  async function convertAndInsert(view: EditorView, html: string, plain: string): Promise<void> {
    let converted: HtmlToMarkdownResult
    try {
      converted = await htmlToMarkdown(html)
    } catch {
      // Fallback to plain text if converter fails unexpectedly.
      if (plain && view.dom.isConnected && !view.state.readOnly) {
        view.dispatch({
          ...view.state.replaceSelection(plain),
          userEvent: 'input.paste',
          scrollIntoView: true,
        })
      }
      return
    }

    const { markdown, skippedImages } = await resolveRichPasteImages(converted, opts.imageImport)
    const insertText = markdown.length > 0 ? markdown : plain

    if (insertText.length > 0 && view.dom.isConnected && !view.state.readOnly) {
      view.dispatch({
        ...view.state.replaceSelection(insertText),
        userEvent: 'input.paste',
        scrollIntoView: true,
      })
    }

    if (skippedImages > 0) {
      opts.notify?.('warning', tn('paste.skippedImages', skippedImages))
    }
  }

  return EditorView.domEventHandlers({
    paste(event, view) {
      if (event.defaultPrevented) return false
      if (view.composing || view.state.readOnly) return false
      if (event.target instanceof Element) {
        const editable = event.target.closest('[contenteditable]')
        if (editable && editable !== view.contentDOM) return false
      }
      const cd = event.clipboardData
      if (!cd) return false
      const html = cd.getData('text/html')
      if (!html || !html.trim()) return false
      if (!canRichPasteAt(view.state)) return false
      if (exceedsRichPasteLimit(html)) {
        opts.notify?.('warning', t('paste.htmlTooLarge'))
        return false
      }
      const plain = cd.getData('text/plain')
      event.preventDefault()
      void convertAndInsert(view, html, plain)
      return true
    },
  })
}
