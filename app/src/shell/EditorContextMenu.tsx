// Scheme 1 Pure-Paper Markdown Editor Context Menu (Issue #336, Touchpoint ①).
// Keeps the writing canvas 100% quiet on text selection — no floating selection bar.
// Right-clicking Markdown text opens a Body Portal `.wb-ftmenu` menu with basic editing
// actions (Cut / Copy / Paste / Select All via CM6 transactions preserving ⌘Z undo),
// one-click direct handoff to Antigravity or Codex with exact `@path · Lstart–Lend` context,
// and a cascading `Ask Agent ▸` preset submenu (Polish / Verify Source / Explain).
// Strictly yields to image resize context menus (`.wb-image-frame` / `<img>` / defaultPrevented)
// and uses ADR 0002 `registerKeyInterceptor` + element-scoped keyboard navigation.

import type { EditorView } from '@codemirror/view'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { registerKeyInterceptor } from '../commands/dispatcher'
import { t } from '../i18n'
import { platform as defaultPlatform } from '../platform'
import type { Platform } from '../platform/types'
import {
  AntigravityBadgeIcon,
  BookOpen,
  ChevronRight,
  ClipboardPaste,
  Copy,
  FileSearch,
  Icon,
  Pencil,
  Scissors,
  Sparkles,
  TextSelect,
  Wand2,
} from '../ui/Icon'
import {
  formatAttachmentLocationLabel,
  formatLineRangeBadge,
  promptForSelectionPreset,
  sendToAgent,
  type AgentContextAttachment,
  type AgentSelectionPreset,
} from './agentHandoff'
import type { CardManager } from './cardManager'
import { computeSubmenuPosition } from './fileTreeActions'
import { computeGitMenuPosition } from './gitTreeModel'
import { isMarkdownCard } from './markdownGuard'
import type { CardInstance } from './types'
import { getUi, notifyInfo } from './uiStore'

const MAX_SELECTION_EXCERPT = 4000
const ESTIMATED_MENU_WIDTH = 248
const ESTIMATED_MENU_HEIGHT = 248
const ESTIMATED_SUBMENU_WIDTH = 184
const ESTIMATED_SUBMENU_HEIGHT = 104

interface EditorMenuSnapshot {
  card: CardInstance
  x: number
  y: number
  editor: EditorView
  selFrom: number
  selTo: number
  selectedText: string
  hasSelection: boolean
  readOnly: boolean
  attachment: AgentContextAttachment
  lineBadge: string | null
  locationLabel: string
}

type PrimaryAction =
  | { type: 'cut' }
  | { type: 'copy' }
  | { type: 'paste' }
  | { type: 'select-all' }
  | { type: 'send-agent'; target: 'antigravity' | 'codex' }

type PrimaryEntry =
  | { kind: 'separator'; id: string }
  | {
      kind: 'submenu'
      id: 'agent-presets'
      label: string
      icon: ReactNode
    }
  | {
      kind: 'item'
      id: string
      label: string
      icon: ReactNode
      badge?: string | null
      title?: string
      disabled?: boolean
      action: PrimaryAction
    }

interface PresetSubmenuEntry {
  id: string
  preset: Exclude<AgentSelectionPreset, 'ask'>
  label: string
  icon: ReactNode
}

function viewport() {
  return {
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }
}

function shouldYieldContextMenu(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null
  if (!el) return false
  if (el.tagName === 'IMG') return true
  if (el.closest('.wb-image-frame, .wb-imgframe, .wb-imgresize-menu, .wb-fence-lang-menu')) {
    return true
  }
  return false
}

function extractContextFromEditor(
  card: CardInstance,
  editor: EditorView,
  workspaceRoot: string | null,
): Omit<EditorMenuSnapshot, 'card' | 'x' | 'y' | 'editor'> {
  const doc = editor.state.doc
  const sel = editor.state.selection.main
  const absPath = card.path()
  const label = card.title() || 'untitled.md'

  let relPath: string | null = null
  if (absPath && workspaceRoot) {
    const normRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
    const normFile = absPath.replace(/\\/g, '/')
    if (normRoot && normFile.startsWith(`${normRoot}/`)) {
      relPath = normFile.slice(normRoot.length + 1)
    }
  }

  const hasSelection = sel.from !== sel.to
  const selectedText = hasSelection ? editor.state.sliceDoc(sel.from, sel.to) : ''

  let attachment: AgentContextAttachment
  if (hasSelection && selectedText.trim().length > 0) {
    const startLine = doc.lineAt(sel.from).number
    const endPos = sel.to > sel.from ? sel.to - 1 : sel.to
    const endLine = Math.max(startLine, doc.lineAt(endPos).number)
    const excerpt =
      selectedText.length > MAX_SELECTION_EXCERPT
        ? selectedText.slice(0, MAX_SELECTION_EXCERPT)
        : selectedText
    attachment = {
      kind: 'selection',
      relPath,
      absPath,
      startLine,
      endLine,
      excerpt,
      label,
    }
  } else {
    const cursorLine = doc.lineAt(sel.head).number
    attachment = {
      kind: 'file',
      relPath,
      absPath,
      startLine: cursorLine,
      endLine: cursorLine,
      excerpt: null,
      label,
    }
  }

  const lineBadge = formatLineRangeBadge(attachment.startLine, attachment.endLine)
  const locationLabel = formatAttachmentLocationLabel(attachment, workspaceRoot)
  return {
    selFrom: sel.from,
    selTo: sel.to,
    selectedText,
    hasSelection,
    readOnly: editor.state.readOnly,
    attachment,
    lineBadge,
    locationLabel,
  }
}

async function writeClipboard(text: string, plat: Platform): Promise<boolean> {
  if (plat.writeClipboardText) {
    const ok = await plat.writeClipboardText(text)
    if (ok) return true
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Clipboard write unavailable or denied.
  }
  return false
}

async function readClipboard(plat: Platform): Promise<string | null> {
  if (plat.readClipboardText) {
    const text = await plat.readClipboardText()
    if (text !== null) return text
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      return await navigator.clipboard.readText()
    }
  } catch {
    // Clipboard read unavailable or denied.
  }
  return null
}

function EditorContextMenuPopup(props: {
  snapshot: EditorMenuSnapshot
  platform: Platform
  onClose: () => void
}) {
  const { snapshot, platform: plat, onClose } = props
  const menuRef = useRef<HTMLDivElement | null>(null)
  const submenuRef = useRef<HTMLDivElement | null>(null)
  const subTriggerRef = useRef<HTMLButtonElement | null>(null)

  const [submenuOpen, setSubmenuOpen] = useState(false)
  const submenuOpenRef = useRef(false)
  const setSubmenu = useCallback((open: boolean) => {
    submenuOpenRef.current = open
    setSubmenuOpen(open)
  }, [])

  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>(() => {
    const p = computeGitMenuPosition(
      { x: snapshot.x, y: snapshot.y },
      { width: ESTIMATED_MENU_WIDTH, height: ESTIMATED_MENU_HEIGHT },
      viewport(),
    )
    return { left: p.left, top: p.top }
  })
  const [subPos, setSubPos] = useState<{ left: number; top: number }>({
    left: snapshot.x + ESTIMATED_MENU_WIDTH - 4,
    top: snapshot.y,
  })

  const primaryEntries = useMemo<PrimaryEntry[]>(
    () => [
      {
        kind: 'item',
        id: 'cut',
        label: t('editor.menu.cut'),
        icon: <Icon icon={Scissors} size={14} />,
        disabled: !snapshot.hasSelection || snapshot.readOnly,
        action: { type: 'cut' },
      },
      {
        kind: 'item',
        id: 'copy',
        label: t('editor.menu.copy'),
        icon: <Icon icon={Copy} size={14} />,
        disabled: !snapshot.hasSelection,
        action: { type: 'copy' },
      },
      {
        kind: 'item',
        id: 'paste',
        label: t('editor.menu.paste'),
        icon: <Icon icon={ClipboardPaste} size={14} />,
        disabled: snapshot.readOnly,
        action: { type: 'paste' },
      },
      {
        kind: 'item',
        id: 'select-all',
        label: t('editor.menu.selectAll'),
        icon: <Icon icon={TextSelect} size={14} />,
        action: { type: 'select-all' },
      },
      { kind: 'separator', id: 'sep-agent' },
      {
        kind: 'item',
        id: 'send-antigravity',
        label: t('editor.menu.sendToAntigravity'),
        icon: <AntigravityBadgeIcon size={14} />,
        badge: snapshot.lineBadge,
        title: `${t('editor.menu.sendToAntigravity')} (${snapshot.locationLabel})`,
        action: { type: 'send-agent', target: 'antigravity' },
      },
      {
        kind: 'item',
        id: 'send-codex',
        label: t('editor.menu.sendToCodex'),
        icon: <Icon icon={Sparkles} size={14} />,
        badge: snapshot.lineBadge,
        title: `${t('editor.menu.sendToCodex')} (${snapshot.locationLabel})`,
        action: { type: 'send-agent', target: 'codex' },
      },
      {
        kind: 'submenu',
        id: 'agent-presets',
        label: t('editor.menu.askAgentSubmenu'),
        icon: <Icon icon={Wand2} size={14} />,
      },
    ],
    [snapshot.hasSelection, snapshot.lineBadge, snapshot.locationLabel, snapshot.readOnly],
  )

  const submenuEntries = useMemo<PresetSubmenuEntry[]>(
    () => [
      {
        id: 'preset-polish',
        preset: 'polish',
        label: t('editor.menu.presetPolish'),
        icon: <Icon icon={Pencil} size={14} />,
      },
      {
        id: 'preset-verify',
        preset: 'verify',
        label: t('editor.menu.presetVerify'),
        icon: <Icon icon={FileSearch} size={14} />,
      },
      {
        id: 'preset-explain',
        preset: 'explain',
        label: t('editor.menu.presetExplain'),
        icon: <Icon icon={BookOpen} size={14} />,
      },
    ],
    [],
  )

  const actionablePrimary = useMemo(
    () =>
      primaryEntries
        .map((entry, idx) => ({ entry, idx }))
        .filter(
          ({ entry }) => entry.kind === 'submenu' || (entry.kind === 'item' && !entry.disabled),
        ),
    [primaryEntries],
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

  // Focus menu on mount & refine clamped/flipped position from measured bounding rect.
  useEffect(() => {
    menuRef.current?.focus({ preventScroll: true })
    const raf = requestAnimationFrame(() => {
      const rect = menuRef.current?.getBoundingClientRect()
      if (!rect || rect.width === 0 || rect.height === 0) return
      const next = computeGitMenuPosition(
        { x: snapshot.x, y: snapshot.y },
        { width: rect.width, height: rect.height },
        viewport(),
      )
      setMenuPos({ left: next.left, top: next.top })
    })
    return () => cancelAnimationFrame(raf)
  }, [snapshot.x, snapshot.y])

  // Position cascading submenu beside trigger (auto-flipping left near right edge).
  useEffect(() => {
    if (!submenuOpen) return
    const raf = requestAnimationFrame(() => {
      const triggerRect = subTriggerRef.current?.getBoundingClientRect()
      const subRect = submenuRef.current?.getBoundingClientRect()
      if (!triggerRect) return
      const size =
        subRect && subRect.width > 0 && subRect.height > 0
          ? { width: subRect.width, height: subRect.height }
          : { width: ESTIMATED_SUBMENU_WIDTH, height: ESTIMATED_SUBMENU_HEIGHT }
      const next = computeSubmenuPosition(triggerRect, size, viewport())
      setSubPos({ left: next.left, top: next.top })
    })
    return () => cancelAnimationFrame(raf)
  }, [submenuOpen, menuPos])

  // Dismiss on outside mousedown, window blur, external scroll, or ADR 0002 Escape.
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
        setSubmenu(false)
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
  }, [onClose, setSubmenu])

  const openSubmenuAndPosition = () => {
    const triggerRect = subTriggerRef.current?.getBoundingClientRect()
    if (triggerRect) {
      const next = computeSubmenuPosition(
        triggerRect,
        { width: ESTIMATED_SUBMENU_WIDTH, height: ESTIMATED_SUBMENU_HEIGHT },
        viewport(),
      )
      setSubPos({ left: next.left, top: next.top })
    }
    setSubmenu(true)
  }

  const runPrimaryAction = async (action: PrimaryAction) => {
    const { editor, selFrom, selTo, selectedText, attachment } = snapshot
    onClose()

    if (action.type === 'copy') {
      const ok = await writeClipboard(selectedText, plat)
      if (!ok) notifyInfo(t('editor.menu.clipboardUnavailable'))
      editor.focus?.()
      return
    }

    if (action.type === 'cut') {
      if (editor.state.readOnly || selFrom === selTo) return
      const ok = await writeClipboard(selectedText, plat)
      if (!ok) notifyInfo(t('editor.menu.clipboardUnavailable'))
      editor.dispatch({
        changes: { from: selFrom, to: selTo, insert: '' },
        selection: { anchor: selFrom },
        userEvent: 'delete.cut',
      })
      editor.focus?.()
      return
    }

    if (action.type === 'paste') {
      if (editor.state.readOnly) return
      const text = await readClipboard(plat)
      if (text === null) {
        notifyInfo(t('editor.menu.clipboardUnavailable'))
        editor.focus?.()
        return
      }
      if (text.length > 0) {
        const curSel = editor.state.selection.main
        const from = curSel ? curSel.from : selFrom
        const to = curSel ? curSel.to : selTo
        editor.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
          userEvent: 'input.paste',
        })
      }
      editor.focus?.()
      return
    }

    if (action.type === 'select-all') {
      editor.dispatch({
        selection: { anchor: 0, head: editor.state.doc.length },
        userEvent: 'select',
      })
      editor.focus?.()
      return
    }

    await sendToAgent(
      {
        target: action.target,
        contexts: [attachment],
        autoSend: false,
        source: `editor-context-menu:${action.target}`,
      },
      plat,
    )
  }

  const runPresetAction = async (preset: Exclude<AgentSelectionPreset, 'ask'>) => {
    const { attachment } = snapshot
    onClose()
    await sendToAgent(
      {
        contexts: [attachment],
        prompt: promptForSelectionPreset(preset),
        autoSend: true,
        source: `editor-context-menu:${preset}`,
      },
      plat,
    )
  }

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (submenuOpenRef.current) {
        setSubmenu(false)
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
        setSubmenu(false)
        menuRef.current?.focus({ preventScroll: true })
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        const delta = e.key === 'ArrowDown' ? 1 : -1
        const next =
          (subActiveIndexRef.current + delta + submenuEntries.length) % submenuEntries.length
        updateSubActiveIndex(next)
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
        updateSubActiveIndex(submenuEntries.length - 1)
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        const chosen = submenuEntries[subActiveIndexRef.current]
        if (chosen) void runPresetAction(chosen.preset)
        return
      }
      return
    }

    if (actionablePrimary.length === 0) return

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const delta = e.key === 'ArrowDown' ? 1 : -1
      const next =
        (activeIndexRef.current + delta + actionablePrimary.length) % actionablePrimary.length
      updateActiveIndex(next)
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
      updateActiveIndex(actionablePrimary.length - 1)
      return
    }

    const current = actionablePrimary[activeIndexRef.current]?.entry
    if (!current) return

    if (e.key === 'ArrowRight' && current.kind === 'submenu') {
      e.preventDefault()
      e.stopPropagation()
      updateSubActiveIndex(0)
      openSubmenuAndPosition()
      return
    }

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      if (current.kind === 'submenu') {
        updateSubActiveIndex(0)
        openSubmenuAndPosition()
      } else if (current.kind === 'item' && !current.disabled) {
        void runPrimaryAction(current.action)
      }
    }
  }

  const portalTarget = typeof document !== 'undefined' ? document.body : null
  if (!portalTarget) return null

  const activePrimaryEntry = actionablePrimary[activeIndex]?.entry ?? null

  return createPortal(
    <div
      className="wb-ftmenu-layer"
      data-testid="editor-context-menu-layer"
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={menuRef}
        className="wb-ftmenu wb-editor-ctx-menu"
        role="menu"
        aria-label={t('editor.menu.ariaLabel')}
        data-testid="editor-context-menu"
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
                data-menu-action={entry.id}
                className={`wb-ftmenu-item wb-ftmenu-item-sub${isActive ? ' is-active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => {
                  if (actionablePos >= 0) updateActiveIndex(actionablePos)
                  openSubmenuAndPosition()
                }}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (submenuOpen) setSubmenu(false)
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

          const isActive = !entry.disabled && activePrimaryEntry?.id === entry.id && !submenuOpen
          const actionablePos = actionablePrimary.findIndex((a) => a.entry.id === entry.id)
          return (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              title={entry.title}
              data-menu-action={entry.id}
              className={[
                'wb-ftmenu-item',
                isActive ? ' is-active' : '',
                entry.disabled ? ' is-disabled' : '',
              ].join('')}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => {
                setSubmenu(false)
                if (actionablePos >= 0) updateActiveIndex(actionablePos)
              }}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (!entry.disabled) void runPrimaryAction(entry.action)
              }}
            >
              <span className="wb-ftmenu-icon" aria-hidden="true">
                {entry.icon}
              </span>
              <span className="wb-ftmenu-label">{entry.label}</span>
              {entry.badge && <span className="wb-ftmenu-ext">{entry.badge}</span>}
            </button>
          )
        })}
      </div>

      {submenuOpen && (
        <div
          ref={submenuRef}
          className="wb-ftmenu wb-ftmenu-sub wb-editor-ctx-sub"
          role="menu"
          aria-label={t('editor.menu.askAgentSubmenu')}
          data-testid="editor-context-submenu"
          style={{ left: `${subPos.left}px`, top: `${subPos.top}px` }}
        >
          {submenuEntries.map((sub, idx) => {
            const isSubActive = idx === subActiveIndex
            return (
              <button
                key={sub.id}
                type="button"
                role="menuitem"
                data-menu-action={sub.id}
                className={`wb-ftmenu-item${isSubActive ? ' is-active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => updateSubActiveIndex(idx)}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  void runPresetAction(sub.preset)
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

export function EditorContextMenu(props: { manager: CardManager; platform?: Platform }) {
  const { manager } = props
  const plat = props.platform ?? defaultPlatform
  const [snapshot, setSnapshot] = useState<EditorMenuSnapshot | null>(null)

  const focusedCard = useSyncExternalStore(
    (cb) => manager.onChange(cb),
    () => manager.focused,
  )
  const previewView =
    focusedCard && isMarkdownCard(focusedCard) ? (focusedCard.previewView ?? null) : null

  const closeMenu = useCallback(() => {
    setSnapshot(null)
  }, [])

  // Listen to `contextmenu` strictly on the focused Markdown card editor DOMs.
  useEffect(() => {
    if (!focusedCard || !isMarkdownCard(focusedCard)) return
    const card = focusedCard
    const entries: Array<{ dom: HTMLElement; editor: EditorView }> = [
      { dom: card.view.dom, editor: card.view },
    ]
    if (previewView && previewView !== card.view) {
      entries.push({ dom: previewView.dom, editor: previewView })
    }

    const cleanups: Array<() => void> = []
    for (const { dom, editor } of entries) {
      const onContextMenu = (e: MouseEvent) => {
        if (e.defaultPrevented || shouldYieldContextMenu(e.target)) return
        if (manager.focused !== card) return
        e.preventDefault()
        const ctx = extractContextFromEditor(card, editor, getUi().workspaceRoot)
        setSnapshot({
          card,
          x: e.clientX,
          y: e.clientY,
          editor,
          ...ctx,
        })
      }
      dom.addEventListener('contextmenu', onContextMenu)
      cleanups.push(() => dom.removeEventListener('contextmenu', onContextMenu))
    }

    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }, [focusedCard, previewView, manager])

  if (!snapshot || !focusedCard || snapshot.card !== focusedCard || !isMarkdownCard(focusedCard)) {
    return null
  }

  return (
    <EditorContextMenuPopup
      key={`${snapshot.x}:${snapshot.y}:${snapshot.selFrom}:${snapshot.selTo}`}
      snapshot={snapshot}
      platform={plat}
      onClose={closeMenu}
    />
  )
}
