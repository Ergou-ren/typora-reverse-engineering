// Pure Markdown <-> MindMap one-way converters and offline SVG/PNG export
// utilities (ADR 0021 3A, Issue #211). Zero external dependencies, zero
// network requests, and zero `fetch(blob:)` (strictly respects CSP).
import { computeMindMapLayout, type LayoutResult } from './layout'
import {
  createDefaultMindMapDocument,
  MINDMAP_MAX_DEPTH,
  MINDMAP_MAX_NODES,
  MINDMAP_VERSION,
  type MindMapDocument,
  type MindMapNode,
} from './model'

export interface MarkdownToMindMapResult {
  doc: MindMapDocument
  headingCount: number
}

export interface ParsedMarkdownHeading {
  level: number
  text: string
}

export interface MindMapSvgPalette {
  bg: string
  surface: string
  rootBg: string
  rootBorder: string
  nodeBorder: string
  edgeColor: string
  ink: string
  badgeBg: string
  badgeBorder: string
  badgeInk: string
  fontFamily: string
}

export const DEFAULT_MINDMAP_SVG_PALETTE: MindMapSvgPalette = {
  bg: '#f3efe7',
  surface: '#fffdf9',
  rootBg: '#f2e2d4',
  rootBorder: '#934c22',
  nodeBorder: '#d3cbbc',
  edgeColor: '#d3cbbc',
  ink: '#2e2923',
  badgeBg: '#f2e2d4',
  badgeBorder: '#934c22',
  badgeInk: '#934c22',
  fontFamily:
    "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Helvetica Neue', 'Segoe UI', system-ui, sans-serif",
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/
const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/

function stripTrailingClosingHashes(raw: string): string {
  // CommonMark §4.2: optional closing sequence of `#` preceded by space/tab.
  return raw.replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim()
}

/**
 * Extracts ATX headings (`#`–`######`) from Markdown source while skipping
 * fenced code blocks (`` ``` `` / `~~~`) and leading YAML frontmatter (`---`).
 */
export function extractMarkdownHeadings(markdown: string): ParsedMarkdownHeading[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const headings: ParsedMarkdownHeading[] = []

  let i = 0
  // Skip optional YAML frontmatter block on line 0
  if (lines.length > 1 && lines[0].trim() === '---') {
    for (let j = 1; j < lines.length; j++) {
      const trimmed = lines[j].trim()
      if (trimmed === '---' || trimmed === '...') {
        i = j + 1
        break
      }
    }
  }

  let activeFenceChar: '`' | '~' | null = null
  let activeFenceLen = 0

  for (; i < lines.length; i++) {
    const line = lines[i]
    if (activeFenceChar !== null) {
      const closeRe =
        activeFenceChar === '`'
          ? new RegExp(`^ {0,3}\`{${activeFenceLen},}[ \\t]*$`)
          : new RegExp(`^ {0,3}~{${activeFenceLen},}[ \\t]*$`)
      if (closeRe.test(line)) {
        activeFenceChar = null
        activeFenceLen = 0
      }
      continue
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line)
    if (fenceMatch) {
      const seq = fenceMatch[1]
      const ch = seq[0] as '`' | '~'
      // Backtick info strings cannot contain backticks per CommonMark §4.5
      if (ch === '`' && line.slice(fenceMatch[0].length).includes('`')) {
        // Not a fenced code block
      } else {
        activeFenceChar = ch
        activeFenceLen = seq.length
        continue
      }
    }

    const headingMatch = ATX_HEADING_RE.exec(line)
    if (!headingMatch) continue
    const level = headingMatch[1].length
    const text = stripTrailingClosingHashes(headingMatch[2] ?? '')
    if (text.length === 0) continue
    headings.push({ level, text })
  }

  return headings
}

/**
 * One-way conversion from Markdown headings (`#`–`######`) to a clean
 * `.mindmap` v1 document (ADR 0021 §2.3, Issue #211).
 * - Single H1: uses that H1 as the central root topic and attaches H2–H6.
 * - No H1 or multiple H1s: uses `fallbackTitle` as root and attaches all
 *   headings hierarchically (gracefully handling skipped levels like H1 → H3).
 * - Empty / headingless document: returns a root-only mind map with
 *   `headingCount: 0`.
 */
export function markdownHeadingsToMindMap(
  markdown: string,
  fallbackTitle: string,
): MarkdownToMindMapResult {
  const cleanFallback = fallbackTitle.trim() || 'Mind Map'
  const headings = extractMarkdownHeadings(markdown)
  if (headings.length === 0) {
    return {
      doc: createDefaultMindMapDocument(cleanFallback, 'right'),
      headingCount: 0,
    }
  }

  const h1Count = headings.filter((h) => h.level === 1).length
  const useSingleH1AsRoot = h1Count === 1 && headings[0].level === 1

  const rootText = useSingleH1AsRoot ? headings[0].text : cleanFallback
  const root: MindMapNode = { id: 'root', text: rootText, children: [] }
  const startIdx = useSingleH1AsRoot ? 1 : 0

  interface StackFrame {
    level: number
    depth: number
    node: MindMapNode
  }

  const stack: StackFrame[] = [{ level: useSingleH1AsRoot ? 1 : 0, depth: 0, node: root }]
  let seq = 1
  let totalNodes = 1

  for (let i = startIdx; i < headings.length && totalNodes < MINDMAP_MAX_NODES; i++) {
    const h = headings[i]
    while (stack.length > 1 && stack[stack.length - 1].level >= h.level) {
      stack.pop()
    }
    const parentFrame = stack[stack.length - 1]
    if (parentFrame.depth + 1 > MINDMAP_MAX_DEPTH) continue

    const nextNode: MindMapNode = {
      id: `n-${seq++}`,
      text: h.text,
      children: [],
    }
    parentFrame.node.children.push(nextNode)
    totalNodes += 1
    stack.push({ level: h.level, depth: parentFrame.depth + 1, node: nextNode })
  }

  return {
    doc: {
      version: MINDMAP_VERSION,
      layout: 'right',
      root,
    },
    headingCount: headings.length,
  }
}

/**
 * Escapes Markdown syntax characters in a single-line node label so exported
 * outlines stay clean and faithful when re-opened as Markdown.
 */
export function escapeMarkdownInline(text: string): string {
  const singleLine = text
    .replace(/\r\n?|\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!singleLine) return ''
  return singleLine
    .replace(/\\/g, '\\\\')
    .replace(/([`*_[\]<>])/g, '\\$1')
    .replace(/^([#+\->])/, '\\$1')
}

export type MarkdownOutlineStyle = 'list' | 'headings'

/**
 * One-way conversion from a `.mindmap` tree to a clean Markdown outline
 * document (`# Central Topic` + nested unordered list by default, or
 * `#`–`######` headings + nested list for deep branches).
 */
export function mindMapToMarkdownOutline(
  doc: MindMapDocument,
  style: MarkdownOutlineStyle = 'list',
): string {
  const lines: string[] = []
  const rootLabel = escapeMarkdownInline(doc.root.text) || 'Mind Map'
  lines.push(`# ${rootLabel}`)

  if (doc.root.children.length === 0) {
    return `${lines.join('\n')}\n`
  }

  if (style === 'headings') {
    const emitNode = (node: MindMapNode, depth: number): void => {
      const label = escapeMarkdownInline(node.text) || 'Untitled'
      if (depth <= 5) {
        lines.push('')
        lines.push(`${'#'.repeat(depth + 1)} ${label}`)
      } else {
        const indent = '  '.repeat(depth - 6)
        lines.push(`${indent}- ${label}`)
      }
      for (const child of node.children) {
        emitNode(child, depth + 1)
      }
    }
    for (const child of doc.root.children) {
      emitNode(child, 1)
    }
    return `${lines.join('\n')}\n`
  }

  lines.push('')
  const emitList = (node: MindMapNode, indentLevel: number): void => {
    const label = escapeMarkdownInline(node.text) || 'Untitled'
    lines.push(`${'  '.repeat(indentLevel)}- ${label}`)
    for (const child of node.children) {
      emitList(child, indentLevel + 1)
    }
  }
  for (const child of doc.root.children) {
    emitList(child, 0)
  }
  return `${lines.join('\n')}\n`
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export interface RenderedMindMapSvg {
  svg: string
  width: number
  height: number
}

const SVG_EXPORT_PADDING = 36

/**
 * Renders a `.mindmap` document into a standalone, self-contained vector SVG
 * string with resolved theme colors, accurate `viewBox`, XML-escaped multi-line
 * node text, cubic Bézier connectors, and collapsed `+N` badges. Zero scripts,
 * zero external URLs, zero network requests.
 */
export function renderMindMapToSvg(
  doc: MindMapDocument,
  palette: MindMapSvgPalette = DEFAULT_MINDMAP_SVG_PALETTE,
  precomputedLayout?: LayoutResult,
): RenderedMindMapSvg {
  const layout = precomputedLayout ?? computeMindMapLayout(doc)
  const minX = Math.floor(layout.bounds.minX - SVG_EXPORT_PADDING)
  const minY = Math.floor(layout.bounds.minY - SVG_EXPORT_PADDING)
  const width = Math.ceil(layout.bounds.width + SVG_EXPORT_PADDING * 2)
  const height = Math.ceil(layout.bounds.height + SVG_EXPORT_PADDING * 2)

  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${width} ${height}" width="${width}" height="${height}">`,
    `<rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="${escapeXml(palette.bg)}"/>`,
    '<g fill="none" stroke-linecap="round">',
  ]

  for (const edge of layout.edges) {
    parts.push(
      `<path d="${edge.path}" stroke="${escapeXml(palette.edgeColor)}" stroke-width="1.75"/>`,
    )
  }
  parts.push('</g>')

  const fontFamilyAttr = escapeXml(palette.fontFamily)

  for (const node of layout.nodes) {
    const isRoot = node.depth === 0
    const rx = isRoot ? 10 : 8
    const fill = isRoot ? palette.rootBg : palette.surface
    const stroke = isRoot ? palette.rootBorder : palette.nodeBorder
    const strokeWidth = isRoot ? 2 : 1
    const fontSize = isRoot ? 15 : 13
    const lineHeight = isRoot ? 22 : 20
    const fontWeight = isRoot ? '600' : '400'
    const padX = isRoot ? 20 : 14

    parts.push(
      `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${rx}" ry="${rx}" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="${strokeWidth}"/>`,
    )

    const lines = node.lines.length > 0 ? node.lines : [node.text]
    const totalTextHeight = lines.length * lineHeight
    const firstBaselineY = node.y + (node.height - totalTextHeight) / 2 + lineHeight * 0.74
    const textX = isRoot ? node.x + node.width / 2 : node.x + padX
    const anchor = isRoot ? 'middle' : 'start'

    parts.push(
      `<text x="${textX}" y="${Math.round(firstBaselineY * 10) / 10}" fill="${escapeXml(palette.ink)}" font-family="${fontFamilyAttr}" font-size="${fontSize}" font-weight="${fontWeight}" text-anchor="${anchor}">`,
    )
    for (let i = 0; i < lines.length; i++) {
      const dyAttr = i === 0 ? '' : ` dy="${lineHeight}"`
      parts.push(`<tspan x="${textX}"${dyAttr}>${escapeXml(lines[i])}</tspan>`)
    }
    parts.push('</text>')

    if (node.collapsed && node.hiddenDescendantCount > 0) {
      const badgeW = 24
      const badgeH = 18
      const badgeX = node.side === 'left' ? node.x - badgeW / 2 : node.x + node.width - badgeW / 2
      const badgeY = node.y + node.height / 2 - badgeH / 2
      parts.push(
        `<rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" rx="9" ry="9" fill="${escapeXml(palette.badgeBg)}" stroke="${escapeXml(palette.badgeBorder)}" stroke-width="1"/>`,
      )
      parts.push(
        `<text x="${badgeX + badgeW / 2}" y="${badgeY + 12.5}" fill="${escapeXml(palette.badgeInk)}" font-family="${fontFamilyAttr}" font-size="10" font-weight="600" text-anchor="middle">+${node.hiddenDescendantCount}</text>`,
      )
    }
  }

  parts.push('</svg>')
  return {
    svg: `${parts.join('\n')}\n`,
    width,
    height,
  }
}

/**
 * Rasterizes a standalone offline SVG string onto an offscreen canvas at `scale`
 * (default 2× Retina) and returns raw PNG bytes via `canvas.toBlob` +
 * `FileReader` (never `fetch(blob:)`, staying 100% CSP compliant).
 */
export async function svgStringToPngBytes(
  svgText: string,
  width: number,
  height: number,
  scale = 2,
): Promise<Uint8Array> {
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('Failed to decode SVG for PNG export'))
    el.src = dataUrl
  })

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const ctx2d = canvas.getContext('2d')
  if (!ctx2d) {
    throw new Error('Failed to acquire 2D canvas context for PNG export')
  }
  ctx2d.scale(scale, scale)
  ctx2d.drawImage(img, 0, 0, width, height)

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((out) => {
      if (out) resolve(out)
      else reject(new Error('Failed to encode PNG blob'))
    }, 'image/png')
  })

  if (typeof blob.arrayBuffer === 'function') {
    const buf = await blob.arrayBuffer()
    return new Uint8Array(buf)
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result))
      } else {
        reject(new Error('Failed to read PNG bytes'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read PNG blob'))
    reader.readAsArrayBuffer(blob)
  })
}

export function mindMapFileStem(filePath: string | null, fallbackBase: string): string {
  if (!filePath) return fallbackBase
  const base = filePath.split(/[\\/]/).pop() ?? ''
  const stem = base.replace(/\.mindmap$/i, '').trim()
  return stem.length > 0 ? stem : fallbackBase
}

export function formatMindMapExportFileName(
  filePath: string | null,
  ext: 'svg' | 'png',
  fallbackBase: string,
): string {
  return `${mindMapFileStem(filePath, fallbackBase)}.${ext}`
}

function escapeAltText(text: string): string {
  return (
    text
      .replace(/[\r\n]+/g, ' ')
      .replace(/([[\]\\])/g, '\\$1')
      .trim() || 'mindmap'
  )
}

function formatLinkDest(dest: string): string {
  return /[\s()]/.test(dest) ? `<${dest}>` : dest
}

export function formatMindMapEmbedMarkdown(opts: {
  svgRelPath: string
  altText: string
  sourceRelPath: string | null
  editLinkLabel: string
}): string {
  const imageLine = `![${escapeAltText(opts.altText)}](${formatLinkDest(opts.svgRelPath)})`
  if (!opts.sourceRelPath) return imageLine
  return `${imageLine}\n\n[${opts.editLinkLabel}](${formatLinkDest(opts.sourceRelPath)})`
}
