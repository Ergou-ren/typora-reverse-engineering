// Pure React safe Markdown renderer for Antigravity assistant responses
// (ADR 0025, Issue #332). ZERO `innerHTML` / `dangerouslySetInnerHTML`:
// every heading, paragraph, list, code fence, inline code, emphasis, and
// safe `http(s)` link is rendered as escaped React nodes.

import type { ReactNode } from 'react'

function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/** Renders inline Markdown (`code`, **bold**, *italic*, [label](https://...)) safely as React nodes. */
function renderInline(
  text: string,
  keyPrefix: string,
  onOpenUrl?: (url: string) => void,
): ReactNode[] {
  const nodes: ReactNode[] = []
  // Match inline code, links, bold, or italic without catastrophic backtracking.
  const tokenRe = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let idx = 0

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const key = `${keyPrefix}-${idx++}`
    if (match[1] !== undefined) {
      nodes.push(
        <code key={key} className="wb-agy-inline-code">
          {match[1]}
        </code>,
      )
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const label = match[2]
      const href = match[3]
      if (isSafeExternalUrl(href)) {
        nodes.push(
          <a
            key={key}
            className="wb-agy-link"
            href={href}
            rel="noopener noreferrer"
            onClick={(e) => {
              e.preventDefault()
              onOpenUrl?.(href)
            }}
          >
            {label}
          </a>,
        )
      } else {
        // Unsafe scheme (e.g. javascript:, data:, file:): render inert plain text.
        nodes.push(label)
      }
    } else if (match[4] !== undefined) {
      nodes.push(<strong key={key}>{match[4]}</strong>)
    } else if (match[5] !== undefined) {
      nodes.push(<em key={key}>{match[5]}</em>)
    }
    lastIndex = tokenRe.lastIndex
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

export interface AntigravityMarkdownProps {
  text: string
  onOpenExternalUrl?: (url: string) => void
}

export function AntigravityMarkdown({ text, onOpenExternalUrl }: AntigravityMarkdownProps) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let blockIdx = 0

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block ```lang
    const fenceMatch = /^```([^\s`]*)\s*$/.exec(line)
    if (fenceMatch) {
      const lang = fenceMatch[1] || ''
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1 // consume closing fence
      const key = `blk-${blockIdx++}`
      blocks.push(
        <div key={key} className="wb-agy-codeblock">
          {lang && <div className="wb-agy-codeblock-lang">{lang}</div>}
          <pre className="wb-agy-codeblock-pre">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>,
      )
      continue
    }

    if (line.trim() === '') {
      i += 1
      continue
    }

    // Headings # .. ####
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line)
    if (headingMatch) {
      const level = headingMatch[1].length
      const content = renderInline(headingMatch[2].trim(), `h-${blockIdx}`, onOpenExternalUrl)
      const key = `blk-${blockIdx++}`
      if (level === 1) {
        blocks.push(
          <h3 key={key} className="wb-agy-h1">
            {content}
          </h3>,
        )
      } else if (level === 2) {
        blocks.push(
          <h4 key={key} className="wb-agy-h2">
            {content}
          </h4>,
        )
      } else {
        blocks.push(
          <h5 key={key} className="wb-agy-h3">
            {content}
          </h5>,
        )
      }
      i += 1
      continue
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''))
        i += 1
      }
      const key = `blk-${blockIdx++}`
      blocks.push(
        <blockquote key={key} className="wb-agy-quote">
          {renderInline(quoteLines.join(' '), `q-${blockIdx}`, onOpenExternalUrl)}
        </blockquote>,
      )
      continue
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''))
        i += 1
      }
      const key = `blk-${blockIdx++}`
      blocks.push(
        <ul key={key} className="wb-agy-list">
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>
              {renderInline(item, `${key}-li-${idx}`, onOpenExternalUrl)}
            </li>
          ))}
        </ul>,
      )
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i += 1
      }
      const key = `blk-${blockIdx++}`
      blocks.push(
        <ol key={key} className="wb-agy-list wb-agy-list-ordered">
          {items.map((item, idx) => (
            <li key={`${key}-ol-${idx}`}>
              {renderInline(item, `${key}-ol-${idx}`, onOpenExternalUrl)}
            </li>
          ))}
        </ol>,
      )
      continue
    }

    // Paragraph (consecutive plain lines)
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i += 1
    }
    const key = `blk-${blockIdx++}`
    blocks.push(
      <p key={key} className="wb-agy-para">
        {renderInline(paraLines.join('\n'), key, onOpenExternalUrl)}
      </p>,
    )
  }

  return <div className="wb-agy-md">{blocks}</div>
}
