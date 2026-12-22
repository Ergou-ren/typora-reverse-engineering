// Command palette overlay (§7.1): warm panel ~13% from the top, 580px wide.
// Esc / backdrop closes; focus returns to the previously focused element.
import { t, type Key } from '../../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CardManager } from '../cardManager'
import { getWorkspaceFiles } from '../workspaceFiles'
import {
  filterPaletteItems,
  fileItems,
  commandItems,
  type PaletteItem,
  type PaletteAction,
} from './paletteModel'
import { listCommands } from '../../commands/registry'

export interface PaletteProps {
  manager: CardManager
  onClose: () => void
  runCommand: (id: string) => void
  shortcutFor: (commandId: string) => string | null
  actions: {
    newDocument: () => void
    newTerminal: (opts?: { mode?: 'split' | 'replace' }) => void
    openPanel: (panel: 'home' | 'search' | 'sessions') => void
  }
}

function buildItems(props: PaletteProps): PaletteItem[] {
  const items: PaletteItem[] = []
  // 调度区 — shelf cards, front first.
  for (const cardId of props.manager.shelf) {
    const card = props.manager.cards.find((c) => props.manager.cardId(c) === cardId)
    if (!card) continue
    items.push({
      id: `shelf:${cardId}`,
      group: 'shelf',
      title: card.title(),
      detail: card.path() ?? undefined,
      keywords: [],
      action: { kind: 'swapIn', cardId },
    })
  }
  items.push(...fileItems(getWorkspaceFiles()))
  items.push({
    id: 'create:new',
    group: 'create',
    title: t('palette.newDocument'),
    keywords: ['xinjian', 'new', 'wendang'],
    action: { kind: 'command', commandId: '__palette.newDocument' },
  })
  items.push({
    id: 'create:terminal',
    group: 'create',
    title: t('palette.newTerminal'),
    keywords: ['terminal', 'zhongduan', 'shell', 'cmd', 'pty', 'xinjian', 'new'],
    action: { kind: 'command', commandId: '__palette.newTerminal' },
  })
  items.push({
    id: 'panel:home',
    group: 'panels',
    title: t('palette.homePanel'),
    keywords: ['home', 'zhuye'],
    action: { kind: 'command', commandId: '__palette.panelHome' },
  })
  items.push({
    id: 'panel:search',
    group: 'panels',
    title: t('palette.searchPanel'),
    keywords: ['search', 'sousuo'],
    action: { kind: 'command', commandId: '__palette.panelSearch' },
  })
  items.push({
    id: 'panel:sessions',
    group: 'panels',
    title: t('palette.sessionsPanel'),
    keywords: ['sessions', 'huihua', 'terminal', 'zhongduan', 'mianban'],
    action: { kind: 'command', commandId: '__palette.panelSessions' },
  })
  for (const cmd of commandItems(listCommands(), props.shortcutFor)) {
    const group =
      cmd.action.kind === 'command' && cmd.action.commandId.startsWith('view.')
        ? 'view'
        : 'commands'
    items.push({ ...cmd, group })
  }
  return items
}

export function Palette(props: PaletteProps) {
  const allItems = useMemo(() => buildItems(props), [props])
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const items = useMemo(() => filterPaletteItems(query, allItems), [query, allItems])
  const effectiveSelected = items.length ? Math.min(selected, items.length - 1) : -1

  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  useEffect(() => {
    listRef.current?.querySelector('.wb-palitem.selected')?.scrollIntoView({ block: 'nearest' })
  }, [effectiveSelected])

  const runItem = (item: PaletteItem, replace: boolean): void => {
    props.onClose()
    const a: PaletteAction = item.action
    if (a.kind === 'openFile') {
      void props.manager.open(a.path, { mode: replace ? 'replace' : a.mode })
    } else if (a.kind === 'swapIn') {
      void props.manager.swapIn(a.cardId)
    } else if (a.commandId === '__palette.newDocument') {
      props.actions.newDocument()
    } else if (a.commandId === '__palette.newTerminal') {
      props.actions.newTerminal({ mode: replace ? 'replace' : 'split' })
    } else if (a.commandId === '__palette.panelHome') {
      props.actions.openPanel('home')
    } else if (a.commandId === '__palette.panelSearch') {
      props.actions.openPanel('search')
    } else if (a.commandId === '__palette.panelSessions') {
      props.actions.openPanel('sessions')
    } else {
      props.runCommand(a.commandId)
    }
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (items.length) setSelected((effectiveSelected + 1) % items.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (items.length) setSelected((effectiveSelected - 1 + items.length) % items.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = items[effectiveSelected]
      if (item) runItem(item, e.metaKey || e.ctrlKey)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      props.onClose()
    }
  }

  const groupOfIndex = items.map((item, i) =>
    i === 0 || items[i - 1].group !== item.group ? item.group : null,
  )
  return (
    <div
      className="wb-palbackdrop"
      onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div className="wb-palette" role="dialog" aria-label={t('palette.ariaLabel')}>
        <input
          ref={inputRef}
          className="wb-palinput"
          placeholder={t('palette.placeholder')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setSelected(0)
          }}
          onKeyDown={onKeyDown}
        />
        <div className="wb-pallist" ref={listRef}>
          {items.length === 0 && <div className="wb-palempty">{t('palette.empty')}</div>}
          {items.map((item, i) => {
            const header = groupOfIndex[i] ? t(`palette.group.${item.group}` as Key) : null
            return (
              <div key={item.id}>
                {header && <div className="wb-palgroup">{header}</div>}
                <div
                  className={`wb-palitem ${i === effectiveSelected ? 'selected' : ''}`}
                  onMouseEnter={() => setSelected(i)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    runItem(item, e.metaKey || e.ctrlKey)
                  }}
                >
                  <span className="wb-paltitle">
                    {item.group === 'files' && /\.pdf$/i.test(item.title) && (
                      <span className="wb-palbadge">PDF</span>
                    )}
                    {item.group === 'files' && /\.epub$/i.test(item.title) && (
                      <span className="wb-palbadge">EPUB</span>
                    )}
                    {item.title}
                  </span>
                  {item.detail && <span className="wb-paldetail">{item.detail}</span>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
