// Sidebar Backlinks panel (ADR 0017 §2.1 & §2.2, Issue #178, #272).
// Renders collapsible pure floating source-document cards with M2·C1 icons,
// inline C1 highlight pills (pure React text split — never dangerouslySetInnerHTML),
// lightweight line metadata, and hover C1 jump affordance.
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { onLocaleChange, t } from '../i18n'
import type { MdBacklinkItem } from '../platform/types'
import { EmptyState } from '../ui/EmptyState'
import { ArrowUpRight, ChevronDown, ChevronRight, Icon, Link2, MarkdownBadgeIcon } from '../ui/Icon'
import type { CardManager } from './cardManager'
import { getUi, subscribeUi } from './uiStore'
import {
  getBacklinksFor,
  getWorkspaceIndexVersion,
  loadBacklinksFor,
  subscribeWorkspaceIndex,
} from './workspaceIndex'

interface BacklinkGroup {
  sourcePath: string
  sourceTitle: string
  items: MdBacklinkItem[]
}

function groupBacklinks(items: MdBacklinkItem[]): BacklinkGroup[] {
  const groups: BacklinkGroup[] = []
  let current: BacklinkGroup | null = null
  for (const item of items) {
    if (!current || current.sourcePath !== item.sourcePath) {
      current = {
        sourcePath: item.sourcePath,
        sourceTitle: item.sourceTitle,
        items: [item],
      }
      groups.push(current)
    } else {
      current.items.push(item)
    }
  }
  return groups
}

function normalizeTargetStem(raw: string): string {
  return raw
    .trim()
    .replace(/\.m(?:d|arkdown)$/i, '')
    .toLowerCase()
}

/** Pure React inline highlighter for backlink citation context (no innerHTML). */
function renderBacklinkContext(item: MdBacklinkItem): ReactNode {
  const text = item.context
  if (!text) {
    return <span className="wb-backlinks-hl">{item.alias || item.targetRaw}</span>
  }

  const targetStem = normalizeTargetStem(item.targetRaw)
  const targetLower = item.targetRaw.trim().toLowerCase()
  const aliasLower = item.alias.trim().toLowerCase()

  if (item.kind === 'wikilink') {
    const out: ReactNode[] = []
    const re = /\[\[([^\]]+)\]\]/g
    let lastIndex = 0
    let matchedAny = false
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      const inner = match[1]
      const [beforePipe, afterPipe] = inner.split('|')
      const baseTarget = normalizeTargetStem(beforePipe.split('#')[0] ?? '')
      const pipeAlias = (afterPipe ?? '').trim().toLowerCase()
      const matches =
        baseTarget === targetStem ||
        inner.trim().toLowerCase() === targetLower ||
        (aliasLower !== '' && pipeAlias === aliasLower)
      if (!matches) continue
      matchedAny = true
      if (match.index > lastIndex) out.push(text.slice(lastIndex, match.index))
      out.push(
        <span className="wb-backlinks-hl" key={`wl-${match.index}`}>
          {match[0]}
        </span>,
      )
      lastIndex = match.index + match[0].length
    }
    if (matchedAny) {
      if (lastIndex < text.length) out.push(text.slice(lastIndex))
      return out
    }
  } else {
    const out: ReactNode[] = []
    const re = /\[([^\]]+)\]\(([^)]+)\)/g
    let lastIndex = 0
    let matchedAny = false
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      const label = match[1]
      const url = match[2].trim().toLowerCase()
      const urlBase = normalizeTargetStem(url.split('#')[0] ?? '')
      const matches =
        (targetLower !== '' && url.includes(targetLower)) ||
        (targetStem !== '' && urlBase.endsWith(targetStem)) ||
        (aliasLower !== '' && label.trim().toLowerCase() === aliasLower)
      if (!matches) continue
      matchedAny = true
      if (match.index > lastIndex) out.push(text.slice(lastIndex, match.index))
      out.push(
        <span className="wb-backlinks-hl" key={`md-${match.index}`}>
          {match[0]}
        </span>,
      )
      lastIndex = match.index + match[0].length
    }
    if (matchedAny) {
      if (lastIndex < text.length) out.push(text.slice(lastIndex))
      return out
    }
  }

  // Fallback: highlight first case-insensitive occurrence of alias or targetRaw
  const needle = (item.alias || item.targetRaw).trim()
  if (needle) {
    const idx = text.toLowerCase().indexOf(needle.toLowerCase())
    if (idx !== -1) {
      return [
        idx > 0 ? text.slice(0, idx) : null,
        <span className="wb-backlinks-hl" key="fb">
          {text.slice(idx, idx + needle.length)}
        </span>,
        idx + needle.length < text.length ? text.slice(idx + needle.length) : null,
      ]
    }
  }

  return text
}

export function BacklinksPanel(props: { manager: CardManager }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const indexVersion = useSyncExternalStore(subscribeWorkspaceIndex, getWorkspaceIndexVersion)
  const [, setTick] = useState(0)
  const focused = props.manager.focused
  const isMarkdown = focused?.kind === 'markdown'
  const cardPath = isMarkdown ? focused.path() : null
  const [collapseState, setCollapseState] = useState<{
    scope: string | null
    groups: Set<string>
  }>(() => ({ scope: cardPath, groups: new Set() }))
  const collapsedGroups =
    collapseState.scope === cardPath ? collapseState.groups : new Set<string>()

  useEffect(() => {
    const bump = () => setTick((n) => n + 1)
    const unsubManager = props.manager.onChange(bump)
    const unsubLocale = onLocaleChange(bump)
    return () => {
      unsubManager()
      unsubLocale()
    }
  }, [props.manager])

  useEffect(() => {
    if (!focused || focused.kind !== 'markdown') return
    return focused.onChange((e) => {
      if (e.type === 'path' || e.type === 'title') setTick((n) => n + 1)
    })
  }, [focused])

  useEffect(() => {
    if (!cardPath || !ui.workspaceRoot) return
    void loadBacklinksFor(cardPath)
  }, [cardPath, ui.workspaceRoot, indexVersion])

  if (!isMarkdown) {
    return <EmptyState icon={Link2} description={t('backlinks.notMarkdown')} />
  }

  if (!cardPath) {
    return <EmptyState icon={Link2} description={t('backlinks.unsavedDoc')} />
  }

  const items = getBacklinksFor(cardPath)
  if (items.length === 0) {
    return <EmptyState icon={Link2} description={t('backlinks.empty')} />
  }

  const groups = groupBacklinks(items)

  const handleOpenBacklink = async (item: MdBacklinkItem) => {
    const opened = await props.manager.open(item.sourcePath)
    opened?.locate?.({ line: item.line, flash: true })
  }

  const toggleGroup = (sourcePath: string) => {
    setCollapseState((prev) => {
      const base = prev.scope === cardPath ? prev.groups : new Set<string>()
      const next = new Set(base)
      if (next.has(sourcePath)) next.delete(sourcePath)
      else next.add(sourcePath)
      return { scope: cardPath, groups: next }
    })
  }

  return (
    <div className="wb-backlinks" data-testid="backlinks-panel">
      {groups.map((group) => {
        const isCollapsed = collapsedGroups.has(group.sourcePath)
        return (
          <div
            className={`wb-backlinks-group ${isCollapsed ? 'collapsed' : ''}`.trim()}
            key={group.sourcePath}
          >
            <button
              type="button"
              className="wb-backlinks-group-hdr"
              aria-expanded={!isCollapsed}
              aria-label={`${isCollapsed ? t('backlinks.expandGroup') : t('backlinks.collapseGroup')}: ${group.sourceTitle}`}
              title={group.sourcePath}
              onClick={() => toggleGroup(group.sourcePath)}
            >
              <span className="wb-backlinks-caret" aria-hidden="true">
                <Icon icon={isCollapsed ? ChevronRight : ChevronDown} size={12} />
              </span>
              <span className="wb-backlinks-doc-icon" aria-hidden="true">
                <MarkdownBadgeIcon size={14} />
              </span>
              <span className="wb-backlinks-doc-title">{group.sourceTitle}</span>
              <span className="wb-backlinks-count" aria-label={String(group.items.length)}>
                {group.items.length}
              </span>
            </button>
            {!isCollapsed && (
              <div className="wb-backlinks-items">
                {group.items.map((item, idx) => (
                  <button
                    key={`${item.sourcePath}:${item.line}:${item.col}:${idx}`}
                    type="button"
                    className="wb-backlinks-item"
                    data-kind={item.kind}
                    onClick={() => void handleOpenBacklink(item)}
                  >
                    <div className="wb-backlinks-context">{renderBacklinkContext(item)}</div>
                    <div className="wb-backlinks-foot">
                      <span className="wb-backlinks-meta">
                        <span
                          className="wb-backlinks-line"
                          aria-label={t('backlinks.lineLabel', { line: item.line })}
                        >
                          {`L${item.line}`}
                        </span>
                        {item.kind === 'markdown' && (
                          <span className="wb-backlinks-kind" data-kind="markdown">
                            {`· ${t('backlinks.kindMarkdown')}`}
                          </span>
                        )}
                      </span>
                      <span className="wb-backlinks-jump" aria-hidden="true">
                        {t('backlinks.jump')}
                        <Icon icon={ArrowUpRight} size={11} />
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
