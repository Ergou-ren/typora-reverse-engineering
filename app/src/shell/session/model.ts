// Session model (ADR 0004 §2.8): internal versioned JSON capturing the
// stage split tree, shelf order, focus, per-card file/mode/scroll/selection,
// sidebar state and window geometry. Pure — unit-tested without the shell.
import type { StageNode } from '../stage/splitTree'
import { clampSidebarWidth, SIDEBAR_DEFAULT_WIDTH } from '../sidebarResize'
import {
  extractLegacyAgentEngine,
  isAgentEngineId,
  mapLegacyRailPanelId,
  normalizeDualRailOrder,
  type AgentEngineId,
  type RailPanelId,
} from '../iconRailOrder'
import { normalizeShelfDockState, type ShelfDockState } from '../shelf/shelfModel'
import { normalizeSplitLayout, type SplitLayout } from '../../modules/markdown/splitSync'

export interface SessionCardState {
  kind: string
  path: string
  mode?: 'hybrid' | 'source' | 'split'
  /** Split-pane width/height ratio in `[0.2, 0.8]` for markdown split mode. */
  splitRatio?: number
  /** Relative source/preview pane placement for markdown split mode (Issue #110). */
  splitLayout?: SplitLayout
  /** 1-based line at the top of the viewport when saved (markdown cards). */
  scrollTopLine?: number
  /** Document offset of the selection head when saved (markdown cards). */
  selectionHead?: number
}

export interface SessionWindow {
  x: number
  y: number
  w: number
  h: number
}

export interface Session {
  version: 1
  workspaceRoot: string | null
  sidebar: {
    open: boolean
    panel: RailPanelId
    homeTab: 'files' | 'outline' | 'annotations' | 'backlinks'
    /** Optional expanded sidebar width in px (Issue #138); defaults to 256. */
    width?: number
    /** Optional custom left icon rail order (Issues #322 & #325); kept as `railOrder` for backward compatibility. */
    railOrder?: RailPanelId[]
    /** Optional right icon rail order (Issue #325); empty hides right sidebar. */
    rightRailOrder?: RailPanelId[]
    /** Optional right sidebar open state (Issue #325). */
    rightOpen?: boolean
    /** Optional active right sidebar panel (Issue #325). */
    rightPanel?: RailPanelId | null
    /** Optional expanded right sidebar width in px (Issue #325). */
    rightWidth?: number
    /** Active Agent engine inside the unified `'agent'` sidebar panel (Issue #352). */
    activeAgentEngine?: AgentEngineId
  }
  stage: StageNode | null
  shelf: string[]
  /** Optional shelf dock state (4 edges or floating island, Issue #326); defaults to `'right'`. */
  shelfDock?: ShelfDockState
  focused: string | null
  cards: Record<string, SessionCardState>
  window?: SessionWindow
}

/** Validates parsed JSON against the session shape; null when unusable. */
export function parseSession(text: string): Session | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Record<string, unknown>
  if (s.version !== 1) return null
  if (typeof s.cards !== 'object' || s.cards === null) return null
  const cards: Record<string, SessionCardState> = {}
  for (const [ref, c] of Object.entries(s.cards as Record<string, unknown>)) {
    if (!c || typeof c !== 'object') continue
    const card = c as Record<string, unknown>
    if (typeof card.path !== 'string') continue
    const kind = typeof card.kind === 'string' && card.kind.length > 0 ? card.kind : 'markdown'
    // Local terminal sessions and ephemeral Git diff cards are never resurrected across app restarts.
    if (kind === 'terminal' || kind === 'git-diff') continue
    if (kind === 'markdown') {
      const mode: 'hybrid' | 'source' | 'split' =
        card.mode === 'source' ? 'source' : card.mode === 'split' ? 'split' : 'hybrid'
      const splitRatio =
        typeof card.splitRatio === 'number' && Number.isFinite(card.splitRatio)
          ? Math.min(0.8, Math.max(0.2, card.splitRatio))
          : undefined
      const splitLayout =
        card.splitLayout !== undefined || mode === 'split'
          ? normalizeSplitLayout(card.splitLayout)
          : undefined
      cards[ref] = {
        kind,
        path: card.path,
        mode,
        ...(splitRatio !== undefined ? { splitRatio } : {}),
        ...(splitLayout !== undefined ? { splitLayout } : {}),
        scrollTopLine: typeof card.scrollTopLine === 'number' ? card.scrollTopLine : 1,
        selectionHead: typeof card.selectionHead === 'number' ? card.selectionHead : 0,
      }
    } else {
      cards[ref] = {
        kind,
        path: card.path,
      }
    }
  }
  const sidebar = (s.sidebar ?? {}) as Record<string, unknown>
  const sidebarWidth =
    typeof sidebar.width === 'number' && Number.isFinite(sidebar.width)
      ? clampSidebarWidth(sidebar.width)
      : SIDEBAR_DEFAULT_WIDTH
  const rightSidebarWidth =
    typeof sidebar.rightWidth === 'number' && Number.isFinite(sidebar.rightWidth)
      ? clampSidebarWidth(sidebar.rightWidth)
      : SIDEBAR_DEFAULT_WIDTH
  const rawLeftOrder = sidebar.railOrder ?? sidebar.leftRailOrder
  const rawRightOrder = sidebar.rightRailOrder
  const dualRail = normalizeDualRailOrder(rawLeftOrder, rawRightOrder)
  const mappedLeftPanel = mapLegacyRailPanelId(sidebar.panel)
  const rawLeftPanel: RailPanelId = mappedLeftPanel ?? 'home'
  const leftPanel: RailPanelId =
    dualRail.left.length === 0 || dualRail.left.includes(rawLeftPanel)
      ? rawLeftPanel
      : dualRail.left[0]
  const mappedRightPanel = mapLegacyRailPanelId(sidebar.rightPanel)
  const rightPanel: RailPanelId | null =
    dualRail.right.length === 0
      ? null
      : mappedRightPanel && dualRail.right.includes(mappedRightPanel)
        ? mappedRightPanel
        : dualRail.right[0]
  const rightOpen = dualRail.right.length > 0 && sidebar.rightOpen === true

  // Resolve persisted or migrated `activeAgentEngine` (Issue #352).
  const legacyRightPanelEngine = extractLegacyAgentEngine(sidebar.rightPanel)
  const legacyLeftPanelEngine = extractLegacyAgentEngine(sidebar.panel)
  const legacyRightOrderEngine = Array.isArray(rawRightOrder)
    ? (rawRightOrder.map(extractLegacyAgentEngine).find((e) => e !== null) ?? null)
    : null
  const activeAgentEngine: AgentEngineId = isAgentEngineId(sidebar.activeAgentEngine)
    ? sidebar.activeAgentEngine
    : rightOpen && legacyRightPanelEngine
      ? legacyRightPanelEngine
      : legacyLeftPanelEngine
        ? legacyLeftPanelEngine
        : (legacyRightPanelEngine ?? legacyRightOrderEngine ?? 'antigravity')

  return {
    version: 1,
    workspaceRoot: typeof s.workspaceRoot === 'string' ? s.workspaceRoot : null,
    sidebar: {
      open: dualRail.left.length > 0 && sidebar.open !== false,
      panel: leftPanel,
      homeTab:
        sidebar.homeTab === 'outline'
          ? 'outline'
          : sidebar.homeTab === 'annotations'
            ? 'annotations'
            : sidebar.homeTab === 'backlinks'
              ? 'backlinks'
              : 'files',
      width: sidebarWidth,
      railOrder: dualRail.left,
      rightRailOrder: dualRail.right,
      rightOpen,
      rightPanel,
      rightWidth: rightSidebarWidth,
      activeAgentEngine,
    },
    stage: validateNode(s.stage) ?? null,
    shelf: Array.isArray(s.shelf)
      ? (s.shelf as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    shelfDock: normalizeShelfDockState(s.shelfDock),
    focused: typeof s.focused === 'string' ? s.focused : null,
    cards,
    window: validateWindow(s.window),
  }
}

function validateNode(node: unknown): StageNode | null {
  if (!node || typeof node !== 'object') return null
  const n = node as Record<string, unknown>
  if (n.type === 'leaf' && typeof n.cardId === 'string') {
    return { type: 'leaf', cardId: n.cardId }
  }
  if (n.type === 'split' && typeof n.id === 'string' && (n.dir === 'row' || n.dir === 'column')) {
    const a = validateNode(n.a)
    const b = validateNode(n.b)
    if (!a || !b) return null
    return {
      type: 'split',
      id: n.id,
      dir: n.dir,
      ratio: typeof n.ratio === 'number' ? Math.min(0.8, Math.max(0.2, n.ratio)) : 0.5,
      a,
      b,
    }
  }
  return null
}

function validateWindow(w: unknown): SessionWindow | undefined {
  if (!w || typeof w !== 'object') return undefined
  const r = w as Record<string, unknown>
  if (['x', 'y', 'w', 'h'].every((k) => typeof r[k] === 'number')) {
    return { x: r.x as number, y: r.y as number, w: r.w as number, h: r.h as number }
  }
  return undefined
}

/** Every card ref the tree references, in display order. */
export function treeRefs(node: StageNode | null): string[] {
  if (!node) return []
  if (node.type === 'leaf') return [node.cardId]
  return [...treeRefs(node.a), ...treeRefs(node.b)]
}

/**
 * Rebuilds a tree with refs mapped through `map(ref) → newId | null`.
 * Leaves whose ref maps to null are dropped; a split with one dropped child
 * collapses to the other child (sibling takes the parent's space).
 */
export function remapTree(
  node: StageNode | null,
  map: (ref: string) => string | null,
): StageNode | null {
  if (!node) return null
  if (node.type === 'leaf') {
    const id = map(node.cardId)
    return id ? { type: 'leaf', cardId: id } : null
  }
  const a = remapTree(node.a, map)
  const b = remapTree(node.b, map)
  if (a && b) return { ...node, a, b }
  return a ?? b
}
