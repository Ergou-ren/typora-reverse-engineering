// Stage (§4.3/§4.4): renders the split tree with draggable 8px gutters,
// card chrome (34px title bar, 28px document bottom bar), the empty state,
// card open/close/FLIP motion (§9.2: transform/opacity only, interruptible,
// reduced-motion aware), and the toast overlay.
import { t } from '../../i18n'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CardManager } from '../cardManager'
import type { CardInstance } from '../types'
import type { StageNode, SplitNode } from './splitTree'
import { leaves } from './splitTree'
import { createStageCardDragController, type StageCardDragController } from './cardDrag'
import { getCardNotice, subscribeUi, getUi } from '../uiStore'
import { containsCard } from '../focusMode'
import { stats } from '../../perf/stats'
import { Shelf } from '../shelf/Shelf'
import {
  ArrowRightToLine,
  Calendar,
  CardKindIcon,
  Command,
  Folder,
  FolderOpen,
  GripVertical,
  Icon,
  Plus,
  Sparkles,
  Terminal,
  TriangleAlert,
  X,
} from '../../ui/Icon'
import { dispatchCardFileToAgent, isCardAgentHandoffEligible } from '../agentHandoffCommands'
import { CardTitlebarMenu, type CardTitlebarMenuAction } from './CardTitlebarMenu'
import { isSshTerminalCard } from '../sessionsModel'
import { ToastStack } from '../../ui/ToastStack'
import { activeScopes, currentTable, runCommand, subscribeTable } from '../../commands'
import { resolveTopbarShortcut } from '../topBar'

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

let activeDrags = 0

/** Cards that have already played their initial stage-open entrance animation.
 * WeakSet ensures swapped cards never replay `scale(0.94)` over FLIP motion
 * while GC cleans up closed cards automatically (Issue #198). */
const enteredCards = new WeakSet<CardInstance>()

/** Moves `host` into `target` while saving and restoring every non-zero
 * scroll offset inside `host` (sync + next rAF) so both focused and non-focused
 * cards keep exact scroll positions across stage slot swaps (Issue #198). */
function adoptHostPreservingScroll(target: HTMLElement, host: HTMLElement): void {
  const saved: { el: HTMLElement; top: number; left: number }[] = []
  if (host.scrollTop !== 0 || host.scrollLeft !== 0) {
    saved.push({ el: host, top: host.scrollTop, left: host.scrollLeft })
  }
  const descendants = host.querySelectorAll<HTMLElement>('*')
  for (let i = 0; i < descendants.length; i++) {
    const child = descendants[i]
    if (child.scrollTop !== 0 || child.scrollLeft !== 0) {
      saved.push({ el: child, top: child.scrollTop, left: child.scrollLeft })
    }
  }
  target.appendChild(host)
  if (saved.length === 0) return
  const restore = () => {
    for (const s of saved) {
      s.el.scrollTop = s.top
      s.el.scrollLeft = s.left
    }
  }
  restore()
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(restore)
  }
}

function snapshotRects(root: HTMLElement, out: Map<string, DOMRect>): void {
  out.clear()
  for (const frame of Array.from(root.querySelectorAll<HTMLElement>('[data-card-id]'))) {
    out.set(frame.dataset.cardId!, frame.getBoundingClientRect())
  }
}

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

type TitlebarPointerDownHandler = StageCardDragController['handleTitlebarPointerDown']

/** One leaf: chrome + the card's own content host. React never re-renders
 * the content host's internals — the card owns everything inside it. */
function CardFrameInner(props: {
  manager: CardManager
  card: CardInstance
  focused: boolean
  canDrag: boolean
  onTitlebarPointerDown: TitlebarPointerDownHandler
}) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const { manager, card, focused, canDrag, onTitlebarPointerDown } = props
  const id = manager.cardId(card)
  const kind = getCardNotice(id, ui)
  const text = kind === 'changed' ? t('notice.changed') : t('notice.deleted')
  const ctrl = kind
    ? {
        reload: () => void manager.controller?.noticeReload(id),
        keep: () => manager.controller?.noticeKeepMine(id),
      }
    : null
  return (
    <CardFrame
      manager={manager}
      card={card}
      focused={focused}
      canDrag={canDrag}
      onTitlebarPointerDown={onTitlebarPointerDown}
      noticeKind={kind}
      noticeText={text}
      controller={ctrl}
    />
  )
}

function CardFrame(props: {
  manager: CardManager
  card: CardInstance
  focused: boolean
  canDrag: boolean
  onTitlebarPointerDown: TitlebarPointerDownHandler
  noticeKind: 'changed' | 'deleted' | null
  noticeText: string
  controller: { reload: () => void; keep: () => void } | null
}) {
  // oxlint-disable-next-line -- bench-only counter, not reactive state
  stats.frameRenders++
  const { card, focused, manager, canDrag, onTitlebarPointerDown } = props
  const contentRef = useRef<HTMLDivElement>(null)
  const titleActionsRef = useRef<HTMLDivElement>(null)
  const bottomBarRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState(false)
  const [titlebarMenu, setTitlebarMenu] = useState<{
    mode: 'contextmenu' | 'agent-dropdown'
    x: number
    y: number
  } | null>(null)
  const [, force] = useState(0)
  const hasTitleBarActions = typeof card.mountTitleBarActions === 'function'
  const hasBottomBar = typeof card.mountBottomBar === 'function'
  const agentEligible = isCardAgentHandoffEligible(card)

  // Adopt the card's persistent host before paint while preserving scroll
  // positions on both focused and non-focused cards across slot swaps.
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const host = manager.hostFor(card)
    if (host && host.parentElement !== el) {
      adoptHostPreservingScroll(el, host)
      if (manager.focused === card) card.focus()
    }
  }, [card, manager])

  // Subscribe to title/dirty updates and play the open entrance animation once
  // per newly opened card (never replayed on stage slot swaps so FLIP stays smooth).
  useEffect(() => {
    const unsub = card.onChange((e) => {
      if (e.type === 'title' || e.type === 'dirty') force((n) => n + 1)
    })
    const frame = frameRef.current
    if (!enteredCards.has(card)) {
      enteredCards.add(card)
      if (frame && typeof frame.animate === 'function' && !reducedMotion()) {
        frame.animate(
          [
            { opacity: 0, transform: 'scale(0.94)' },
            { opacity: 1, transform: 'scale(1)' },
          ],
          { duration: 300, easing: EASE },
        )
      }
    }
    return () => {
      unsub()
      // Do NOT unmount the card or detach the host: the manager moves the
      // host wholesale (stash, swap, or dispose). Detaching it here would
      // race with the shelf parking.
    }
  }, [card, manager])

  useEffect(() => {
    const el = titleActionsRef.current
    if (!el || !card.mountTitleBarActions) return
    return card.mountTitleBarActions(el)
  }, [card])

  useEffect(() => {
    const el = bottomBarRef.current
    if (!el || !card.mountBottomBar) return
    return card.mountBottomBar(el)
  }, [card])

  const cardId = manager.cardId(card)
  const dirty = card.dirty()
  const isSsh = isSshTerminalCard(card)
  const handleTitlebarMenuAction = (action: CardTitlebarMenuAction) => {
    setTitlebarMenu(null)
    if (action.type === 'collapse') {
      void manager.collapse(card)
      return
    }
    if (action.type === 'close') {
      void manager.close(card)
      return
    }
    const kind =
      action.type === 'agent-attach'
        ? 'attach'
        : action.type === 'agent-summarize'
          ? 'summarize'
          : 'proofread'
    void dispatchCardFileToAgent({
      card,
      action: kind,
      target: action.type === 'agent-attach' ? action.target : undefined,
      source: `card-titlebar:${kind}`,
      platform: manager.platform,
    })
  }

  return (
    <div
      ref={frameRef}
      className={`wb-card ${focused ? 'focused' : ''}`}
      data-card-id={cardId}
      data-card-kind={card.kind}
      data-session-kind={card.kind === 'terminal' ? (isSsh ? 'ssh' : 'local') : undefined}
      onMouseDownCapture={() => manager.focusCard(card)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div
        className={`wb-card-titlebar${canDrag ? ' wb-draggable' : ''}`}
        onPointerDown={(e) => onTitlebarPointerDown(e, cardId)}
        onContextMenu={(e) => {
          if (!agentEligible) return
          e.preventDefault()
          manager.focusCard(card)
          setTitlebarMenu({ mode: 'contextmenu', x: e.clientX, y: e.clientY })
        }}
      >
        <span className="wb-card-icon" data-card-icon-kind={isSsh ? 'ssh' : card.kind}>
          <CardKindIcon kind={card.kind} isSsh={isSsh} size={14} />
        </span>
        {isSsh && <span className="wb-ssh-badge">SSH</span>}
        <span className="wb-card-title">{card.title()}</span>
        {dirty && <span className="wb-card-dirtydot" />}
        <span className="wb-card-titlespace" />
        {hasTitleBarActions && <div className="wb-card-title-actions" ref={titleActionsRef} />}
        {canDrag && (
          <span className="wb-card-drag-grip" aria-hidden="true" title={t('card.dragHandleTip')}>
            <Icon icon={GripVertical} size={12} />
          </span>
        )}
        {agentEligible && (hover || focused || titlebarMenu !== null) && (
          <button
            type="button"
            className={`wb-card-agent-btn${titlebarMenu?.mode === 'agent-dropdown' ? ' is-open' : ''}`}
            data-card-action="send-agent"
            aria-haspopup="menu"
            aria-expanded={titlebarMenu?.mode === 'agent-dropdown'}
            title={t('card.menu.sendToAgent')}
            aria-label={t('card.menu.sendToAgent')}
            onClick={(e) => {
              e.stopPropagation()
              if (titlebarMenu?.mode === 'agent-dropdown') {
                setTitlebarMenu(null)
                return
              }
              const rect = e.currentTarget.getBoundingClientRect()
              setTitlebarMenu({
                mode: 'agent-dropdown',
                x: rect.left,
                y: rect.bottom + 4,
              })
            }}
          >
            <Icon icon={Sparkles} size={13} />
          </button>
        )}
        {(hover || focused) && (
          <button
            className="wb-card-collapse"
            title={t('card.collapseTip')}
            aria-label={t('card.collapseTip')}
            onClick={(e) => {
              e.stopPropagation()
              void manager.collapse(card)
            }}
          >
            <Icon icon={ArrowRightToLine} size={14} />
          </button>
        )}
        {(hover || focused) && (
          <button
            className="wb-card-close"
            title={t('card.closeTip')}
            aria-label={t('card.closeTip')}
            onClick={(e) => {
              e.stopPropagation()
              void manager.close(card)
            }}
          >
            <Icon icon={X} size={14} />
          </button>
        )}
      </div>
      {titlebarMenu && (
        <CardTitlebarMenu
          key={`${titlebarMenu.mode}:${titlebarMenu.x}:${titlebarMenu.y}`}
          mode={titlebarMenu.mode}
          x={titlebarMenu.x}
          y={titlebarMenu.y}
          onAction={handleTitlebarMenuAction}
          onClose={() => setTitlebarMenu(null)}
        />
      )}
      {props.noticeKind && (
        <div
          className="wb-noticebar"
          role={props.noticeKind === 'deleted' ? 'alert' : 'status'}
          aria-live={props.noticeKind === 'deleted' ? 'assertive' : 'polite'}
        >
          <span className="wb-notice-icon" aria-hidden="true">
            <Icon icon={TriangleAlert} size={14} />
          </span>
          <span className="wb-notice-text">{props.noticeText}</span>
          <div className="wb-notice-actions">
            <button type="button" className="wb-btn wb-notice-btn" onClick={props.controller!.keep}>
              {props.noticeKind === 'changed' ? t('notice.keepMine') : t('notice.dismiss')}
            </button>
            {props.noticeKind === 'changed' && (
              <button
                type="button"
                className="wb-btn wb-btn-primary wb-notice-btn"
                onClick={props.controller!.reload}
              >
                {t('notice.reload')}
              </button>
            )}
          </div>
        </div>
      )}
      <div className="wb-card-content" ref={contentRef} />
      {hasBottomBar && <div className="wb-card-bottombar" ref={bottomBarRef} />}
    </div>
  )
}

function SplitView(props: {
  manager: CardManager
  node: StageNode
  onRatio: (splitId: string, ratio: number) => void
  focusMode: boolean
  focusedId: string | null
  canDrag: boolean
  onTitlebarPointerDown: TitlebarPointerDownHandler
}) {
  const { node, manager, focusMode, focusedId, canDrag, onTitlebarPointerDown } = props
  if (node.type === 'leaf') {
    const card = manager.byId(node.cardId)
    if (!card) return null
    return (
      <div className="wb-leaf" data-leaf-id={node.cardId}>
        <CardFrameInner
          manager={manager}
          card={card}
          focused={manager.focused === card}
          canDrag={canDrag}
          onTitlebarPointerDown={onTitlebarPointerDown}
        />
      </div>
    )
  }
  return (
    <SplitContainer
      manager={manager}
      node={node}
      onRatio={props.onRatio}
      focusMode={focusMode}
      focusedId={focusedId}
      canDrag={canDrag}
      onTitlebarPointerDown={onTitlebarPointerDown}
    />
  )
}

function SplitContainer(props: {
  manager: CardManager
  node: SplitNode
  onRatio: (splitId: string, ratio: number) => void
  focusMode: boolean
  focusedId: string | null
  canDrag: boolean
  onTitlebarPointerDown: TitlebarPointerDownHandler
}) {
  const { node, manager, onRatio, focusMode, focusedId, canDrag, onTitlebarPointerDown } = props
  const ref = useRef<HTMLDivElement>(null)

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    const container = ref.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    const move = (ev: MouseEvent) => {
      const frac =
        node.dir === 'row'
          ? (ev.clientX - rect.left) / rect.width
          : (ev.clientY - rect.top) / rect.height
      onRatio(node.id, frac)
    }
    const up = () => {
      activeDrags--
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    activeDrags++
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const aPct = `${node.ratio * 100}%`
  const bPct = `${(1 - node.ratio) * 100}%`
  // In focus mode, hide non-focused branches via CSS without unmounting them
  // so sibling cards preserve their DOM hosts, scroll positions, and split tree.
  const hideB = focusMode && focusedId !== null && containsCard(node.a, focusedId)
  const hideA = focusMode && focusedId !== null && !hideB && containsCard(node.b, focusedId)
  const hideGutter = hideA || hideB
  return (
    <div ref={ref} className={`wb-split ${node.dir}`} data-split-id={node.id}>
      <div
        className={`wb-split-a${hideA ? ' wb-focus-hidden' : ''}${hideB ? ' wb-focus-keep' : ''}`}
        style={{ flexBasis: aPct }}
        aria-hidden={hideA || undefined}
      >
        <SplitView
          manager={manager}
          node={node.a}
          onRatio={onRatio}
          focusMode={focusMode}
          focusedId={focusedId}
          canDrag={canDrag}
          onTitlebarPointerDown={onTitlebarPointerDown}
        />
      </div>
      <div
        className={`wb-gutter ${node.dir}${hideGutter ? ' wb-focus-hidden' : ''}`}
        onMouseDown={startDrag}
        role="separator"
        aria-orientation={node.dir === 'row' ? 'vertical' : 'horizontal'}
      />
      <div
        className={`wb-split-b${hideB ? ' wb-focus-hidden' : ''}${hideA ? ' wb-focus-keep' : ''}`}
        style={{ flexBasis: bPct }}
        aria-hidden={hideB || undefined}
      >
        <SplitView
          manager={manager}
          node={node.b}
          onRatio={onRatio}
          focusMode={focusMode}
          focusedId={focusedId}
          canDrag={canDrag}
          onTitlebarPointerDown={onTitlebarPointerDown}
        />
      </div>
    </div>
  )
}

function StageWelcome(props: { manager: CardManager; workspaceRoot: string | null }) {
  const { manager, workspaceRoot } = props
  const table = useSyncExternalStore(subscribeTable, currentTable)
  const os = manager.platform?.os ?? 'mac'
  const shelfCount = manager.shelf.length
  const topShelfId = shelfCount > 0 ? manager.shelf[0] : null
  const topShelfCard = topShelfId ? manager.byId(topShelfId) : null

  const keyFor = (commandId: string) => resolveTopbarShortcut(table, commandId, os)
  const exec = (commandId: string) =>
    runCommand(commandId, { editor: null, card: null }, activeScopes())

  const stateKind = shelfCount > 0 ? 'shelf' : workspaceRoot ? 'workspace' : 'no-workspace'
  const title =
    stateKind === 'shelf'
      ? t('stage.welcome.shelfTitle', { count: shelfCount })
      : stateKind === 'no-workspace'
        ? t('stage.welcome.firstRunTitle')
        : t('stage.welcome.brandTitle')
  const desc =
    stateKind === 'shelf'
      ? t('stage.welcome.shelfDesc')
      : stateKind === 'no-workspace'
        ? t('stage.welcome.firstRunDesc')
        : t('stage.welcome.emptyStageDesc')

  interface WelcomeAction {
    id: string
    label: string
    icon: typeof Plus
    shortcut: string | null
    primary?: boolean
    onClick: () => void
  }

  const actions: WelcomeAction[] = []
  if (stateKind === 'shelf' && topShelfId && topShelfCard) {
    actions.push({
      id: 'recall-shelf',
      label: t('stage.welcome.recallCard', { title: topShelfCard.title() }),
      icon: ArrowRightToLine,
      shortcut: keyFor('shelf.next'),
      primary: true,
      onClick: () => void manager.swapIn(topShelfId),
    })
  } else if (stateKind === 'no-workspace') {
    actions.push({
      id: 'open-workspace',
      label: t('stage.welcome.openWorkspace'),
      icon: Folder,
      shortcut: keyFor('workspace.openFolder'),
      primary: true,
      onClick: () => exec('workspace.openFolder'),
    })
  }

  actions.push(
    {
      id: 'new-markdown',
      label: t('stage.welcome.newMarkdown'),
      icon: Plus,
      shortcut: keyFor('file.new'),
      primary: stateKind === 'workspace',
      onClick: () => exec('file.new'),
    },
    {
      id: 'open-file',
      label: t('stage.welcome.openLocalFile'),
      icon: FolderOpen,
      shortcut: keyFor('file.open'),
      onClick: () => exec('file.open'),
    },
    {
      id: 'open-palette',
      label: t('stage.welcome.openPalette'),
      icon: Command,
      shortcut: keyFor('palette.toggle'),
      onClick: () => exec('palette.toggle'),
    },
  )

  if (stateKind === 'workspace') {
    actions.push(
      {
        id: 'daily-note',
        label: t('stage.welcome.openDailyNote'),
        icon: Calendar,
        shortcut: keyFor('dailyNotes.openToday'),
        onClick: () => exec('dailyNotes.openToday'),
      },
      {
        id: 'new-terminal',
        label: t('stage.welcome.newTerminal'),
        icon: Terminal,
        shortcut: keyFor('terminal.new'),
        onClick: () => exec('terminal.new'),
      },
    )
  }

  return (
    <div className="wb-empty">
      <div className="wb-stage-welcome" data-welcome-state={stateKind}>
        <div className="wb-stage-welcome-badge" aria-hidden="true">
          <CardKindIcon kind="markdown" size={18} />
        </div>
        <h2 className="wb-stage-welcome-title">{title}</h2>
        <p className="wb-stage-welcome-desc">{desc}</p>
        <div className="wb-stage-welcome-list">
          {actions.map((act) => (
            <button
              key={act.id}
              type="button"
              data-welcome-action={act.id}
              className={`wb-stage-welcome-item${act.primary ? ' is-primary' : ''}`}
              onClick={act.onClick}
            >
              <span className="wb-stage-welcome-item-icon" aria-hidden="true">
                <Icon icon={act.icon} size={14} />
              </span>
              <span className="wb-stage-welcome-item-label">{act.label}</span>
              {act.shortcut && <kbd className="wb-stage-welcome-kbd">{act.shortcut}</kbd>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export function Stage(props: { manager: CardManager }) {
  // oxlint-disable-next-line -- bench-only counter, not reactive state
  stats.stageRenders++
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const { manager } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const prevRects = useRef<Map<string, DOMRect>>(new Map())
  // Re-render on manager structural/focus changes. The listener count is
  // cheap; card internals never depend on this.
  const [, force] = useState(0)
  useEffect(() => manager.onChange(() => force((n) => n + 1)), [manager])

  const tree = manager.stageTree
  const focusedId = manager.focused ? manager.cardId(manager.focused) : null
  const canDrag = !ui.focusMode && leaves(tree).length >= 2

  const canDragRef = useRef(canDrag)
  const managerRef = useRef(manager)
  const dragControllerRef = useRef<StageCardDragController | null>(null)

  useLayoutEffect(() => {
    canDragRef.current = canDrag
    managerRef.current = manager
    if (!canDrag) dragControllerRef.current?.cancel()
  }, [canDrag, manager])

  useEffect(() => {
    const controller = createStageCardDragController({
      getStageRoot: () => rootRef.current,
      canDrag: () => canDragRef.current,
      onDock: (sourceId, target) => {
        if (rootRef.current) snapshotRects(rootRef.current, prevRects.current)
        managerRef.current.dockStageCard(sourceId, target)
      },
    })
    dragControllerRef.current = controller
    return () => {
      controller.dispose()
      if (dragControllerRef.current === controller) {
        dragControllerRef.current = null
      }
    }
  }, [])

  const onTitlebarPointerDown: TitlebarPointerDownHandler = (event, cardId) => {
    dragControllerRef.current?.handleTitlebarPointerDown(event, cardId)
  }

  const onRatio = (splitId: string, ratio: number) => {
    manager.setSplitRatio(splitId, ratio)
  }

  // FLIP (§9.2): cards whose position changed after a structural tree update
  // animate from their old spot with transforms, 340ms. Gutter drags are
  // continuous user input — no FLIP while dragging.
  useLayoutEffect(() => {
    const __t0 = performance.now()
    stats.flipCount++
    const root = rootRef.current
    if (!root || activeDrags > 0) return
    if (reducedMotion()) {
      snapshotRects(root, prevRects.current)
      return
    }
    const prev = prevRects.current
    const frames = root.querySelectorAll<HTMLElement>('[data-card-id]')
    const next = new Map<string, DOMRect>()
    for (const frame of Array.from(frames)) {
      const id = frame.dataset.cardId!
      const rect = frame.getBoundingClientRect()
      next.set(id, rect)
      const old = prev.get(id)
      if (!old) continue
      const dx = old.left - rect.left
      const dy = old.top - rect.top
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue
      if (typeof frame.animate !== 'function') continue
      const anim = frame.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0px, 0px)' }],
        { duration: 340, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      )
      // interruptible: a newer layout pass cancels the previous one because
      // getAnimations + a fresh animate() both target transform; explicitly
      // cancel other transform animations on this element.
      for (const a of frame.getAnimations()) {
        if (a !== anim && a.playState !== 'finished') a.cancel()
      }
    }
    prevRects.current = next
    stats.flipMs += performance.now() - __t0
    // Structural-only: the split-tree object identity changes exactly when
    // cards open/close/swap or ratios move — never per keystroke.
  }, [tree])

  return (
    <div className="wb-stage-inner" ref={rootRef}>
      {!tree ? (
        <StageWelcome manager={manager} workspaceRoot={ui.workspaceRoot} />
      ) : (
        <SplitView
          manager={manager}
          node={tree}
          onRatio={onRatio}
          focusMode={ui.focusMode}
          focusedId={focusedId}
          canDrag={canDrag}
          onTitlebarPointerDown={onTitlebarPointerDown}
        />
      )}
      <Shelf manager={manager} stageRef={rootRef} />
      <ToastStack />
    </div>
  )
}
