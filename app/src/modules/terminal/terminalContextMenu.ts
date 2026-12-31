// Pure-paper Scheme 1 Terminal Context Menu (`.wb-ftmenu`, Issue #339).
// Renders in a Body Portal with viewport edge clamping & auto-flip, element-scoped
// keyboard navigation (ArrowUp/ArrowDown/Home/End/Enter/Space/Escape), and ADR 0002
// Escape interception (zero global window/document keydown listeners).

import { registerKeyInterceptor } from '../../commands/dispatcher'
import { t } from '../../i18n'
import { computeGitMenuPosition } from '../../shell/gitTreeModel'
import { createDomIcon, type DomIconName } from '../../ui/domIcons'

export type TerminalContextMenuAction =
  'copy' | 'paste' | 'insert-markdown' | 'diagnose-selection' | 'diagnose-recent'

export interface TerminalContextMenuOpenOptions {
  x: number
  y: number
  hasSelection: boolean
  canPaste: boolean
  onAction: (action: TerminalContextMenuAction) => void
  onClose?: () => void
}

type MenuEntry =
  | { kind: 'separator' }
  | {
      kind: 'item'
      action: TerminalContextMenuAction
      label: string
      icon: DomIconName
      disabled?: boolean
      accent?: boolean
    }

const ESTIMATED_MENU_WIDTH = 232
const ESTIMATED_MENU_HEIGHT = 188

function viewportSize(): { width: number; height: number } {
  return {
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }
}

export class TerminalContextMenuController {
  private layerEl: HTMLDivElement | null = null
  private menuEl: HTMLDivElement | null = null
  private cleanupFns: Array<() => void> = []
  private onCloseCb: (() => void) | null = null

  isOpen(): boolean {
    return this.layerEl !== null
  }

  open(opts: TerminalContextMenuOpenOptions): void {
    this.close(false)
    this.onCloseCb = opts.onClose ?? null

    const entries: MenuEntry[] = [
      {
        kind: 'item',
        action: 'copy',
        label: t('terminal.menu.copy'),
        icon: 'copy',
        disabled: !opts.hasSelection,
      },
      {
        kind: 'item',
        action: 'paste',
        label: t('terminal.menu.paste'),
        icon: 'clipboard-paste',
        disabled: !opts.canPaste,
      },
      {
        kind: 'item',
        action: 'insert-markdown',
        label: t('terminal.menu.insertMarkdown'),
        icon: 'quote',
        disabled: !opts.hasSelection,
      },
      { kind: 'separator' },
      {
        kind: 'item',
        action: 'diagnose-selection',
        label: t('terminal.menu.sendSelectionToAgent'),
        icon: 'sparkles',
        disabled: !opts.hasSelection,
        accent: opts.hasSelection,
      },
      {
        kind: 'item',
        action: 'diagnose-recent',
        label: t('terminal.menu.diagnoseRecentError'),
        icon: 'sparkles',
        accent: true,
      },
    ]

    const layer = document.createElement('div')
    layer.className = 'wb-ftmenu-layer'

    const menu = document.createElement('div')
    menu.className = 'wb-ftmenu wb-term-ctx-menu'
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', t('terminal.menu.ariaLabel'))
    menu.tabIndex = -1

    const initialPos = computeGitMenuPosition(
      { x: opts.x, y: opts.y },
      { width: ESTIMATED_MENU_WIDTH, height: ESTIMATED_MENU_HEIGHT },
      viewportSize(),
    )
    menu.style.left = `${initialPos.left}px`
    menu.style.top = `${initialPos.top}px`

    const actionableButtons: HTMLButtonElement[] = []
    let activeIdx = -1

    const setActive = (nextIdx: number) => {
      if (actionableButtons.length === 0) return
      const normalized =
        ((nextIdx % actionableButtons.length) + actionableButtons.length) % actionableButtons.length
      activeIdx = normalized
      actionableButtons.forEach((btn, idx) => {
        btn.classList.toggle('is-active', idx === activeIdx)
      })
    }

    for (const entry of entries) {
      if (entry.kind === 'separator') {
        const sep = document.createElement('div')
        sep.className = 'wb-ftmenu-sep'
        sep.setAttribute('role', 'separator')
        menu.appendChild(sep)
        continue
      }

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'wb-ftmenu-item'
      if (entry.disabled) btn.classList.add('is-disabled')
      if (entry.accent && !entry.disabled) btn.classList.add('wb-term-ctx-accent')
      btn.setAttribute('role', 'menuitem')
      btn.dataset.terminalMenuAction = entry.action
      btn.disabled = Boolean(entry.disabled)
      if (entry.disabled) {
        btn.setAttribute('aria-disabled', 'true')
      }

      const iconWrap = document.createElement('span')
      iconWrap.className = 'wb-ftmenu-icon'
      iconWrap.setAttribute('aria-hidden', 'true')
      iconWrap.appendChild(createDomIcon(entry.icon, { size: 14 }))

      const labelSpan = document.createElement('span')
      labelSpan.className = 'wb-ftmenu-label'
      labelSpan.textContent = entry.label

      btn.append(iconWrap, labelSpan)

      // Prevent mousedown from clearing xterm selection before the click executes.
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        e.stopPropagation()
      })

      if (!entry.disabled) {
        const myIndex = actionableButtons.length
        actionableButtons.push(btn)
        btn.addEventListener('mouseenter', () => setActive(myIndex))
        btn.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          this.close(false)
          opts.onAction(entry.action)
        })
      }

      menu.appendChild(btn)
    }

    if (actionableButtons.length > 0) {
      setActive(0)
    }

    menu.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        e.stopPropagation()
        setActive(activeIdx + 1)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        setActive(activeIdx - 1)
        return
      }
      if (e.key === 'Home') {
        e.preventDefault()
        e.stopPropagation()
        setActive(0)
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        e.stopPropagation()
        setActive(actionableButtons.length - 1)
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        const targetBtn = actionableButtons[activeIdx]
        if (targetBtn && !targetBtn.disabled) {
          targetBtn.click()
        }
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.close(true)
      }
    })

    layer.appendChild(menu)
    document.body.appendChild(layer)
    this.layerEl = layer
    this.menuEl = menu

    menu.focus({ preventScroll: true })

    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(() => {
        if (!this.menuEl) return
        const rect = this.menuEl.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) return
        const refined = computeGitMenuPosition(
          { x: opts.x, y: opts.y },
          { width: rect.width, height: rect.height },
          viewportSize(),
        )
        this.menuEl.style.left = `${refined.left}px`
        this.menuEl.style.top = `${refined.top}px`
      })
      this.cleanupFns.push(() => cancelAnimationFrame(raf))
    }

    const onPointerDown = (e: MouseEvent) => {
      const node = e.target as Node | null
      if (node && this.menuEl?.contains(node)) return
      this.close(true)
    }
    const onWindowBlur = () => this.close(true)
    const onScroll = (e: Event) => {
      const node = e.target as Node | null
      if (node && this.menuEl?.contains(node)) return
      this.close(true)
    }
    const unregEsc = registerKeyInterceptor((ev) => {
      if (ev.key !== 'Escape') return false
      this.close(true)
      return true
    })

    document.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('blur', onWindowBlur)
    document.addEventListener('scroll', onScroll, true)

    this.cleanupFns.push(() => {
      unregEsc()
      document.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('blur', onWindowBlur)
      document.removeEventListener('scroll', onScroll, true)
    })
  }

  close(notifyClosed = false): void {
    const fns = this.cleanupFns.splice(0, this.cleanupFns.length)
    for (const fn of fns) fn()
    this.layerEl?.remove()
    this.layerEl = null
    this.menuEl = null
    const cb = this.onCloseCb
    this.onCloseCb = null
    if (notifyClosed) cb?.()
  }
}
