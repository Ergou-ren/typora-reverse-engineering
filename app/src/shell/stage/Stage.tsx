// Stage (§4.3/§4.4): renders the split tree with draggable 8px gutters,
// card chrome (34px title bar, 28px document bottom bar), the empty state,
// card open/close/FLIP motion (§9.2: transform/opacity only, interruptible,
// reduced-motion aware), and the toast overlay.
import { t } from '../../i18n'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CardManager } from '../cardManager'
import type { CardInstance } from '../types'
import type { StageNode, SplitNode } from './splitTree'
import { subscribeUi, getUi } from '../uiStore'
import { containsCard } from '../focusMode'
import { stats } from '../../perf/stats'
import { Shelf } from '../shelf/Shelf'
import { ArrowRightToLine, CardKindIcon, FileText, Icon, TriangleAlert, X } from '../../ui/Icon'
import { EmptyState } from '../../ui/EmptyState'
import { ToastStack } from '../../ui/ToastStack'
import { activeScopes, runCommand } from '../../commands'

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

let activeDrags = 0

function snapshotRects(root: HTMLElement, out: Map<string, DOMRect>): void {
  out.clear()
  for (const frame of Array.from(root.querySelectorAll<HTMLElement>('[data-card-id]'))) {
    out.set(frame.dataset.cardId!, frame.getBoundingClientRect())
  }
}

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

/** One leaf: chrome + the card's own content host. React never re-renders
 * the content host's internals — the card owns everything inside it. */
function CardFrameInner(props: { manager: CardManager; card: CardInstance; focused: boolean }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const { manager, card, focused } = props
  const id = manager.cardId(card)
  const kind = ui.notice && ui.notice.cardId === id ? ui.notice.kind : null
  const text = kind === 'changed' ? t('notice.changed') : t('notice.deleted')
  const ctrl = kind
    ? {
        reload: () => void manager.controller?.noticeReload(),
        keep: () => manager.controller?.noticeKeepMine(),
      }
    : null
  return (
    <CardFrame
      manager={manager}
      card={card}
      focused={focused}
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
  noticeKind: 'changed' | 'deleted' | null
  noticeText: string
  controller: { reload: () => void; keep: () => void } | null
}) {
  // oxlint-disable-next-line -- bench-only counter, not reactive state
  stats.frameRenders++
  const { card, focused, manager } = props
  const contentRef = useRef<HTMLDivElement>(null)
  const bottomBarRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState(false)
  const [, force] = useState(0)
  const hasBottomBar = typeof card.mountBottomBar === 'function'

  // Mount the card exactly once per frame instance; unmount on removal.
  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    // Adopt the card's persistent host (the manager owns it; it survives
    // stage<->shelf moves). appendChild moves it atomically.
    const host = manager.hostFor(card)
    if (host && host.parentElement !== el) {
      el.appendChild(host)
      if (manager.focused === card) card.focus()
    }
    const unsub = card.onChange((e) => {
      if (e.type === 'title' || e.type === 'dirty') force((n) => n + 1)
    })
    // open animation: scale 0.94 + fade in, 300ms
    const frame = frameRef.current
    if (frame && typeof frame.animate === 'function' && !reducedMotion()) {
      frame.animate(
        [
          { opacity: 0, transform: 'scale(0.94)' },
          { opacity: 1, transform: 'scale(1)' },
        ],
        { duration: 300, easing: EASE },
      )
    }
    return () => {
      unsub()
      // Do NOT unmount the card or detach the host: the manager moves the
      // host wholesale (stash, swap, or dispose). Detaching it here would
      // race with the shelf parking.
    }
  }, [card, manager])

  useEffect(() => {
    const el = bottomBarRef.current
    if (!el || !card.mountBottomBar) return
    return card.mountBottomBar(el)
  }, [card])

  const dirty = card.dirty()
  return (
    <div
      ref={frameRef}
      className={`wb-card ${focused ? 'focused' : ''}`}
      data-card-id={manager.cardId(card)}
      data-card-kind={card.kind}
      onMouseDownCapture={() => manager.focusCard(card)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div className="wb-card-titlebar">
        <span className="wb-card-icon">
          <CardKindIcon kind={card.kind} size={14} />
        </span>
        <span className="wb-card-title">{card.title()}</span>
        {dirty && <span className="wb-card-dirtydot" />}
        <span className="wb-card-titlespace" />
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
}) {
  const { node, manager, focusMode, focusedId } = props
  if (node.type === 'leaf') {
    const card = manager.byId(node.cardId)
    if (!card) return null
    return (
      <div className="wb-leaf" data-leaf-id={node.cardId}>
        <CardFrameInner manager={manager} card={card} focused={manager.focused === card} />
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
    />
  )
}

function SplitContainer(props: {
  manager: CardManager
  node: SplitNode
  onRatio: (splitId: string, ratio: number) => void
  focusMode: boolean
  focusedId: string | null
}) {
  const { node, manager, onRatio, focusMode, focusedId } = props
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
        />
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
        <div className="wb-empty">
          <EmptyState
            variant="stage"
            icon={FileText}
            title={t('empty.stage.title')}
            description={t('stage.emptyHint')}
            action={{
              label: t('stage.newDocument'),
              variant: 'primary',
              onClick: () => void manager.openUntitled(),
            }}
            secondaryAction={{
              label: t('cmd.file.open'),
              onClick: () => runCommand('file.open', { editor: null, card: null }, activeScopes()),
            }}
          />
        </div>
      ) : (
        <SplitView
          manager={manager}
          node={tree}
          onRatio={onRatio}
          focusMode={ui.focusMode}
          focusedId={focusedId}
        />
      )}
      <Shelf manager={manager} stageRef={rootRef} />
      <ToastStack />
    </div>
  )
}
