// Sidebar Backlinks panel (ADR 0017 §2.1 & §2.2, Issue #178).
// Shows all incoming links (`[[wikilink]]` and standard relative `.md` links)
// pointing to the currently focused Markdown card, merging SQLite v5 cache with
// open dirty-card 500ms Live Overlays. Clicking an entry opens/focuses the
// source document and smoothly scrolls + flashes the referencing line.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { onLocaleChange, t } from '../i18n'
import type { MdBacklinkItem } from '../platform/types'
import { EmptyState } from '../ui/EmptyState'
import { Link2 } from '../ui/Icon'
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

export function BacklinksPanel(props: { manager: CardManager }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const indexVersion = useSyncExternalStore(subscribeWorkspaceIndex, getWorkspaceIndexVersion)
  const [, setTick] = useState(0)

  const focused = props.manager.focused
  const isMarkdown = focused?.kind === 'markdown'
  const cardPath = isMarkdown ? focused.path() : null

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

  return (
    <div className="wb-backlinks" data-testid="backlinks-panel">
      {groups.map((group) => (
        <div className="wb-backlinks-group" key={group.sourcePath}>
          <div className="wb-backlinks-group-hdr" title={group.sourcePath}>
            <span className="wb-backlinks-doc-title">{group.sourceTitle}</span>
            <span className="wb-backlinks-count" aria-label={String(group.items.length)}>
              {group.items.length}
            </span>
          </div>
          {group.items.map((item, idx) => (
            <button
              key={`${item.sourcePath}:${item.line}:${item.col}:${idx}`}
              type="button"
              className="wb-backlinks-item"
              onClick={() => void handleOpenBacklink(item)}
            >
              <div className="wb-backlinks-meta">
                <span className="wb-backlinks-line">
                  {t('backlinks.lineLabel', { line: item.line })}
                </span>
                <span className="wb-backlinks-kind" data-kind={item.kind}>
                  {item.kind === 'wikilink'
                    ? t('backlinks.kindWikilink')
                    : t('backlinks.kindMarkdown')}
                </span>
              </div>
              <div className="wb-backlinks-context">{item.context || item.targetRaw}</div>
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}
