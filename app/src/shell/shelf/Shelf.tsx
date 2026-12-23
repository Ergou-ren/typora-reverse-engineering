// Shelf overlay (§5): floating right-edge thumbnails for stashed cards with
// auto-hide edge hint, Dock-magnify hover, preview card, click-to-swap and
// the ⌃Tab switcher. All geometry comes from the pure shelfModel.
import { t } from '../../i18n'
import { CardKindIcon, Icon, X } from '../../ui/Icon'
import { isSshTerminalCard } from '../sessionsModel'
import { stats } from '../../perf/stats'
import { useEffect, useRef, useState, useCallback, useSyncExternalStore } from 'react'
import type { CardManager } from '../cardManager'
import {
  overlapFor,
  thumbCenters,
  dockMagnifyTransforms,
  fanTransforms,
  pulloutTransforms,
} from './shelfModel'
import { runSwapAnimation, cancelSwapAnimation } from './swapAnimation'
import { reducer, initialSwitcher, type SwitcherState } from './tabSwitcher'
import { getUi, notify, subscribeUi } from '../uiStore'
import { registerKeyInterceptor } from '../../commands/dispatcher'
import { useSettings, motionScale } from '../../settings/store'
import { platform } from '../../platform'
import { shelfSwitcherApi } from './switcherApi'

const THUMB_H = 44

export function Shelf(props: {
  manager: CardManager
  stageRef: React.RefObject<HTMLDivElement | null>
}) {
  const { manager } = props
  // oxlint-disable-next-line -- bench-only counter
  stats.shelfRenders++
  const [, force] = useState(0)
  const focusMode = useSyncExternalStore(subscribeUi, () => getUi().focusMode)
  const appSettings = useSettings()
  const displayMode = appSettings['shelf.displayMode'] // autoHide | float | floatAvoid
  const hoverEffect = appSettings['shelf.hoverEffect'] // dock | fan | pull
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

  useEffect(() => manager.onChange(() => force((n) => n + 1)), [manager])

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

  useEffect(() => {
    if (revealed) setShelfTop(rootRef.current?.getBoundingClientRect().top ?? 0)
  }, [revealed, hovered, switcher, shelfIds.length])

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

  // §5.2 display modes: float/floatAvoid never retract; floatAvoid dims and
  // indents when the user works in the covered card.
  const alwaysShown = displayMode !== 'autoHide'
  const shown = alwaysShown || revealed

  if (empty || focusMode) return null

  // ---- geometry ----
  const stageH = props.stageRef.current?.clientHeight ?? 600
  const overlap = overlapFor(shelfIds.length, stageH)
  const centers = thumbCenters(shelfIds.length, overlap)
  const selected = switcher.active ? switcher.selected : hovered
  const transforms =
    hoverEffect === 'fan'
      ? fanTransforms(shelfIds.length, selected, stageH)
      : hoverEffect === 'pull'
        ? pulloutTransforms(shelfIds.length, selected)
        : dockMagnifyTransforms(shelfIds.length, selected, overlap)
  const stackH = centers[centers.length - 1] + THUMB_H / 2

  const selectedCard = selected !== null ? manager.byId(shelfIds[selected]) : null
  const focusedTitle = manager.focused?.title() ?? ''

  const previewTop =
    selected !== null
      ? Math.max(8, Math.min(window.innerHeight - 320, shelfTop + centers[selected] - 150))
      : 0

  return (
    <>
      {/* edge hint: 5x56 grey bar, hidden when revealed */}
      {!shown && <div className="wb-shelfedge" onMouseEnter={reveal} />}
      <div
        ref={rootRef}
        className={`wb-shelf ${shown ? 'revealed' : ''} ${dodged && alwaysShown ? 'dodged' : ''}`}
        style={{ height: stackH }}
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
        }}
      >
        {shelfIds.map((id, i) => {
          const card = manager.byId(id)
          const snap = manager.snapshots.get(id)
          const tr = transforms[i]
          const isSel = selected === i
          return (
            <div
              key={id}
              className="wb-shelfslot"
              style={{
                top: centers[i] - THUMB_H / 2,
                zIndex: i + 1,
                height: THUMB_H,
              }}
              onMouseEnter={() => {
                if (!suppressHover && !switcher.active) setHovered(i)
              }}
              onClick={() => void doSwap(id, i)}
            >
              <div
                className={`wb-shelfthumb ${isSel ? 'selected' : ''}`}
                style={{
                  transform: `translateY(${tr.shiftY}px) translateX(${tr.shiftX}px) scale(${tr.scale}) rotateY(${tr.tiltDeg}deg)`,
                }}
              >
                {snap ? (
                  <img src={snap.url} alt="" draggable={false} />
                ) : (
                  <div className="wb-shelftile">
                    <span className="wb-shelftile-icon">
                      <CardKindIcon kind={card?.kind} isSsh={isSshTerminalCard(card)} size={14} />
                    </span>
                    <span className="wb-shelftile-title">{card?.title() ?? ''}</span>
                  </div>
                )}
                <span className="wb-shelfbadge">
                  <CardKindIcon kind={card?.kind} isSsh={isSshTerminalCard(card)} size={10} />
                </span>
                {isSel && (
                  <button
                    className="wb-shelfclose"
                    aria-label={t('card.closeTip')}
                    onClick={(e) => {
                      e.stopPropagation()
                      void manager.closeShelfCard(id)
                    }}
                  >
                    <Icon icon={X} size={11} />
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {/* preview card (§5.4) — not pointer-interactive */}
      {shown && selected !== null && selectedCard && (
        <div
          className="wb-shelfpreview"
          style={{
            top: previewTop,
          }}
        >
          <div className="wb-shelfpreview-head">
            <CardKindIcon
              kind={selectedCard.kind}
              isSsh={isSshTerminalCard(selectedCard)}
              size={14}
            />
            {isSshTerminalCard(selectedCard) && <span className="wb-ssh-badge">SSH</span>}
            <span className="wb-shelfpreview-title">{selectedCard.title()}</span>
          </div>
          <div className="wb-shelfpreview-meta">
            {selectedCard.kind === 'terminal'
              ? isSshTerminalCard(selectedCard)
                ? t('shelf.sshTerminal')
                : t('shelf.terminal')
              : selectedCard.kind === 'pdf' || selectedCard.kind === 'epub'
                ? t('shelf.reader')
                : t('shelf.document')}{' '}
            · {selectedCard.path() ?? selectedCard.title()} · {(selected ?? 0) + 1} /{' '}
            {shelfIds.length}
          </div>
          {manager.snapshots.get(shelfIds[selected]) ? (
            <img
              className="wb-shelfpreview-img"
              src={manager.snapshots.get(shelfIds[selected])!.url}
              alt=""
              draggable={false}
            />
          ) : (
            <div className="wb-shelfpreview-img wb-shelfpreview-tile">
              <CardKindIcon
                kind={selectedCard.kind}
                isSsh={isSshTerminalCard(selectedCard)}
                size={16}
              />
              <span>{selectedCard.title()}</span>
            </div>
          )}
          <div className="wb-shelfpreview-hint">
            {switcher.active ? t('shelf.switchHint') : t('shelf.swapHint', { title: focusedTitle })}
          </div>
        </div>
      )}
    </>
  )
}
