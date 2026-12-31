// Safe, zero-HTML-injection React Markdown renderer for Codex assistant responses
// (ADR 0024, Issue #324). Renders headings, paragraphs, lists, blockquotes, fenced
// code blocks, bold/italic/inline-code, and validated http(s) links purely as React
// elements — never uses `dangerouslySetInnerHTML`, guaranteeing zero XSS surface.

import type { ReactNode } from 'react'

function isSafeExternalHref(url: string): boolean {
  const trimmed = url.trim().toLowerCase()
  return trimmed.startsWith('https://') || trimmed.startsWith('http://')
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let rest = text
  let idx = 0

  while (rest.length > 0) {
    // Inline code: `code`
    const codeMatch = /^`([^`\n]+)`/.exec(rest)
    if (codeMatch) {
      nodes.push(
        <code key={`${keyPrefix}-c-${idx++}`} className="wb-codex-inline-code">
          {codeMatch[1]}
        </code>,
      )
      rest = rest.slice(codeMatch[0].length)
      continue
    }

    // Markdown link: [label](url)
    const linkMatch = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(rest)
    if (linkMatch) {
      const label = linkMatch[1]
      const href = linkMatch[2]
      if (isSafeExternalHref(href)) {
        nodes.push(
          <a
            key={`${keyPrefix}-a-${idx++}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="wb-codex-md-link"
          >
            {label}
          </a>,
        )
      } else {
        nodes.push(<span key={`${keyPrefix}-t-${idx++}`}>{label}</span>)
      }
      rest = rest.slice(linkMatch[0].length)
      continue
    }

    // Bold: **text**
    const boldMatch = /^\*\*([^*\n]+)\*\*/.exec(rest)
    if (boldMatch) {
      nodes.push(<strong key={`${keyPrefix}-b-${idx++}`}>{boldMatch[1]}</strong>)
      rest = rest.slice(boldMatch[0].length)
      continue
    }

    // Italic: *text*
    const italicMatch = /^\*([^*\n]+)\*/.exec(rest)
    if (italicMatch) {
      nodes.push(<em key={`${keyPrefix}-i-${idx++}`}>{italicMatch[1]}</em>)
      rest = rest.slice(italicMatch[0].length)
      continue
    }

    // Advance until next potential inline token so plain text stays compact.
    const nextSpecial = rest.slice(1).search(/[`[*[]/)
    if (nextSpecial === -1) {
      nodes.push(rest)
      break
    }
    nodes.push(rest.slice(0, nextSpecial + 1))
    rest = rest.slice(nextSpecial + 1)
  }

  return nodes
}

export function CodexMarkdown(props: { text: string }) {
  const lines = props.text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let keyIdx = 0

  while (i < lines.length) {
    const line = lines[i]

    if (line.trim() === '') {
      i++
      continue
    }

    // Fenced code block ```lang
    const fence = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line.trim())
    if (fence) {
      const lang = fence[1] || ''
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++ // consume closing fence
      blocks.push(
        <pre key={`code-${keyIdx++}`} className="wb-codex-codeblock" data-lang={lang || undefined}>
          <code>{codeLines.join('\n')}</code>
        </pre>,
      )
      continue
    }

    // Heading #..###
    const heading = /^(#{1,4})\s+(.+)$/.exec(line)
    if (heading) {
      const level = heading[1].length
      const content = renderInline(heading[2], `h-${keyIdx}`)
      blocks.push(
        <div key={`h-${keyIdx++}`} className={`wb-codex-md-h wb-codex-md-h${level}`}>
          {content}
        </div>,
      )
      i++
      continue
    }

    // Blockquote
    if (line.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].startsWith('>')) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      blocks.push(
        <blockquote key={`q-${keyIdx++}`} className="wb-codex-md-quote">
          {renderInline(quoteLines.join(' '), `q-${keyIdx}`)}
        </blockquote>,
      )
      continue
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''))
        i++
      }
      blocks.push(
        <ul key={`ul-${keyIdx++}`} className="wb-codex-md-list">
          {items.map((item, j) => (
            <li key={j}>{renderInline(item, `ul-${keyIdx}-${j}`)}</li>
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
        i++
      }
      blocks.push(
        <ol key={`ol-${keyIdx++}`} className="wb-codex-md-list">
          {items.map((item, j) => (
            <li key={j}>{renderInline(item, `ol-${keyIdx}-${j}`)}</li>
          ))}
        </ol>,
      )
      continue
    }

    // Regular paragraph (merge consecutive plain lines)
    const paraLines: string[] = [line]
    i++
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !lines[i].startsWith('>') &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    blocks.push(
      <p key={`p-${keyIdx++}`} className="wb-codex-md-p">
        {renderInline(paraLines.join('\n'), `p-${keyIdx}`)}
      </p>,
    )
  }

  return <div className="wb-codex-md">{blocks}</div>
}
