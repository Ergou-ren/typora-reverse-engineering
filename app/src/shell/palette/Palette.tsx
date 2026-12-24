// Command palette overlay (§7.1): warm panel ~13% from the top, 580px wide.
// Esc / backdrop closes; focus returns to the previously focused element.
import { t, type Key } from '../../i18n'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { SshTargetInput } from '../../platform/types'
import { formatSshSessionTarget, formatSshTargetSubtitle } from '../../modules/terminal/sshTarget'
import type { CardManager } from '../cardManager'
import { hasRunningSshTarget } from '../sessionsModel'
import {
  getSshHostsState,
  refreshSshHosts,
  subscribeSshHosts,
  type SshHostsState,
} from '../sshHostsStore'
import { openSshDialog } from '../uiStore'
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
    newCsv?: (opts?: { mode?: 'split' | 'replace' }) => void
    newDrawing?: (opts?: { mode?: 'split' | 'replace' }) => void
    newTerminal: (opts?: { mode?: 'split' | 'replace' }) => void
    connectSsh?: (target: SshTargetInput, opts?: { mode?: 'split' | 'replace' }) => void
    newSsh?: () => void
    openPanel: (panel: 'home' | 'search' | 'sessions') => void
  }
}

function buildItems(props: PaletteProps, sshState: SshHostsState): PaletteItem[] {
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
    id: 'create:table',
    group: 'create',
    title: t('palette.newCsv'),
    detail: props.shortcutFor('table.newCsv') ?? undefined,
    keywords: ['csv', 'table', 'excel', 'xlsx', 'biaoge', 'shuju', 'xinjian', 'new'],
    action: { kind: 'command', commandId: '__palette.newCsv' },
  })
  items.push({
    id: 'create:drawing',
    group: 'create',
    title: t('palette.newDrawing'),
    detail: props.shortcutFor('drawing.new') ?? undefined,
    keywords: ['drawing', 'excalidraw', 'huatu', 'baiban', 'canvas', 'xinjian', 'new'],
    action: { kind: 'command', commandId: '__palette.newDrawing' },
  })
  items.push({
    id: 'create:terminal',
    group: 'create',
    title: t('palette.newTerminal'),
    keywords: ['terminal', 'zhongduan', 'shell', 'cmd', 'pty', 'xinjian', 'new'],
    action: { kind: 'command', commandId: '__palette.newTerminal' },
  })

  // 远程 — saved SSH bookmarks + read-only ~/.ssh/config hosts + New SSH Connection (ADR 0018, §7.1)
  for (const saved of sshState.savedHosts) {
    const target: SshTargetInput = {
      kind: 'direct',
      host: saved.host,
      ...(saved.user ? { user: saved.user } : {}),
      ...(saved.port !== undefined ? { port: saved.port } : {}),
      label: saved.name,
    }
    const targetLabel = formatSshSessionTarget(target)
    const sub = formatSshTargetSubtitle(saved)
    const running = hasRunningSshTarget(props.manager, targetLabel)
    const detail = running
      ? sub
        ? `${sub} · ${t('palette.sshOpenAnother')}`
        : t('palette.sshOpenAnother')
      : sub || undefined
    items.push({
      id: `remote:saved:${saved.id}`,
      group: 'remote',
      title: saved.name,
      detail,
      keywords: [
        'ssh',
        'remote',
        'yuancheng',
        saved.host,
        ...(saved.user ? [saved.user] : []),
        targetLabel,
      ],
      action: { kind: 'connectSsh', target, mode: 'split' },
    })
  }
  for (const cfg of sshState.configHosts) {
    const target: SshTargetInput = { kind: 'alias', alias: cfg.alias }
    const sub = formatSshTargetSubtitle(cfg)
    const running = hasRunningSshTarget(props.manager, cfg.alias)
    const detail = running
      ? sub
        ? `${sub} · ${t('palette.sshOpenAnother')}`
        : t('palette.sshOpenAnother')
      : sub || '~/.ssh/config'
    items.push({
      id: `remote:config:${cfg.alias}`,
      group: 'remote',
      title: cfg.alias,
      detail,
      keywords: [
        'ssh',
        'remote',
        'yuancheng',
        cfg.alias,
        ...(cfg.hostName ? [cfg.hostName] : []),
        ...(cfg.user ? [cfg.user] : []),
      ],
      action: { kind: 'connectSsh', target, mode: 'split' },
    })
  }
  items.push({
    id: 'remote:newSsh',
    group: 'remote',
    title: t('palette.newSsh'),
    detail: props.shortcutFor('terminal.newSsh') ?? undefined,
    keywords: ['ssh', 'remote', 'yuancheng', 'connect', 'lianjie', 'xinjian', 'new', 'server'],
    action: { kind: 'command', commandId: '__palette.newSsh' },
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
    keywords: ['sessions', 'huihua', 'terminal', 'zhongduan', 'ssh', 'mianban'],
    action: { kind: 'command', commandId: '__palette.panelSessions' },
  })
  for (const cmd of commandItems(listCommands(), props.shortcutFor)) {
    // `terminal.newSsh`, `drawing.new`, and `table.newCsv` are surfaced directly in dedicated groups above.
    if (
      cmd.action.kind === 'command' &&
      (cmd.action.commandId === 'terminal.newSsh' ||
        cmd.action.commandId === 'drawing.new' ||
        cmd.action.commandId === 'table.newCsv')
    ) {
      continue
    }
    const group =
      cmd.action.kind === 'command' && cmd.action.commandId.startsWith('view.')
        ? 'view'
        : 'commands'
    items.push({ ...cmd, group })
  }
  return items
}

export function Palette(props: PaletteProps) {
  const sshState = useSyncExternalStore(subscribeSshHosts, getSshHostsState)
  useEffect(() => {
    void refreshSshHosts(props.manager.platform)
  }, [props.manager])

  const allItems = useMemo(() => buildItems(props, sshState), [props, sshState])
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
    } else if (a.kind === 'connectSsh') {
      const mode = replace ? 'replace' : a.mode
      if (props.actions.connectSsh) {
        props.actions.connectSsh(a.target, { mode })
      } else {
        void props.manager.openKind('terminal', { sshTarget: a.target }, { mode })
      }
    } else if (a.commandId === '__palette.newDocument') {
      props.actions.newDocument()
    } else if (a.commandId === '__palette.newCsv') {
      const mode = replace ? 'replace' : 'split'
      if (props.actions.newCsv) props.actions.newCsv({ mode })
      else void props.manager.openKind('table', { path: null }, { mode })
    } else if (a.commandId === '__palette.newDrawing') {
      const mode = replace ? 'replace' : 'split'
      if (props.actions.newDrawing) props.actions.newDrawing({ mode })
      else void props.manager.openKind('drawing', { path: null }, { mode })
    } else if (a.commandId === '__palette.newTerminal') {
      props.actions.newTerminal({ mode: replace ? 'replace' : 'split' })
    } else if (a.commandId === '__palette.newSsh') {
      if (props.actions.newSsh) props.actions.newSsh()
      else openSshDialog({ mode: 'connect' })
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
                  data-palette-group={item.group}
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
                    {item.group === 'remote' && item.action.kind === 'connectSsh' && (
                      <span className="wb-ssh-badge">SSH</span>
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
