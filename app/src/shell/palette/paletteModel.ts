// Command palette model (§7.1): pure reducer building grouped item lists,
// filtering with the fuzzy scorer, and tracking selection. No React — unit
// tested directly; Palette.tsx is a thin renderer.
import { fuzzyFilter, fuzzyScore } from './fuzzy'
import type { Command } from '../../commands/types'
import { commandTitle } from '../../commands/registry'
import type { SshTargetInput } from '../../platform/types'

export type PaletteGroup = 'shelf' | 'files' | 'create' | 'remote' | 'panels' | 'view' | 'commands'

export interface PaletteItem {
  id: string
  group: PaletteGroup
  title: string
  /** Secondary text: relPath for files, shortcut hint for commands. */
  detail?: string
  /** Visual card/icon kind for color-coded icon rendering (Issue #286). */
  iconKind?: string
  /** Optional status micro-dot (dirty unsaved card or active SSH host). */
  statusDot?: 'dirty' | 'running' | null
  /** True when `detail` is a keyboard shortcut rather than a file path. */
  isShortcut?: boolean
  /** Match targets beyond the title. */
  keywords: string[]
  /** What happens on Enter. */
  action: PaletteAction
}

export interface PaletteHighlightSegment {
  text: string
  hit: boolean
}

/** Infers visual card kind from a filename for color-coded palette icons. */
export function inferPaletteFileIconKind(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.epub')) return 'epub'
  if (
    lower.endsWith('.csv') ||
    lower.endsWith('.xlsx') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.ods')
  ) {
    return 'table'
  }
  if (lower.endsWith('.excalidraw')) return 'drawing'
  if (lower.endsWith('.mindmap')) return 'mindmap'
  return 'markdown'
}

/** Splits `title` into matched and unmatched segments for pure-React highlighting. */
export function highlightPaletteTitle(title: string, query: string): PaletteHighlightSegment[] {
  const trimmed = query.trim()
  if (!trimmed || !title) return [{ text: title, hit: false }]
  const { score, indices } = fuzzyScore(trimmed, title)
  if (score < 0 || indices.length === 0) return [{ text: title, hit: false }]
  const hitSet = new Set(indices)
  const segments: PaletteHighlightSegment[] = []
  let current = ''
  let currentHit = hitSet.has(0)
  for (let i = 0; i < title.length; i++) {
    const hit = hitSet.has(i)
    if (hit !== currentHit) {
      if (current) segments.push({ text: current, hit: currentHit })
      current = title[i]
      currentHit = hit
    } else {
      current += title[i]
    }
  }
  if (current) segments.push({ text: current, hit: currentHit })
  return segments
}

export type PaletteAction =
  | { kind: 'command'; commandId: string }
  | { kind: 'openFile'; path: string; mode: 'split' | 'replace' }
  | { kind: 'swapIn'; cardId: string }
  | { kind: 'connectSsh'; target: SshTargetInput; mode: 'split' | 'replace' }

export interface PaletteState {
  query: string
  /** Flat filtered list in display order (groups concatenated). */
  items: PaletteItem[]
  selected: number
}

export const GROUP_ORDER: PaletteGroup[] = [
  'shelf',
  'files',
  'create',
  'remote',
  'panels',
  'view',
  'commands',
]

export const GROUP_TITLES: Record<PaletteGroup, string> = {
  shelf: 'Shelf',
  files: 'Files',
  create: 'Create',
  remote: 'Remote',
  panels: 'Panels',
  view: 'View',
  commands: 'Commands',
}

/** Filters items by query and orders them: group order first, score within. */
export function filterPaletteItems(query: string, items: PaletteItem[]): PaletteItem[] {
  if (!query.trim()) {
    return GROUP_ORDER.flatMap((g) => items.filter((i) => i.group === g))
  }
  const out: PaletteItem[] = []
  for (const group of GROUP_ORDER) {
    const inGroup = items.filter((i) => i.group === group)
    const scored = fuzzyFilter(query, inGroup, (i) => [i.title, ...i.keywords, i.detail])
    out.push(...scored.map((s) => s.item))
  }
  return out
}

export function paletteReducer(
  state: PaletteState,
  action:
    | { type: 'query'; query: string }
    | { type: 'move'; delta: number }
    | { type: 'reset'; items: PaletteItem[] },
): PaletteState {
  switch (action.type) {
    case 'reset': {
      const items = filterPaletteItems('', action.items)
      return { query: '', items, selected: items.length ? 0 : -1 }
    }
    case 'query':
      // Filtering needs the full source list, so Palette.tsx refilters and
      // dispatches 'reset'-shaped states; selection math lives here only.
      return state
    case 'move': {
      if (state.items.length === 0) return { ...state, selected: -1 }
      const n = state.items.length
      const next = (((state.selected + action.delta) % n) + n) % n
      return { ...state, selected: next }
    }
  }
}

/** Build command items for palette-visible registered commands. */
export function commandItems(
  commands: Command[],
  shortcutFor: (commandId: string) => string | null,
): PaletteItem[] {
  return commands
    .filter((c) => c.palette)
    .map((c) => ({
      id: `cmd:${c.id}`,
      group: 'commands' as const,
      title: commandTitle(c),
      detail: shortcutFor(c.id) ?? undefined,
      iconKind: 'command',
      isShortcut: true,
      keywords: c.keywords ?? [],
      action: { kind: 'command' as const, commandId: c.id },
    }))
}

export function fileItems(files: { path: string; relPath: string; name: string }[]): PaletteItem[] {
  return files.map((f) => ({
    id: `file:${f.path}`,
    group: 'files' as const,
    title: f.name,
    detail: f.relPath,
    iconKind: inferPaletteFileIconKind(f.name),
    keywords: [f.relPath],
    action: { kind: 'openFile' as const, path: f.path, mode: 'split' as const },
  }))
}
