// Scheme 1 Pure-Paper Card Titlebar Context Menu & Agent Handoff Dropdown (Issue #337).
// 100% reuses `.wb-ftmenu` / `.wb-ftmenu-sub` visual tokens, Body Portal mounting,
// viewport auto-flipping/clamping, element-scoped keyboard navigation, and ADR 0002
// `registerKeyInterceptor` (zero bare `window` `keydown` listeners).

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { registerKeyInterceptor } from '../../commands/dispatcher'
import { t } from '../../i18n'
import {
  AntigravityBadgeIcon,
  ArrowRightToLine,
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  FileSearch,
  Icon,
  Sparkles,
  X,
} from '../../ui/Icon'
import type { AgentTarget } from '../agentHandoff'
import { computeSubmenuPosition } from '../fileTreeActions'
import { computeGitMenuPosition } from '../gitTreeModel'

export type CardTitlebarMenuAction =
  | { type: 'agent-attach'; target?: AgentTarget }
  | { type: 'agent-summarize' }
  | { type: 'agent-proofread' }
  | { type: 'collapse' }
  | { type: 'close' }

export interface CardTitlebarMenuProps {
  mode: 'contextmenu' | 'agent-dropdown'
  x: number
  y: number
  onAction: (action: CardTitlebarMenuAction) => void
  onClose: () => void
}

type PrimaryEntry =
  | { kind: 'separator'; id: string }
  | {
      kind: 'submenu'
      id: 'send-agent'
      label: string
      icon: ReactNode
    }
  | {
      kind: 'item'
      id: string
      label: string
      icon: ReactNode
      action: CardTitlebarMenuAction
    }

type SubEntry =
  | { kind: 'separator'; id: string }
  | {
      kind: 'item'
      id: string
      label: string
      icon: ReactNode
      action: CardTitlebarMenuAction
    }

const ESTIMATED_MENU_WIDTH = 220
const ESTIMATED_MENU_HEIGHT = 180
const ESTIMATED_SUB_WIDTH = 216
const ESTIMATED_SUB_HEIGHT = 176

function viewport() {
  return {
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }
}

export function CardTitlebarMenu({ mode, x, y, onAction, onClose }: CardTitlebarMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const submenuRef = useRef<HTMLDivElement | null>(null)
  const subTriggerRef = useRef<HTMLButtonElement | null>(null)

  const [submenuOpen, setSubmenuOpenState] = useState(false)
  const submenuOpenRef = useRef(false)
  const setSubmenuOpen = useCallback((open: boolean) => {
    submenuOpenRef.current = open
    setSubmenuOpenState(open)
  }, [])

  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>(() => {
    const p = computeGitMenuPosition(
      { x, y },
      { width: ESTIMATED_MENU_WIDTH, height: ESTIMATED_MENU_HEIGHT },
      viewport(),
    )
    return { left: p.left, top: p.top }
  })
  const [subPos, setSubPos] = useState<{ left: number; top: number }>({
    left: x + ESTIMATED_MENU_WIDTH - 4,
    top: y,
  })

  const agentSubEntries = useMemo<SubEntry[]>(
    () => [
      {
        kind: 'item',
        id: 'agent-attach',
        label: t('agent.menu.attachToComposer'),
        icon: <Icon icon={ArrowUpRight} size={14} />,
        action: { type: 'agent-attach' },
      },
      {
        kind: 'item',
        id: 'agent-summarize',
        label: t('agent.menu.summarizeFile'),
        icon: <Icon icon={BookOpen} size={14} />,
        action: { type: 'agent-summarize' },
      },
      {
        kind: 'item',
        id: 'agent-proofread',
        label: t('agent.menu.proofreadFile'),
        icon: <Icon icon={FileSearch} size={14} />,
        action: { type: 'agent-proofread' },
      },
      { kind: 'separator', id: 'agent-sub-sep' },
      {
        kind: 'item',
        id: 'agent-target-antigravity',
        label: t('agent.menu.targetAntigravity'),
        icon: <AntigravityBadgeIcon size={14} />,
        action: { type: 'agent-attach', target: 'antigravity' },
      },
      {
        kind: 'item',
        id: 'agent-target-codex',
        label: t('agent.menu.targetCodex'),
        icon: <Icon icon={Sparkles} size={14} />,
        action: { type: 'agent-attach', target: 'codex' },
      },
    ],
    [],
  )

  const primaryEntries = useMemo<PrimaryEntry[]>(() => {
    if (mode === 'agent-dropdown') {
      return agentSubEntries
    }
    return [
      {
        kind: 'submenu',
        id: 'send-agent',
        label: t('card.menu.sendToAgent'),
        icon: <Icon icon={Sparkles} size={14} />,
      },
      { kind: 'separator', id: 'card-sep-1' },
      {
        kind: 'item',
        id: 'collapse',
        label: t('card.collapseTip'),
        icon: <Icon icon={ArrowRightToLine} size={14} />,
        action: { type: 'collapse' },
      },
      {
        kind: 'item',
        id: 'close',
        label: t('card.closeTip'),
        icon: <Icon icon={X} size={14} />,
        action: { type: 'close' },
      },
    ]
  }, [agentSubEntries, mode])

  const actionablePrimary = useMemo(
    () =>
      primaryEntries
        .map((entry, idx) => ({ entry, idx }))
        .filter(({ entry }) => entry.kind !== 'separator'),
    [primaryEntries],
  )
  const actionableSub = useMemo(
    () =>
      agentSubEntries
        .map((entry, idx) => ({ entry, idx }))
        .filter(({ entry }) => entry.kind === 'item'),
    [agentSubEntries],
  )

  const [activeIndex, setActiveIndex] = useState(0)
  const activeIndexRef = useRef(0)
  const updateActiveIndex = useCallback((next: number) => {
    activeIndexRef.current = next
    setActiveIndex(next)
  }, [])

  const [subActiveIndex, setSubActiveIndex] = useState(0)
  const subActiveIndexRef = useRef(0)
  const updateSubActiveIndex = useCallback((next: number) => {
    subActiveIndexRef.current = next
    setSubActiveIndex(next)
  }, [])

  useEffect(() => {
    menuRef.current?.focus({ preventScroll: true })
    const raf = requestAnimationFrame(() => {
      const rect = menuRef.current?.getBoundingClientRect()
      if (!rect || rect.width === 0 || rect.height === 0) return
      const next = computeGitMenuPosition(
        { x, y },
        { width: rect.width, height: rect.height },
        viewport(),
      )
      setMenuPos({ left: next.left, top: next.top })
    })
    return () => cancelAnimationFrame(raf)
  }, [x, y])

  useEffect(() => {
    if (!submenuOpen) return
    const raf = requestAnimationFrame(() => {
      const triggerRect = subTriggerRef.current?.getBoundingClientRect()
      const subRect = submenuRef.current?.getBoundingClientRect()
      if (!triggerRect) return
      const size =
        subRect && subRect.width > 0 && subRect.height > 0
          ? { width: subRect.width, height: subRect.height }
          : { width: ESTIMATED_SUB_WIDTH, height: ESTIMATED_SUB_HEIGHT }
      const next = computeSubmenuPosition(triggerRect, size, viewport())
      setSubPos({ left: next.left, top: next.top })
    })
    return () => cancelAnimationFrame(raf)
  }, [submenuOpen, menuPos])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const node = e.target as Node | null
      if (node && (menuRef.current?.contains(node) || submenuRef.current?.contains(node))) {
        return
      }
      onClose()
    }
    const onWindowBlur = () => onClose()
    const onScroll = (e: Event) => {
      const node = e.target as Node | null
      if (node && (menuRef.current?.contains(node) || submenuRef.current?.contains(node))) {
        return
      }
      onClose()
    }
    const unregEsc = registerKeyInterceptor((ev) => {
      if (ev.key !== 'Escape') return false
      if (submenuOpenRef.current) {
        setSubmenuOpen(false)
        menuRef.current?.focus({ preventScroll: true })
      } else {
        onClose()
      }
      return true
    })
    document.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('blur', onWindowBlur)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      unregEsc()
      document.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('blur', onWindowBlur)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [onClose, setSubmenuOpen])

  const openSubmenuAndPosition = () => {
    const triggerRect = subTriggerRef.current?.getBoundingClientRect()
    if (triggerRect) {
      const next = computeSubmenuPosition(
        triggerRect,
        { width: ESTIMATED_SUB_WIDTH, height: ESTIMATED_SUB_HEIGHT },
        viewport(),
      )
      setSubPos({ left: next.left, top: next.top })
    }
    updateSubActiveIndex(0)
    setSubmenuOpen(true)
  }

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (submenuOpenRef.current) {
        setSubmenuOpen(false)
        menuRef.current?.focus({ preventScroll: true })
      } else {
        onClose()
      }
      return
    }

    if (submenuOpenRef.current) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        e.stopPropagation()
        setSubmenuOpen(false)
        menuRef.current?.focus({ preventScroll: true })
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        const delta = e.key === 'ArrowDown' ? 1 : -1
        updateSubActiveIndex(
          (subActiveIndexRef.current + delta + actionableSub.length) % actionableSub.length,
        )
        return
      }
      if (e.key === 'Home') {
        e.preventDefault()
        e.stopPropagation()
        updateSubActiveIndex(0)
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        e.stopPropagation()
        updateSubActiveIndex(Math.max(0, actionableSub.length - 1))
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        const chosen = actionableSub[subActiveIndexRef.current]?.entry
        if (chosen && chosen.kind === 'item') onAction(chosen.action)
        return
      }
      return
    }

    if (actionablePrimary.length === 0) return

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const delta = e.key === 'ArrowDown' ? 1 : -1
      updateActiveIndex(
        (activeIndexRef.current + delta + actionablePrimary.length) % actionablePrimary.length,
      )
      return
    }
    if (e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      updateActiveIndex(0)
      return
    }
    if (e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      updateActiveIndex(Math.max(0, actionablePrimary.length - 1))
      return
    }

    const current = actionablePrimary[activeIndexRef.current]?.entry
    if (!current) return

    if (e.key === 'ArrowRight' && current.kind === 'submenu') {
      e.preventDefault()
      e.stopPropagation()
      openSubmenuAndPosition()
      return
    }

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      if (current.kind === 'submenu') {
        openSubmenuAndPosition()
      } else if (current.kind === 'item') {
        onAction(current.action)
      }
    }
  }

  const portalTarget = typeof document !== 'undefined' ? document.body : null
  if (!portalTarget) return null

  const activePrimaryEntry = actionablePrimary[activeIndex]?.entry ?? null

  return createPortal(
    <div
      className="wb-ftmenu-layer"
      data-testid={mode === 'contextmenu' ? 'card-titlebar-menu-layer' : 'card-agent-menu-layer'}
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={menuRef}
        className="wb-ftmenu"
        role="menu"
        aria-label={t('card.menu.ariaLabel')}
        data-testid={mode === 'contextmenu' ? 'card-titlebar-context-menu' : 'card-agent-menu'}
        tabIndex={-1}
        style={{ left: `${menuPos.left}px`, top: `${menuPos.top}px` }}
      >
        {primaryEntries.map((entry) => {
          if (entry.kind === 'separator') {
            return <div key={entry.id} className="wb-ftmenu-sep" role="separator" />
          }
          if (entry.kind === 'submenu') {
            const isActive = activePrimaryEntry?.id === entry.id || submenuOpen
            const actionablePos = actionablePrimary.findIndex((a) => a.entry.id === entry.id)
            return (
              <button
                key={entry.id}
                ref={subTriggerRef}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={submenuOpen}
                data-menu-action="send-agent-submenu"
                className={`wb-ftmenu-item wb-ftmenu-item-sub${isActive ? ' is-active' : ''}`}
                onMouseEnter={() => {
                  if (actionablePos >= 0) updateActiveIndex(actionablePos)
                  openSubmenuAndPosition()
                }}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (submenuOpen) setSubmenuOpen(false)
                  else openSubmenuAndPosition()
                }}
              >
                <span className="wb-ftmenu-icon" aria-hidden="true">
                  {entry.icon}
                </span>
                <span className="wb-ftmenu-label">{entry.label}</span>
                <span className="wb-ftmenu-caret" aria-hidden="true">
                  <Icon icon={ChevronRight} size={12} />
                </span>
              </button>
            )
          }

          const isActive = activePrimaryEntry?.id === entry.id && !submenuOpen
          const actionablePos = actionablePrimary.findIndex((a) => a.entry.id === entry.id)
          return (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              data-menu-action={entry.id}
              className={`wb-ftmenu-item${isActive ? ' is-active' : ''}`}
              onMouseEnter={() => {
                setSubmenuOpen(false)
                if (actionablePos >= 0) updateActiveIndex(actionablePos)
              }}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onAction(entry.action)
              }}
            >
              <span className="wb-ftmenu-icon" aria-hidden="true">
                {entry.icon}
              </span>
              <span className="wb-ftmenu-label">{entry.label}</span>
            </button>
          )
        })}
      </div>

      {mode === 'contextmenu' && submenuOpen && (
        <div
          ref={submenuRef}
          className="wb-ftmenu wb-ftmenu-sub"
          role="menu"
          aria-label={t('card.menu.sendToAgent')}
          data-testid="card-titlebar-agent-submenu"
          style={{ left: `${subPos.left}px`, top: `${subPos.top}px` }}
        >
          {agentSubEntries.map((sub) => {
            if (sub.kind === 'separator') {
              return <div key={sub.id} className="wb-ftmenu-sep" role="separator" />
            }
            const subPosIdx = actionableSub.findIndex((a) => a.entry.id === sub.id)
            const isSubActive = subPosIdx === subActiveIndex
            return (
              <button
                key={sub.id}
                type="button"
                role="menuitem"
                data-menu-action={sub.id}
                className={`wb-ftmenu-item${isSubActive ? ' is-active' : ''}`}
                onMouseEnter={() => {
                  if (subPosIdx >= 0) updateSubActiveIndex(subPosIdx)
                }}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onAction(sub.action)
                }}
              >
                <span className="wb-ftmenu-icon" aria-hidden="true">
                  {sub.icon}
                </span>
                <span className="wb-ftmenu-label">{sub.label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>,
    portalTarget,
  )
}
