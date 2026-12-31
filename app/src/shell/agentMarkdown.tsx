// Shared Pure-React Safe Markdown Renderer & Backflow Action Bar for Agent Panels
// (`AntigravityPanel` & `CodexPanel`, Issue #341).
//
// Security & design invariants:
// - ZERO `innerHTML` / `dangerouslySetInnerHTML`: every heading, paragraph, list,
//   blockquote, code fence, inline code, emphasis, safe `http(s)` link, and workspace
//   `file:line` reference is rendered purely as escaped React elements.
// - Workspace `path:line` / `path:start-end` links are strictly validated by
//   `agentBackflow.ts` (rejects `..`, absolute paths, URLs, clock times, unsafe schemes).
// - Pure-paper restrained micro-action bars (zero dark solid primary buttons) across
//   all 4 themes, honoring streaming state (only Copy shown while streaming to avoid
//   writing partial chunks).

import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '../i18n'
import { Check, Copy, Icon } from '../ui/Icon'
import {
  parseWorkspaceFileRef,
  tokenizeWorkspaceFileRefs,
  type FocusedMarkdownTargetState,
  type WorkspaceFileLineRef,
} from './agentBackflow'

export type AgentMarkdownTheme = 'agy' | 'codex'

export interface AgentBackflowHandlers {
  /** Current focused Markdown card / selection availability for disabled visual hints & tooltips. */
  targetState: FocusedMarkdownTargetState
  /** Refresh target state cheaply on hover/focus (O(1) read, zero per-keystroke overhead). */
  onRefreshTargetState?: () => void
  onOpenFileRef?: (ref: WorkspaceFileLineRef) => void
  onReplaceSelection?: (text: string) => void
  onInsertAtCursor?: (text: string) => void
  onNewDocument?: (text: string) => void
  onCopyText?: (text: string) => Promise<boolean> | boolean
}

export interface AgentMarkdownProps {
  text: string
  variant: AgentMarkdownTheme
  /** True while the assistant message is actively streaming (hides direct write-back buttons). */
  streaming?: boolean
  onOpenExternalUrl?: (url: string) => void
  backflow?: AgentBackflowHandlers
}

function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

interface ActionBarProps {
  text: string
  streaming?: boolean
  backflow?: AgentBackflowHandlers
  scope: 'codeblock' | 'para' | 'reply'
}

function BackflowActionBar({ text, streaming, backflow, scope }: ActionBarProps) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current)
    }
  }, [])

  if (!backflow || !text.trim()) return null

  const canReplace = backflow.targetState.kind === 'markdown-selection'
  const canInsert =
    backflow.targetState.kind === 'markdown-selection' ||
    backflow.targetState.kind === 'markdown-caret'

  const replaceTooltip = canReplace
    ? t('agentBackflow.replaceSelectionTip')
    : backflow.targetState.kind === 'markdown-caret'
      ? t('agentBackflow.disabledNoSelection')
      : t('agentBackflow.disabledNoMarkdown')

  const insertTooltip = canInsert
    ? t('agentBackflow.insertAtCursorTip')
    : t('agentBackflow.disabledNoMarkdown')

  const handleCopy = async () => {
    if (!backflow.onCopyText) return
    const ok = await backflow.onCopyText(text)
    if (!ok) return
    setCopied(true)
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setCopied(false)
    }, 1500)
  }

  const testId =
    scope === 'codeblock'
      ? 'agent-codeblock-actions'
      : scope === 'para'
        ? 'agent-para-actions'
        : 'agent-reply-actions'

  return (
    <div
      className={`wb-agent-backflow-bar is-${scope}`}
      data-testid={testId}
      onPointerEnter={() => backflow.onRefreshTargetState?.()}
      onFocus={() => backflow.onRefreshTargetState?.()}
    >
      {!streaming && (
        <div className="wb-agent-backflow-group">
          {backflow.onReplaceSelection && (
            <button
              type="button"
              className={`wb-agent-bf-btn wb-agent-bf-btn-accent${canReplace ? '' : ' is-disabled'}`}
              data-testid="agent-bf-replace"
              aria-disabled={!canReplace}
              title={replaceTooltip}
              onClick={() => backflow.onReplaceSelection?.(text)}
            >
              {t('agentBackflow.replaceSelection')}
            </button>
          )}
          {backflow.onInsertAtCursor && (
            <button
              type="button"
              className={`wb-agent-bf-btn${canInsert ? '' : ' is-disabled'}`}
              data-testid="agent-bf-insert"
              aria-disabled={!canInsert}
              title={insertTooltip}
              onClick={() => backflow.onInsertAtCursor?.(text)}
            >
              {t('agentBackflow.insertAtCursor')}
            </button>
          )}
          {backflow.onNewDocument && (
            <button
              type="button"
              className="wb-agent-bf-btn"
              data-testid="agent-bf-newdoc"
              title={t('agentBackflow.newDocumentTip')}
              onClick={() => backflow.onNewDocument?.(text)}
            >
              {t('agentBackflow.newDocument')}
            </button>
          )}
        </div>
      )}

      {backflow.onCopyText && (
        <button
          type="button"
          className={`wb-agent-bf-btn wb-agent-bf-btn-copy${copied ? ' is-copied' : ''}`}
          data-testid="agent-bf-copy"
          title={copied ? t('agentBackflow.copied') : t('agentBackflow.copy')}
          aria-label={copied ? t('agentBackflow.copied') : t('agentBackflow.copy')}
          onClick={() => void handleCopy()}
        >
          <Icon icon={copied ? Check : Copy} size={11} />
          <span>{copied ? t('agentBackflow.copied') : t('agentBackflow.copy')}</span>
        </button>
      )}
    </div>
  )
}

function renderFileRefButton(
  ref: WorkspaceFileLineRef,
  key: string,
  inlineCode: boolean,
  onOpenFileRef: (ref: WorkspaceFileLineRef) => void,
): ReactNode {
  const label = t('agentBackflow.jumpToFile', { target: ref.raw })
  return (
    <button
      key={key}
      type="button"
      className={`wb-agent-fileref${inlineCode ? ' is-code' : ''}`}
      data-testid="agent-file-ref"
      data-file-path={ref.relPath}
      data-file-line={ref.startLine}
      data-file-end-line={ref.endLine}
      title={label}
      aria-label={label}
      onClick={() => onOpenFileRef(ref)}
    >
      {ref.raw}
    </button>
  )
}

function renderPlainWithFileRefs(
  plain: string,
  keyPrefix: string,
  onOpenFileRef?: (ref: WorkspaceFileLineRef) => void,
): ReactNode[] {
  if (!onOpenFileRef || !plain.includes(':')) {
    return plain ? [plain] : []
  }
  const tokens = tokenizeWorkspaceFileRefs(plain)
  return tokens.map((tok, idx) =>
    tok.kind === 'fileref'
      ? renderFileRefButton(tok.ref, `${keyPrefix}-fr-${idx}`, false, onOpenFileRef)
      : tok.text,
  )
}

/**
 * Renders inline Markdown (`code`, **bold**, *italic*, [label](https://...), and
 * validated workspace `file:line` references) purely as escaped React nodes.
 */
function renderInline(
  text: string,
  keyPrefix: string,
  inlineCodeClass: string,
  linkClass: string,
  onOpenExternalUrl?: (url: string) => void,
  onOpenFileRef?: (ref: WorkspaceFileLineRef) => void,
): ReactNode[] {
  const nodes: ReactNode[] = []
  const tokenRe = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let idx = 0

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        ...renderPlainWithFileRefs(
          text.slice(lastIndex, match.index),
          `${keyPrefix}-p-${idx++}`,
          onOpenFileRef,
        ),
      )
    }
    const key = `${keyPrefix}-${idx++}`
    if (match[1] !== undefined) {
      const codeText = match[1]
      const fileRef = onOpenFileRef ? parseWorkspaceFileRef(codeText) : null
      if (fileRef && onOpenFileRef) {
        nodes.push(renderFileRefButton(fileRef, key, true, onOpenFileRef))
      } else {
        nodes.push(
          <code key={key} className={inlineCodeClass}>
            {codeText}
          </code>,
        )
      }
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const label = match[2]
      const href = match[3]
      if (isSafeExternalUrl(href)) {
        nodes.push(
          <a
            key={key}
            className={linkClass}
            href={href}
            target={onOpenExternalUrl ? undefined : '_blank'}
            rel="noopener noreferrer"
            onClick={
              onOpenExternalUrl
                ? (e) => {
                    e.preventDefault()
                    onOpenExternalUrl(href)
                  }
                : undefined
            }
          >
            {label}
          </a>,
        )
      } else {
        // Unsafe scheme (e.g. javascript:, data:, file:): render inert plain text.
        nodes.push(<span key={key}>{label}</span>)
      }
    } else if (match[4] !== undefined) {
      nodes.push(
        <strong key={key}>{renderPlainWithFileRefs(match[4], `${key}-b`, onOpenFileRef)}</strong>,
      )
    } else if (match[5] !== undefined) {
      nodes.push(<em key={key}>{renderPlainWithFileRefs(match[5], `${key}-i`, onOpenFileRef)}</em>)
    }
    lastIndex = tokenRe.lastIndex
  }

  if (lastIndex < text.length) {
    nodes.push(
      ...renderPlainWithFileRefs(text.slice(lastIndex), `${keyPrefix}-tail`, onOpenFileRef),
    )
  }
  return nodes
}

export const AgentMarkdown = memo(function AgentMarkdown({
  text,
  variant,
  streaming = false,
  onOpenExternalUrl,
  backflow,
}: AgentMarkdownProps) {
  const isAgy = variant === 'agy'
  const rootClass = isAgy ? 'wb-agy-md' : 'wb-codex-md'
  const inlineCodeClass = isAgy ? 'wb-agy-inline-code' : 'wb-codex-inline-code'
  const linkClass = isAgy ? 'wb-agy-link' : 'wb-codex-md-link'
  const onOpenFileRef = backflow?.onOpenFileRef

  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let blockIdx = 0
  let blockCount = 0
  let codeBlockCount = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmedLine = line.trim()

    // Fenced code block: 3+ backticks with optional info string (e.g. ```ts title="x" or ````markdown).
    // Per CommonMark, info strings cannot contain backticks so inline ```foo``` stays a paragraph.
    const fenceMatch = /^(`{3,})([^`]*)$/.exec(trimmedLine)
    if (fenceMatch) {
      const fenceLen = fenceMatch[1].length
      const infoStr = fenceMatch[2].trim()
      const lang = infoStr ? infoStr.split(/\s+/)[0] : ''
      const closeFenceRe = new RegExp(`^\`{${fenceLen},}\\s*$`)
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !closeFenceRe.test(lines[i].trim())) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1 // consume closing fence
      const rawCode = codeLines.join('\n')
      const key = `blk-${blockIdx++}`
      blockCount += 1
      codeBlockCount += 1

      if (isAgy) {
        blocks.push(
          <div key={key} className="wb-agy-codeblock" data-lang={lang || undefined}>
            {lang && <div className="wb-agy-codeblock-lang">{lang}</div>}
            <pre className="wb-agy-codeblock-pre">
              <code>{rawCode}</code>
            </pre>
            <BackflowActionBar
              text={rawCode}
              streaming={streaming}
              backflow={backflow}
              scope="codeblock"
            />
          </div>,
        )
      } else {
        blocks.push(
          <div key={key} className="wb-codex-codeblock-wrap" data-lang={lang || undefined}>
            {lang && <div className="wb-codex-codeblock-lang">{lang}</div>}
            <pre className="wb-codex-codeblock" data-lang={lang || undefined}>
              <code>{rawCode}</code>
            </pre>
            <BackflowActionBar
              text={rawCode}
              streaming={streaming}
              backflow={backflow}
              scope="codeblock"
            />
          </div>,
        )
      }
      continue
    }

    if (trimmedLine === '') {
      i += 1
      continue
    }

    // Headings # .. ###### (streaming empty prefix like "## " falls through to paragraph safely).
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line)
    if (headingMatch && headingMatch[2].trim().length > 0) {
      const level = headingMatch[1].length
      const content = renderInline(
        headingMatch[2].trim(),
        `h-${blockIdx}`,
        inlineCodeClass,
        linkClass,
        onOpenExternalUrl,
        onOpenFileRef,
      )
      const key = `blk-${blockIdx++}`
      blockCount += 1
      if (isAgy) {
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
      } else {
        const clampedLevel = Math.min(level, 4)
        blocks.push(
          <div key={key} className={`wb-codex-md-h wb-codex-md-h${clampedLevel}`}>
            {content}
          </div>,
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
      const rawQuote = quoteLines.join('\n')
      const key = `blk-${blockIdx++}`
      blockCount += 1
      blocks.push(
        <div key={key} className="wb-agent-block-wrap">
          <blockquote className={isAgy ? 'wb-agy-quote' : 'wb-codex-md-quote'}>
            {renderInline(
              quoteLines.join(' '),
              `q-${blockIdx}`,
              inlineCodeClass,
              linkClass,
              onOpenExternalUrl,
              onOpenFileRef,
            )}
          </blockquote>
          <BackflowActionBar
            text={rawQuote}
            streaming={streaming}
            backflow={backflow}
            scope="para"
          />
        </div>,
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
      blockCount += 1
      blocks.push(
        <ul key={key} className={isAgy ? 'wb-agy-list' : 'wb-codex-md-list'}>
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>
              {renderInline(
                item,
                `${key}-li-${idx}`,
                inlineCodeClass,
                linkClass,
                onOpenExternalUrl,
                onOpenFileRef,
              )}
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
      blockCount += 1
      blocks.push(
        <ol key={key} className={isAgy ? 'wb-agy-list wb-agy-list-ordered' : 'wb-codex-md-list'}>
          {items.map((item, idx) => (
            <li key={`${key}-ol-${idx}`}>
              {renderInline(
                item,
                `${key}-ol-${idx}`,
                inlineCodeClass,
                linkClass,
                onOpenExternalUrl,
                onOpenFileRef,
              )}
            </li>
          ))}
        </ol>,
      )
      continue
    }

    // Paragraph: ALWAYS consume the current line unconditionally first so the
    // outer `while (i < lines.length)` loop is mathematically guaranteed to make
    // forward progress on every possible streaming prefix (Issue #341 P0 fix).
    const paraLines: string[] = [line]
    i += 1
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^`{3,}[^`]*$/.test(lines[i].trim()) &&
      !/^#{1,6}\s+\S/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i += 1
    }
    const rawPara = paraLines.join('\n')
    const key = `blk-${blockIdx++}`
    blockCount += 1
    blocks.push(
      <div key={key} className="wb-agent-block-wrap">
        <p className={isAgy ? 'wb-agy-para' : 'wb-codex-md-p'}>
          {renderInline(rawPara, key, inlineCodeClass, linkClass, onOpenExternalUrl, onOpenFileRef)}
        </p>
        <BackflowActionBar text={rawPara} streaming={streaming} backflow={backflow} scope="para" />
      </div>,
    )
  }

  // Show a clean, always-visible reply-level backflow bar unless the entire reply
  // consists solely of a single code block (which already displays its own permanent bar).
  const showReplyBar = Boolean(
    backflow && text.trim() && !(blockCount === 1 && codeBlockCount === 1),
  )

  return (
    <div className={rootClass}>
      {blocks}
      {showReplyBar && (
        <BackflowActionBar text={text} streaming={streaming} backflow={backflow} scope="reply" />
      )}
    </div>
  )
})
