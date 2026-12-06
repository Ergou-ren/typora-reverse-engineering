// Stage (§4.3/§4.4): renders the split tree with draggable 8px gutters,
// card chrome (34px title bar, 28px document bottom bar), the empty state,
// card open/close/FLIP motion (§9.2: transform/opacity only, interruptible,
// reduced-motion aware), and the toast overlay.
import { t, tn } from '../../i18n'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CardManager } from '../cardManager'
import type { MarkdownCard } from '../../modules/markdown/card'
import type { StageNode, SplitNode } from './splitTree'
import { subscribeUi, getUi } from '../uiStore'
import { stats } from '../../perf/stats'
import { Shelf } from '../shelf/Shelf'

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
function CardFrameInner(props: { manager: CardManager; card: MarkdownCard; focused: boolean }) {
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
  card: MarkdownCard
  focused: boolean
  noticeKind: 'changed' | 'deleted' | null
  noticeText: string
  controller: { reload: () => void; keep: () => void } | null
}) {
  // oxlint-disable-next-line -- bench-only counter, not reactive state
  stats.frameRenders++
  const { card, focused, manager } = props
  const contentRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState(false)
  const [, force] = useState(0)

  // Mount the card exactly once per frame instance; unmount on removal.
  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    // Adopt the card's persistent host (the manager owns it; it survives
    // stage<->shelf moves). appendChild moves it atomically.
    const host = manager.hostFor(card)
    if (host && host.parentElement !== el) el.appendChild(host)
    const unsub = card.onChange(() => force((n) => n + 1))
    // open animation: scale 0.94 + fade in, 300ms
    const frame = frameRef.current
    if (frame && !reducedMotion()) {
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

  const dirty = card.dirtyCached
  return (
    <div
      ref={frameRef}
      className={`wb-card ${focused ? 'focused' : ''}`}
      data-card-id={manager.cardId(card)}
      onMouseDownCapture={() => manager.focusCard(card)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div className="wb-card-titlebar">
        <span className="wb-card-icon">▤</span>
        <span className="wb-card-title">{card.title()}</span>
        {dirty && <span className="wb-card-dirtydot" />}
        <span className="wb-card-titlespace" />
        {(hover || focused) && (
          <button
            className="wb-card-collapse"
            title={t('card.collapseTip')}
            onClick={(e) => {
              e.stopPropagation()
              void manager.collapse(card)
            }}
          >
            ⇥
          </button>
        )}
        {(hover || focused) && (
          <button
            className="wb-card-close"
            title={t('card.closeTip')}
            onClick={(e) => {
              e.stopPropagation()
              void manager.close(card)
            }}
          >
            ×
          </button>
        )}
      </div>
      {props.noticeKind && (
        <div className="wb-noticebar">
          <span className="wb-notice-text">{props.noticeText}</span>
          {props.noticeKind === 'changed' && (
            <button className="wb-notice-btn" onClick={props.controller!.reload}>
              {t('notice.reload')}
            </button>
          )}
          <button className="wb-notice-btn" onClick={props.controller!.keep}>
            {props.noticeKind === 'changed' ? t('notice.keepMine') : t('notice.dismiss')}
          </button>
        </div>
      )}
      <div className="wb-card-content" ref={contentRef} />
      <div className="wb-card-bottombar">
        <button
          className={`wb-modebtn ${card.mode === 'hybrid' ? 'active' : ''}`}
          onClick={() => card.mode !== 'hybrid' && card.toggleMode()}
        >
          {t('card.modeHybrid')}
        </button>
        <button
          className={`wb-modebtn ${card.mode === 'source' ? 'active' : ''}`}
          onClick={() => card.mode !== 'source' && card.toggleMode()}
        >
          {t('card.modeSource')}
        </button>
        <span className="wb-card-words">{tn('unit.words', card.wordCount)}</span>
        <span className="wb-card-titlespace" />
        <span className="wb-card-savestate">{dirty ? t('card.unsaved') : t('card.saved')}</span>
      </div>
    </div>
  )
}

function SplitView(props: {
  manager: CardManager
  node: StageNode
  onRatio: (splitId: string, ratio: number) => void
}) {
  const { node, manager } = props
  if (node.type === 'leaf') {
    const card = manager.byId(node.cardId)
    if (!card) return null
    return (
      <div className="wb-leaf" data-leaf-id={node.cardId}>
        <CardFrameInner manager={manager} card={card} focused={manager.focused === card} />
      </div>
    )
  }
  return <SplitContainer manager={manager} node={node} onRatio={props.onRatio} />
}

function SplitContainer(props: {
  manager: CardManager
  node: SplitNode
  onRatio: (splitId: string, ratio: number) => void
}) {
  const { node, manager, onRatio } = props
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
  return (
    <div ref={ref} className={`wb-split ${node.dir}`} data-split-id={node.id}>
      <div className="wb-split-a" style={{ flexBasis: aPct }}>
        <SplitView manager={manager} node={node.a} onRatio={onRatio} />
      </div>
      <div
        className={`wb-gutter ${node.dir}`}
        onMouseDown={startDrag}
        role="separator"
        aria-orientation={node.dir === 'row' ? 'vertical' : 'horizontal'}
      />
      <div className="wb-split-b" style={{ flexBasis: bPct }}>
        <SplitView manager={manager} node={node.b} onRatio={onRatio} />
      </div>
    </div>
  )
}

export function Stage(props: { manager: CardManager }) {
  // oxlint-disable-next-line -- bench-only counter, not reactive state
  stats.stageRenders++
  useSyncExternalStore(subscribeUi, getUi)
  const { manager } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const prevRects = useRef<Map<string, DOMRect>>(new Map())
  // Re-render on manager structural/focus changes. The listener count is
  // cheap; card internals never depend on this.
  const [, force] = useState(0)
  useEffect(() => manager.onChange(() => force((n) => n + 1)), [manager])

  const tree = manager.stageTree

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
          <div className="wb-empty-box">
            <p className="wb-empty-hint">{t('stage.emptyHint')}</p>
            <div className="wb-empty-actions">
              <button onClick={() => void manager.openUntitled()}>{t('stage.newDocument')}</button>
            </div>
          </div>
        </div>
      ) : (
        <SplitView manager={manager} node={tree} onRatio={onRatio} />
      )}
      <Shelf manager={manager} stageRef={rootRef} />
      {getUi().toast && <div className="wb-toast">{getUi().toast}</div>}
    </div>
  )
}
