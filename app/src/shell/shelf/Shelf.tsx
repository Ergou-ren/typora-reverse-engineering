// Shelf overlay (§5): floating right-edge thumbnails for stashed cards with
// auto-hide edge hint, Dock-magnify hover, preview card, click-to-swap and
// the ⌃Tab switcher. All geometry comes from the pure shelfModel.
import { t } from '../../i18n'
import { stats } from '../../perf/stats'
import { useEffect, useRef, useState, useCallback } from 'react'
import type { CardManager } from '../cardManager'
import { overlapFor, thumbCenters, dockMagnifyTransforms } from './shelfModel'
import { loadSettings } from '../settings'
import { runSwapAnimation, cancelSwapAnimation } from './swapAnimation'
import { reducer, initialSwitcher, type SwitcherState } from './tabSwitcher'
import { showToast } from '../uiStore'
import { registerKeyInterceptor } from '../../commands/dispatcher'
import { shelfSwitcherApi } from './switcherApi'

const settings = loadSettings()
const THUMB_H = 44

export function Shelf(props: {
  manager: CardManager
  stageRef: React.RefObject<HTMLDivElement | null>
}) {
  const { manager } = props
  // oxlint-disable-next-line -- bench-only counter
  stats.shelfRenders++
  const [, force] = useState(0)
  const [revealed, setRevealed] = useState(false)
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
      if (empty) return
      const nearEdge = window.innerWidth - e.clientX <= 14
      if (nearEdge) reveal()
    }
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [empty, reveal, suppressHover])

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

  // expose for the command table (shelf.next / shelf.previous)
  useEffect(() => {
    shelfSwitcherApi.next = (backwards: boolean) => {
      if (empty) {
        showToast(t('shelf.empty'))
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
    setSuppressHover(true)
    const stage = props.stageRef.current
    const focused = manager.focused
    if (!stage || !focused) {
      await manager.swapIn(cardId)
      return
    }
    const outHost = manager.hostFor(focused)
    const outFrame = outHost?.closest('[data-card-id]') as HTMLElement | null
    const stageRect = outFrame?.getBoundingClientRect()
    const thumbEl = rootRef.current?.querySelectorAll('.wb-shelfslot')[slotIndex]
    const thumbRect = thumbEl?.getBoundingClientRect()
    const inSnap = manager.snapshots.get(cardId)
    // capture the outgoing card before it leaves
    await manager.captureSnapshot(focused)
    const outSnap = manager.snapshots.get(manager.cardId(focused))
    cancelSwapAnimation()
    stage.classList.add('wb-swapping')
    void (async () => {
      if (
        stageRect &&
        thumbRect &&
        inSnap &&
        outSnap &&
        settings.swapAnimation === 'stage-manager'
      ) {
        await runSwapAnimation({
          container: document.body,
          stageRect,
          thumbRect,
          inUrl: inSnap.url,
          outUrl: outSnap.url,
          durationScale: settings.motionScale,
        })
      }
      stage.classList.remove('wb-swapping')
    })()
    await manager.swapIn(cardId)
  }

  useEffect(() => {
    if (revealed) setShelfTop(rootRef.current?.getBoundingClientRect().top ?? 0)
  }, [revealed, hovered, switcher, shelfIds.length])

  if (empty) return null

  // ---- geometry ----
  const stageH = props.stageRef.current?.clientHeight ?? 600
  const overlap = overlapFor(shelfIds.length, stageH)
  const centers = thumbCenters(shelfIds.length, overlap)
  const selected = switcher.active ? switcher.selected : hovered
  const transforms = dockMagnifyTransforms(shelfIds.length, selected, overlap)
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
      {!revealed && <div className="wb-shelfedge" onMouseEnter={reveal} />}
      <div
        ref={rootRef}
        className={`wb-shelf ${revealed ? 'revealed' : ''}`}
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
          const t = transforms[i]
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
                  transform: `translateY(${t.shiftY}px) translateX(${t.shiftX}px) scale(${t.scale}) rotateY(${t.tiltDeg}deg)`,
                }}
              >
                {snap ? (
                  <img src={snap.url} alt="" draggable={false} />
                ) : (
                  <div className="wb-shelftile">
                    <span className="wb-shelftile-icon">▤</span>
                    <span className="wb-shelftile-title">{card?.title() ?? ''}</span>
                  </div>
                )}
                <span className="wb-shelfbadge">▤</span>
                {isSel && (
                  <button
                    className="wb-shelfclose"
                    onClick={(e) => {
                      e.stopPropagation()
                      void manager.closeShelfCard(id)
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {/* preview card (§5.4) — not pointer-interactive */}
      {revealed && selected !== null && selectedCard && (
        <div
          className="wb-shelfpreview"
          style={{
            top: previewTop,
          }}
        >
          <div className="wb-shelfpreview-head">
            <span>▤</span>
            <span className="wb-shelfpreview-title">{selectedCard.title()}</span>
          </div>
          <div className="wb-shelfpreview-meta">
            {t('shelf.document')} · {selectedCard.filePath ?? 'untitled'} · {(selected ?? 0) + 1} /{' '}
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
            <div className="wb-shelfpreview-img wb-shelfpreview-tile">▤ {selectedCard.title()}</div>
          )}
          <div className="wb-shelfpreview-hint">
            {switcher.active ? t('shelf.switchHint') : t('shelf.swapHint', { title: focusedTitle })}
          </div>
        </div>
      )}
    </>
  )
}
