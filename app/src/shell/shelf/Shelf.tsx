// Shelf overlay (§5, Issue #278 — Scheme 7v5): right-edge compact layered
// paper-spine tabs ("bottom-over-top") with single-tab pull-out, Pure White
// preview card, click-to-swap and the ⌃Tab switcher.
import { t } from '../../i18n'
import { CardKindIcon, Icon, X } from '../../ui/Icon'
import { isSshTerminalCard } from '../sessionsModel'
import { stats } from '../../perf/stats'
import { useEffect, useMemo, useRef, useState, useCallback, useSyncExternalStore } from 'react'
import type { CardManager } from '../cardManager'
import type { CardInstance } from '../types'
import {
  computeSpineStackLayout,
  formatShelfPreviewSubtitle,
  formatShelfSpineTitle,
} from './shelfModel'
import {
  extractMarkdownPreviewBlocks,
  type PreviewBlock,
  type PreviewInlineSegment,
  type PreviewLineDoc,
} from './markdownPreview'
import { runSwapAnimation, cancelSwapAnimation } from './swapAnimation'
import { reducer, initialSwitcher, type SwitcherState } from './tabSwitcher'
import { getUi, notify, subscribeUi } from '../uiStore'
import { registerKeyInterceptor } from '../../commands/dispatcher'
import { useSettings, motionScale } from '../../settings/store'
import { platform } from '../../platform'
import { shelfSwitcherApi } from './switcherApi'

type ShelfCardStatus = 'dirty' | 'running' | null

function shelfCardStatus(card: CardInstance | null | undefined): ShelfCardStatus {
  if (!card) return null
  const dirty = typeof card.dirty === 'function' ? Boolean(card.dirty()) : false
  if (dirty) return 'dirty'
  if (card.kind === 'terminal') {
    const term = card as { isExited?: () => boolean }
    const exited = typeof term.isExited === 'function' ? Boolean(term.isExited()) : false
    return exited ? null : 'running'
  }
  return null
}

function shelfCardSshTarget(card: CardInstance | null | undefined): string | null {
  if (!card || !isSshTerminalCard(card)) return null
  const ssh = card as { sshTargetLabel?: () => string | null }
  return typeof ssh.sshTargetLabel === 'function' ? ssh.sshTargetLabel() : null
}

function shelfCardIconKind(card: CardInstance | null | undefined): string {
  if (!card) return 'markdown'
  if (card.kind === 'terminal' && isSshTerminalCard(card)) return 'ssh'
  return card.kind
}

function shelfCardFallbackLabel(card: CardInstance): string {
  if (card.kind === 'terminal') {
    return isSshTerminalCard(card) ? t('shelf.sshTerminal') : t('shelf.terminal')
  }
  if (card.kind === 'pdf' || card.kind === 'epub') return t('shelf.reader')
  return t('shelf.document')
}

function getMarkdownPreviewDoc(card: CardInstance | null | undefined): PreviewLineDoc | null {
  if (!card || card.kind !== 'markdown') return null
  const maybe = card as { view?: { state?: { doc?: unknown } } }
  const doc = maybe.view?.state?.doc
  if (
    !doc ||
    typeof doc !== 'object' ||
    typeof (doc as { lines?: unknown }).lines !== 'number' ||
    typeof (doc as { line?: unknown }).line !== 'function'
  ) {
    return null
  }
  return doc as PreviewLineDoc
}

function renderPreviewSegments(segments: PreviewInlineSegment[]) {
  return segments.map((seg, i) => {
    switch (seg.kind) {
      case 'code':
        return (
          <code key={i} className="wb-shelfpreview-md-inline-code">
            {seg.text}
          </code>
        )
      case 'strong':
        return <strong key={i}>{seg.text}</strong>
      case 'em':
        return <em key={i}>{seg.text}</em>
      case 'strike':
        return <del key={i}>{seg.text}</del>
      case 'link':
        return (
          <span key={i} className="wb-shelfpreview-md-link">
            {seg.text}
          </span>
        )
      default:
        return seg.text
    }
  })
}

function renderPreviewBlock(block: PreviewBlock, index: number) {
  switch (block.kind) {
    case 'heading':
      return (
        <div key={index} className={`wb-shelfpreview-md-h wb-shelfpreview-md-h${block.level}`}>
          {renderPreviewSegments(block.segments)}
        </div>
      )
    case 'paragraph':
      return (
        <p key={index} className="wb-shelfpreview-md-p">
          {renderPreviewSegments(block.segments)}
        </p>
      )
    case 'quote':
      return (
        <blockquote key={index} className="wb-shelfpreview-md-quote">
          {renderPreviewSegments(block.segments)}
        </blockquote>
      )
    case 'code':
      return (
        <div key={index} className="wb-shelfpreview-md-code">
          {block.lang && <div className="wb-shelfpreview-md-code-head">{block.lang}</div>}
          <pre className="wb-shelfpreview-md-code-body">{block.lines.join('\n')}</pre>
        </div>
      )
    case 'list':
      return (
        <div key={index} className="wb-shelfpreview-md-list">
          <span className="wb-shelfpreview-md-marker">{block.marker}</span>
          <span className="wb-shelfpreview-md-list-text">
            {renderPreviewSegments(block.segments)}
          </span>
        </div>
      )
    case 'task':
      return (
        <div key={index} className="wb-shelfpreview-md-list">
          <span className={`wb-shelfpreview-md-check ${block.checked ? 'checked' : ''}`}>
            {block.checked ? '✓' : ''}
          </span>
          <span className={`wb-shelfpreview-md-list-text ${block.checked ? 'checked' : ''}`}>
            {renderPreviewSegments(block.segments)}
          </span>
        </div>
      )
    case 'table':
      return (
        <table key={index} className="wb-shelfpreview-md-table">
          <thead>
            <tr>
              {block.headers.map((cell, ci) => (
                <th key={ci}>{cell}</th>
              ))}
            </tr>
          </thead>
          {block.rows.length > 0 && (
            <tbody>
              {block.rows.map((row, ri) => (
                <tr key={ri}>
                  {block.headers.map((_, ci) => (
                    <td key={ci}>{row[ci] ?? ''}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          )}
        </table>
      )
    case 'hr':
      return <div key={index} className="wb-shelfpreview-md-hr" />
  }
}

function ShelfPreviewBody(props: {
  snapUrl: string | undefined
  doc: PreviewLineDoc | null
  startLine: number
  cardKind: CardInstance['kind']
  iconKind: string
  isSsh: boolean
  title: string
}) {
  const { snapUrl, doc, startLine, cardKind, iconKind, isSsh, title } = props
  const mdBlocks = useMemo(
    () => (doc && !snapUrl ? extractMarkdownPreviewBlocks(doc, { startLine }) : []),
    [doc, snapUrl, startLine],
  )
  if (snapUrl) {
    return <img className="wb-shelfpreview-img" src={snapUrl} alt="" draggable={false} />
  }
  if (mdBlocks.length > 0) {
    return (
      <div className="wb-shelfpreview-img wb-shelfpreview-md" aria-hidden="true">
        <div className="wb-shelfpreview-md-page">
          {mdBlocks.map((block, idx) => renderPreviewBlock(block, idx))}
        </div>
      </div>
    )
  }
  return (
    <div className="wb-shelfpreview-img wb-shelfpreview-tile">
      <span className="wb-shelfpreview-icon" data-card-icon-kind={iconKind}>
        <CardKindIcon kind={cardKind} isSsh={isSsh} size={18} />
      </span>
      <span className="wb-shelfpreview-tile-title">{title}</span>
    </div>
  )
}

export function Shelf(props: {
  manager: CardManager
  stageRef: React.RefObject<HTMLDivElement | null>
}) {
  const { manager } = props
  // oxlint-disable-next-line -- bench-only counter
  stats.shelfRenders++
  const [, force] = useState(0)
  const focusMode = useSyncExternalStore(subscribeUi, () => getUi().focusMode)
  const workspaceRoot = useSyncExternalStore(subscribeUi, () => getUi().workspaceRoot)
  const appSettings = useSettings()
  const displayMode = appSettings['shelf.displayMode'] // autoHide | float | floatAvoid
  const swapVariant = appSettings['motion.swap']
  const durScale = motionScale(appSettings['motion.slow'])
  const [revealed, setRevealed] = useState(false)
  const [dodged, setDodged] = useState(false)
  const [hovered, setHovered] = useState<number | null>(null)
  const [switcher, setSwitcher] = useState<SwitcherState>(initialSwitcher)
  const [suppressHover, setSuppressHover] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const [shelfTop, setShelfTop] = useState(0)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const graceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const unsubChange = manager.onChange(() => force((n) => n + 1))
    const unsubCard = manager.onCardEvent?.(() => force((n) => n + 1))
    return () => {
      unsubChange()
      unsubCard?.()
    }
  }, [manager])

  const shelfIds = manager.shelf
  const empty = shelfIds.length === 0

  // ---- reveal / retract (§5.2 auto-hide) ----
  const reveal = useCallback(() => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current)
    if (graceTimer.current) clearTimeout(graceTimer.current)
    // An explicit reveal (edge hover, demo) must outlive a pending peek
    // retract: the peek timer from a stash would otherwise slide the shelf
    // away mid-demo — the "preview thumbnails has no effect" report.
    if (peekTimer.current) clearTimeout(peekTimer.current)
    setRevealed(true)
  }, [])
  const scheduleRetract = useCallback(() => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current)
    leaveTimer.current = setTimeout(() => {
      // don't retract while the switcher is active
      setRevealed((r) => (switcher.active ? r : false))
    }, 380)
  }, [switcher.active])

  const peek = useCallback(() => {
    if (getUi().focusMode) return
    reveal()
    if (peekTimer.current) clearTimeout(peekTimer.current)
    peekTimer.current = setTimeout(() => scheduleRetract(), 1400)
  }, [reveal, scheduleRetract])

  useEffect(() => {
    // oxlint-disable-next-line -- intentional late-bound hook on the manager
    manager.onShelfPeek = peek
    return () => {
      manager.onShelfPeek = null
    }
  }, [manager, peek])

  // once at startup (when the shelf first becomes non-empty it peeks via
  // collapse anyway — startup peek is for restored shelves)
  const didStartupPeek = useRef(false)
  useEffect(() => {
    if (!didStartupPeek.current && shelfIds.length > 0) {
      didStartupPeek.current = true
      peek()
    }
  }, [shelfIds.length, peek])

  // edge hover: mouse within 14px of the window's right edge reveals
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (suppressHover) setSuppressHover(false)
      if (empty || focusMode) return
      const nearEdge = window.innerWidth - e.clientX <= 14
      if (nearEdge) reveal()
    }
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [empty, focusMode, reveal, suppressHover])

  // ---- ⌃Tab switcher (§5.5) ----
  const dispatch = useCallback(
    (ev: Parameters<typeof reducer>[1]) => {
      setSwitcher((st) => {
        const { state, result } = reducer(st, ev)
        if (result.kind === 'commit') {
          const id = manager.shelf[result.selected]
          if (id) void doSwap(id, result.selected)
        }
        return state
      })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [manager],
  )

  useEffect(() => {
    // ⌃Tab/⇧⌃Tab keydowns reach the reducer through the command table
    // (shelf.next/previous, bound to Ctrl-Tab/Ctrl-Shift-Tab). What the
    // table can't express — Escape-while-active and keydown-prevention
    // when focus is outside any editor — goes through the dispatcher's
    // interceptor chain, keeping it the only window keydown listener.
    const unregister = registerKeyInterceptor((e) => {
      if (e.key === 'Escape' && switcher.active) {
        dispatch({ type: 'escape' })
        return true
      }
      if (e.key === 'Tab' && e.ctrlKey) {
        // ensure the key never falls through to focus navigation even if
        // the binding is removed; the command itself runs via the table.
        e.preventDefault()
      }
      return false
    })
    const keyup = (e: KeyboardEvent) => {
      if (e.key === 'Control' && switcher.active) dispatch({ type: 'release' })
    }
    const blur = () => dispatch({ type: 'blur' })
    window.addEventListener('keyup', keyup, true)
    window.addEventListener('blur', blur)
    return () => {
      unregister()
      window.removeEventListener('keyup', keyup, true)
      window.removeEventListener('blur', blur)
    }
  }, [switcher.active, shelfIds.length, empty, dispatch, reveal])

  // Cancel any active shelf overlay/switcher when focus mode activates.
  useEffect(() => {
    return subscribeUi(() => {
      if (!getUi().focusMode) return
      dispatch({ type: 'escape' })
      setRevealed(false)
      setHovered(null)
    })
  }, [dispatch])

  // expose for the command table (shelf.next / shelf.previous)
  useEffect(() => {
    shelfSwitcherApi.next = (backwards: boolean) => {
      if (getUi().focusMode) {
        notify('info', t('focus.shelfDisabled'))
        return
      }
      if (empty) {
        notify('info', t('shelf.empty'))
        return
      }
      reveal()
      if (!switcher.active) dispatch({ type: 'start', shelfCount: shelfIds.length, backwards })
      else dispatch({ type: 'tab', backwards, shelfCount: shelfIds.length })
    }
    shelfSwitcherApi.isActive = () => switcher.active
  })

  // ---- swap ----
  async function doSwap(cardId: string, slotIndex: number) {
    if (graceTimer.current) clearTimeout(graceTimer.current)
    if (peekTimer.current) clearTimeout(peekTimer.current)
    setHovered(null)
    setSuppressHover(true)
    const stage = props.stageRef.current
    const focused = manager.focused
    if (!stage || !focused) {
      await manager.swapIn(cardId)
      return
    }
    // Clear any in-flight swap layers / `wb-swapping` hidden state BEFORE
    // capturing the outgoing card so the snapshot is never blank or polluted.
    cancelSwapAnimation()
    stage.classList.remove('wb-swapping')
    const outHost = manager.hostFor(focused)
    const outFrame = outHost?.closest('[data-card-id]') as HTMLElement | null
    const stageRect = outFrame?.getBoundingClientRect()
    const thumbEl = rootRef.current?.querySelectorAll('.wb-shelfslot')[slotIndex]
    const thumbRect = thumbEl?.getBoundingClientRect()
    const inSnap = manager.snapshots.get(cardId)
    // Capture the outgoing card cleanly (CardManager hides shelf/preview
    // overlays during capture), then skip the duplicate recapture in swapIn.
    await manager.captureSnapshot(focused)
    if (manager.focused !== focused || !manager.shelf.includes(cardId)) return
    const outSnap = manager.snapshots.get(manager.cardId(focused))
    stage.classList.add('wb-swapping')
    void (async () => {
      if (stageRect && thumbRect && inSnap && outSnap && swapVariant !== 'none') {
        await runSwapAnimation({
          container: document.body,
          stageRect,
          thumbRect,
          inUrl: inSnap.url,
          outUrl: outSnap.url,
          durationScale: durScale,
          variant: swapVariant,
        })
      }
      stage.classList.remove('wb-swapping')
    })()
    await manager.swapIn(cardId, { skipOutgoingSnapshot: true })
  }

  // §5.2 display modes: float/floatAvoid never retract; floatAvoid dims and
  // indents when the user works in the covered card.
  const alwaysShown = displayMode !== 'autoHide'
  const shown = alwaysShown || revealed

  useEffect(() => {
    if (shown) setShelfTop(rootRef.current?.getBoundingClientRect().top ?? 0)
  }, [shown, hovered, switcher, shelfIds.length])

  // float-and-dodge (§5.2): interacting with the stage area under the shelf
  // dims/shrinks/indents it; nearing the right edge (24px) or hovering the
  // shelf restores it.
  useEffect(() => {
    if (displayMode !== 'floatAvoid') return
    const stage = props.stageRef.current
    const dodge = () => setDodged(true)
    const onMove = (e: MouseEvent) => {
      if (window.innerWidth - e.clientX <= 24) setDodged(false)
    }
    stage?.addEventListener('mousedown', dodge)
    stage?.addEventListener('keydown', dodge, true)
    window.addEventListener('mousemove', onMove)
    return () => {
      stage?.removeEventListener('mousedown', dodge)
      stage?.removeEventListener('keydown', dodge, true)
      window.removeEventListener('mousemove', onMove)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayMode, props.stageRef.current])

  // preference demos (§9): "preview swap" swaps in the first shelf card;
  // "preview thumbnails" walks the hover highlight down the stack. An empty
  // shelf has nothing to reveal, so say so instead of staying silent. A new
  // demo press restarts the walk instead of running two walks at once.
  useEffect(() => {
    let walk: ReturnType<typeof setInterval> | null = null
    const stopWalk = () => {
      if (walk !== null) {
        clearInterval(walk)
        walk = null
      }
    }
    const unlisten = platform.onAppEvent('prefs-preview', (payload) => {
      const kind = (payload as { kind?: string })?.kind
      if (kind !== 'swap' && kind !== 'thumbs') return
      stopWalk()
      setHovered(null)
      if (shelfIds.length === 0) {
        notify('info', t('shelf.empty'))
        return
      }
      reveal()
      if (kind === 'swap') {
        const first = manager.shelf[0]
        if (first) void doSwap(first, 0)
        return
      }
      let i = 0
      walk = setInterval(() => {
        if (i >= shelfIds.length) {
          stopWalk()
          setHovered(null)
          return
        }
        setHovered(i)
        i++
      }, 420 * durScale)
    })
    return () => {
      unlisten()
      stopWalk()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager, shelfIds.length, reveal, durScale])

  if (empty || focusMode) return null

  // ---- Scheme 7v5 layered spine geometry ----
  const stageH = props.stageRef.current?.clientHeight ?? 600
  const selectedRaw = switcher.active ? switcher.selected : hovered
  const selected =
    selectedRaw !== null && selectedRaw >= 0 && selectedRaw < shelfIds.length ? selectedRaw : null
  const edgeLayout = computeSpineStackLayout(shelfIds.length, null, stageH)
  const stackLayout = computeSpineStackLayout(shelfIds.length, selected, stageH)

  const selectedCard = selected !== null ? manager.byId(shelfIds[selected]) : null
  const selectedSlot = selected !== null ? stackLayout.slots[selected] : null
  const selectedStatus = shelfCardStatus(selectedCard)
  const selectedIsSsh = isSshTerminalCard(selectedCard)
  const selectedSnap = selected !== null ? manager.snapshots.get(shelfIds[selected]) : undefined
  const selectedMdDoc =
    shown && selected !== null && !selectedSnap ? getMarkdownPreviewDoc(selectedCard) : null
  const selectedMdStartLine =
    selectedCard && selectedMdDoc ? (manager.restoredScrollTopLine?.(selectedCard) ?? 1) : 1

  const previewTop =
    selectedSlot !== null
      ? Math.max(12, Math.min(window.innerHeight - 310, shelfTop + selectedSlot.centerY - 140))
      : 0

  return (
    <>
      {/* Unhovered compact layered paper-spine edge (bottom-over-top, no count pill) */}
      {!shown && (
        <div
          className="wb-shelfedge"
          style={{ height: edgeLayout.totalHeight }}
          onMouseEnter={reveal}
        >
          {shelfIds.map((id, i) => {
            const card = manager.byId(id)
            const slot = edgeLayout.slots[i]
            const isSsh = isSshTerminalCard(card)
            const statusDot = shelfCardStatus(card)
            return (
              <div
                key={id}
                className="wb-shelfedge-tab"
                data-card-kind={card?.kind ?? 'markdown'}
                data-depth={i < shelfIds.length - 1 ? 'back' : 'front'}
                style={{
                  top: slot.top,
                  height: slot.height,
                  zIndex: slot.zIndex,
                }}
                onMouseEnter={() => {
                  reveal()
                  if (!suppressHover && !switcher.active) setHovered(i)
                }}
              >
                <span className="wb-shelfspine-icon" data-card-icon-kind={shelfCardIconKind(card)}>
                  <CardKindIcon kind={card?.kind} isSsh={isSsh} size={12} />
                </span>
                {statusDot && <span className={`wb-shelfspine-dot ${statusDot}`} />}
              </div>
            )
          })}
        </div>
      )}
      <div
        ref={rootRef}
        className={`wb-shelf ${shown ? 'revealed' : ''} ${dodged && alwaysShown ? 'dodged' : ''}`}
        style={{ height: stackLayout.totalHeight }}
        onMouseLeave={() => {
          // 120ms grace before treating it as a real leave
          if (graceTimer.current) clearTimeout(graceTimer.current)
          graceTimer.current = setTimeout(() => {
            setHovered(null)
            scheduleRetract()
          }, 120)
        }}
        onMouseEnter={() => {
          if (graceTimer.current) clearTimeout(graceTimer.current)
          if (leaveTimer.current) clearTimeout(leaveTimer.current)
          if (dodged) setDodged(false)
        }}
      >
        {shelfIds.map((id, i) => {
          const card = manager.byId(id)
          const slot = stackLayout.slots[i]
          const isSel = slot.expanded
          const isSsh = isSshTerminalCard(card)
          const statusDot = shelfCardStatus(card)
          const spineTitle = formatShelfSpineTitle(card?.title() ?? '')
          return (
            <div
              key={id}
              className="wb-shelfslot"
              data-expanded={isSel ? 'true' : 'false'}
              style={{
                top: slot.top,
                height: slot.height,
                zIndex: slot.zIndex,
              }}
              onMouseEnter={() => {
                if (!suppressHover && !switcher.active) setHovered(i)
              }}
              onClick={() => void doSwap(id, i)}
            >
              <div
                className={`wb-shelfthumb ${isSel ? 'selected' : ''}`}
                data-spine-state={isSel ? 'expanded' : 'compact'}
                data-card-kind={card?.kind ?? 'markdown'}
                data-depth={i < shelfIds.length - 1 ? 'back' : 'front'}
              >
                <span className="wb-shelfspine-icon" data-card-icon-kind={shelfCardIconKind(card)}>
                  <CardKindIcon kind={card?.kind} isSsh={isSsh} size={isSel ? 14 : 12} />
                </span>
                {isSel && <span className="wb-shelfspine-title">{spineTitle}</span>}
                {statusDot && <span className={`wb-shelfspine-dot ${statusDot}`} />}
                {isSel && (
                  <button
                    type="button"
                    className="wb-shelfclose"
                    aria-label={t('card.closeTip')}
                    onClick={(e) => {
                      e.stopPropagation()
                      void manager.closeShelfCard(id)
                    }}
                  >
                    <Icon icon={X} size={10} />
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {/* Pure White preview card (§5.4, Issue #278) — not pointer-interactive */}
      {shown && selected !== null && selectedCard && (
        <div
          className="wb-shelfpreview"
          style={{
            top: previewTop,
          }}
        >
          <div className="wb-shelfpreview-head">
            <span
              className="wb-shelfpreview-icon"
              data-card-icon-kind={shelfCardIconKind(selectedCard)}
            >
              <CardKindIcon kind={selectedCard.kind} isSsh={selectedIsSsh} size={14} />
            </span>
            {selectedIsSsh && <span className="wb-ssh-badge">SSH</span>}
            <span className="wb-shelfpreview-title">{selectedCard.title()}</span>
            {selectedStatus && <span className={`wb-shelfspine-dot ${selectedStatus}`} />}
            <span className="wb-shelfpreview-index">
              {selected + 1} / {shelfIds.length}
            </span>
          </div>
          <div className="wb-shelfpreview-body">
            <ShelfPreviewBody
              snapUrl={selectedSnap?.url}
              doc={selectedMdDoc}
              startLine={selectedMdStartLine}
              cardKind={selectedCard.kind}
              iconKind={shelfCardIconKind(selectedCard)}
              isSsh={selectedIsSsh}
              title={selectedCard.title()}
            />
          </div>
          <div className="wb-shelfpreview-foot">
            <span className="wb-shelfpreview-meta">
              {formatShelfPreviewSubtitle({
                path: selectedCard.path(),
                workspaceRoot,
                title: selectedCard.title(),
                isSsh: selectedIsSsh,
                sshTarget: shelfCardSshTarget(selectedCard),
                fallbackLabel: shelfCardFallbackLabel(selectedCard),
              })}
            </span>
            <span className="wb-shelfpreview-hint">
              {switcher.active ? t('shelf.releaseToSwap') : t('shelf.clickToSwap')}
            </span>
          </div>
        </div>
      )}
    </>
  )
}
