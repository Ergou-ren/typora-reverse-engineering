// Shared fixed-position context menu for the workspace file tree & footer bar
// (Issue #305). Keyboard navigation stays strictly element-scoped (`onKeyDown`
// on the menu container) so ADR 0002's single window keydown dispatcher holds.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../i18n'
import { clampContextMenuPosition } from './fileTree'

export interface FileContextMenuItem {
  id: string
  label: string
  onSelect: () => void
}

export interface FileContextMenuProps {
  x: number
  y: number
  items: readonly FileContextMenuItem[]
  onClose: () => void
}

const FALLBACK_MENU_WIDTH = 176
const FALLBACK_MENU_HEIGHT = 72

export function FileContextMenu({ x, y, items, onClose }: FileContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const prevFocusRef = useRef<HTMLElement | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const initialPos = clampContextMenuPosition(
    x,
    y,
    FALLBACK_MENU_WIDTH,
    FALLBACK_MENU_HEIGHT,
    typeof window !== 'undefined' ? window.innerWidth : 1024,
    typeof window !== 'undefined' ? window.innerHeight : 768,
  )

  const closeAndRestoreFocus = useCallback(() => {
    const prev = prevFocusRef.current
    prevFocusRef.current = null
    onClose()
    if (prev && prev.isConnected) {
      prev.focus()
    }
  }, [onClose])

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const width = rect.width > 0 ? rect.width : FALLBACK_MENU_WIDTH
    const height = rect.height > 0 ? rect.height : FALLBACK_MENU_HEIGHT
    const clamped = clampContextMenuPosition(
      x,
      y,
      width,
      height,
      window.innerWidth,
      window.innerHeight,
    )
    el.style.left = `${clamped.left}px`
    el.style.top = `${clamped.top}px`
  }, [x, y, items.length])

  useEffect(() => {
    const active = document.activeElement
    prevFocusRef.current = active instanceof HTMLElement ? active : null
    itemRefs.current[0]?.focus()
    return () => {
      const prev = prevFocusRef.current
      prevFocusRef.current = null
      if (prev && prev.isConnected) {
        prev.focus()
      }
    }
  }, [])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (menuRef.current && target && menuRef.current.contains(target)) return
      closeAndRestoreFocus()
    }
    const onDismiss = () => closeAndRestoreFocus()
    document.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('scroll', onDismiss, true)
    window.addEventListener('blur', onDismiss)
    window.addEventListener('resize', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('scroll', onDismiss, true)
      window.removeEventListener('blur', onDismiss)
      window.removeEventListener('resize', onDismiss)
    }
  }, [closeAndRestoreFocus])

  const focusItem = (idx: number) => {
    const next = ((idx % items.length) + items.length) % items.length
    setActiveIndex(next)
    itemRefs.current[next]?.focus()
  }

  const menu = (
    <div
      ref={menuRef}
      className="wb-ctxmenu"
      role="menu"
      aria-label={t('fileTree.contextMenuAria')}
      style={{ left: initialPos.left, top: initialPos.top }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault()
          e.stopPropagation()
          closeAndRestoreFocus()
          return
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          e.stopPropagation()
          focusItem(activeIndex + 1)
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          e.stopPropagation()
          focusItem(activeIndex - 1)
          return
        }
        if (e.key === 'Home') {
          e.preventDefault()
          e.stopPropagation()
          focusItem(0)
          return
        }
        if (e.key === 'End') {
          e.preventDefault()
          e.stopPropagation()
          focusItem(items.length - 1)
          return
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          e.stopPropagation()
          const item = items[activeIndex]
          closeAndRestoreFocus()
          item?.onSelect()
        }
      }}
    >
      {items.map((item, idx) => (
        <button
          key={item.id}
          ref={(el) => {
            itemRefs.current[idx] = el
          }}
          type="button"
          role="menuitem"
          className="wb-ctxmenu-item"
          data-menu-action={item.id}
          tabIndex={idx === activeIndex ? 0 : -1}
          onMouseEnter={() => setActiveIndex(idx)}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            closeAndRestoreFocus()
            item.onSelect()
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  )

  return typeof document !== 'undefined' && document.body ? createPortal(menu, document.body) : menu
}
