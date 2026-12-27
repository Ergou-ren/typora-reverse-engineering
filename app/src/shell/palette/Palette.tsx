// Command palette overlay (§7.1 + Issue #286 Scheme 4v2):
// Translucent frosted floating island with top search + count, color-coded
// 7-group icons & status dots, pure-React C1 fuzzy match highlights, light-gray
// + 2.2px C1 left-bar active row, and compact 31px keyboard hint footer bar.
import { t, type Key } from '../../i18n'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { SshTargetInput } from '../../platform/types'
import { formatSshSessionTarget, formatSshTargetSubtitle } from '../../modules/terminal/sshTarget'
import type { CardManager } from '../cardManager'
import { hasRunningSshTarget, isSshTerminalCard, isTerminalSessionExited } from '../sessionsModel'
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
  highlightPaletteTitle,
  type PaletteItem,
  type PaletteAction,
} from './paletteModel'
import { listCommands } from '../../commands/registry'
import { CardKindIcon, Command, Icon, Plus, Search } from '../../ui/Icon'

export interface PaletteProps {
  manager: CardManager
  onClose: () => void
  runCommand: (id: string) => void
  shortcutFor: (commandId: string) => string | null
  actions: {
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
    const isSsh = isSshTerminalCard(card)
    const dirty = typeof card.dirty === 'function' ? Boolean(card.dirty()) : false
    const statusDot: PaletteItem['statusDot'] = dirty
      ? 'dirty'
      : card.kind === 'terminal' && !isTerminalSessionExited(card)
        ? 'running'
        : null
    items.push({
      id: `shelf:${cardId}`,
      group: 'shelf',
      title: card.title(),
      detail: card.path() ?? undefined,
      iconKind: isSsh ? 'ssh' : card.kind,
      statusDot,
      keywords: [],
      action: { kind: 'swapIn', cardId },
    })
  }
  items.push(...fileItems(getWorkspaceFiles()))
  const commands = commandItems(listCommands(), props.shortcutFor)
  const newDocument = commands.find((c) => c.id === 'cmd:file.new')
  if (newDocument) items.push({ ...newDocument, group: 'create', iconKind: 'create' })
  items.push({
    id: 'create:table',
    group: 'create',
    title: t('palette.newCsv'),
    detail: props.shortcutFor('table.newCsv') ?? undefined,
    iconKind: 'table',
    isShortcut: true,
    keywords: ['csv', 'table', 'excel', 'xlsx', 'biaoge', 'shuju', 'xinjian', 'new'],
    action: { kind: 'command', commandId: '__palette.newCsv' },
  })
  items.push({
    id: 'create:drawing',
    group: 'create',
    title: t('palette.newDrawing'),
    detail: props.shortcutFor('drawing.new') ?? undefined,
    iconKind: 'drawing',
    isShortcut: true,
    keywords: ['drawing', 'excalidraw', 'huatu', 'baiban', 'canvas', 'xinjian', 'new'],
    action: { kind: 'command', commandId: '__palette.newDrawing' },
  })
  items.push({
    id: 'create:terminal',
    group: 'create',
    title: t('palette.newTerminal'),
    iconKind: 'terminal',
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
      iconKind: 'ssh',
      statusDot: running ? 'running' : null,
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
      iconKind: 'ssh',
      statusDot: running ? 'running' : null,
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
    iconKind: 'ssh',
    isShortcut: true,
    keywords: ['ssh', 'remote', 'yuancheng', 'connect', 'lianjie', 'xinjian', 'new', 'server'],
    action: { kind: 'command', commandId: '__palette.newSsh' },
  })

  items.push({
    id: 'panel:home',
    group: 'panels',
    title: t('palette.homePanel'),
    iconKind: 'command',
    keywords: ['home', 'zhuye'],
    action: { kind: 'command', commandId: '__palette.panelHome' },
  })
  items.push({
    id: 'panel:search',
    group: 'panels',
    title: t('palette.searchPanel'),
    iconKind: 'command',
    keywords: ['search', 'sousuo'],
    action: { kind: 'command', commandId: '__palette.panelSearch' },
  })
  items.push({
    id: 'panel:sessions',
    group: 'panels',
    title: t('palette.sessionsPanel'),
    iconKind: 'terminal',
    keywords: ['sessions', 'huihua', 'terminal', 'zhongduan', 'ssh', 'mianban'],
    action: { kind: 'command', commandId: '__palette.panelSessions' },
  })
  for (const cmd of commands) {
    if (
      cmd.action.kind === 'command' &&
      (cmd.action.commandId === 'file.new' ||
        cmd.action.commandId === 'terminal.newSsh' ||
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

function PaletteRowIcon({ item }: { item: PaletteItem }) {
  const kind = item.iconKind ?? 'command'
  if (kind === 'create') {
    return (
      <span className="wb-palicon" data-card-icon-kind="create" aria-hidden="true">
        <Icon icon={Plus} size={14} />
      </span>
    )
  }
  if (kind === 'command') {
    return (
      <span className="wb-palicon" data-card-icon-kind="command" aria-hidden="true">
        <Icon icon={Command} size={13} />
      </span>
    )
  }
  return (
    <span className="wb-palicon" data-card-icon-kind={kind} aria-hidden="true">
      <CardKindIcon kind={kind === 'ssh' ? 'terminal' : kind} isSsh={kind === 'ssh'} size={14} />
    </span>
  )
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
    listRef.current?.querySelector('.wb-palitem.selected')?.scrollIntoView?.({ block: 'nearest' })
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
  const isMac = props.manager.platform?.os === 'mac'
  const replaceKeyLabel = isMac ? '⌘↵' : 'Ctrl+↵'
  const paletteShortcut = props.shortcutFor('palette.toggle')

  return (
    <div
      className="wb-palbackdrop"
      onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div className="wb-palette" role="dialog" aria-label={t('palette.ariaLabel')}>
        <div className="wb-palhead">
          <span className="wb-palhead-icon" aria-hidden="true">
            <Icon icon={Search} size={15} />
          </span>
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
          <span className="wb-palcount" aria-live="polite">
            {items.length}
          </span>
        </div>
        <div className="wb-pallist" ref={listRef}>
          {items.length === 0 && <div className="wb-palempty">{t('palette.emptyDetail')}</div>}
          {items.map((item, i) => {
            const header = groupOfIndex[i] ? t(`palette.group.${item.group}` as Key) : null
            const segments = highlightPaletteTitle(item.title, query)
            return (
              <div key={item.id}>
                {header && <div className="wb-palgroup">{header}</div>}
                <div
                  className={`wb-palitem ${i === effectiveSelected ? 'selected' : ''}`.trim()}
                  data-palette-group={item.group}
                  onMouseEnter={() => setSelected(i)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    runItem(item, e.metaKey || e.ctrlKey)
                  }}
                >
                  <span className="wb-paltitle">
                    <PaletteRowIcon item={item} />
                    {item.group === 'remote' && item.action.kind === 'connectSsh' && (
                      <span className="wb-ssh-badge">SSH</span>
                    )}
                    <span className="wb-paltitle-text">
                      {segments.map((seg, si) =>
                        seg.hit ? (
                          <mark key={si} className="wb-palmark">
                            {seg.text}
                          </mark>
                        ) : (
                          seg.text
                        ),
                      )}
                    </span>
                    {item.statusDot && (
                      <span className={`wb-paldot ${item.statusDot}`} aria-hidden="true" />
                    )}
                  </span>
                  {item.detail && (
                    <span
                      className={`wb-paldetail${item.isShortcut ? ' is-shortcut' : ''}`}
                      title={item.detail}
                    >
                      {item.detail}
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        <div className="wb-palfoot">
          {items.length > 0 ? (
            <div className="wb-palfoot-hints">
              <span className="wb-palfoot-item">
                <kbd className="wb-palkbd">↑↓</kbd>
                <span>{t('palette.foot.select')}</span>
              </span>
              <span className="wb-palfoot-item">
                <kbd className="wb-palkbd">↵</kbd>
                <span>{t('palette.foot.open')}</span>
              </span>
              <span className="wb-palfoot-item">
                <kbd className="wb-palkbd">{replaceKeyLabel}</kbd>
                <span>{t('palette.foot.replace')}</span>
              </span>
            </div>
          ) : (
            <div className="wb-palfoot-hints">
              <span className="wb-palfoot-item">
                <kbd className="wb-palkbd">Esc</kbd>
                <span>{t('palette.foot.close')}</span>
              </span>
            </div>
          )}
          <span className="wb-palfoot-brand">
            {paletteShortcut
              ? `${paletteShortcut} ${t('palette.ariaLabel')}`
              : t('palette.ariaLabel')}
          </span>
        </div>
      </div>
    </div>
  )
}
