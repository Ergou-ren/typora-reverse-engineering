// Per-document shared in-memory store for Markdown table column widths and row
// heights (Issue #141, scheme 1A2).
//
// Injected into both main and split hybrid EditorViews via a CM6 Facet so both
// panes share one reactive store without global singletons or React re-renders.
// Standalone EditorViews (e.g. unit tests without MarkdownCard) automatically
// receive an isolated fallback store via a WeakMap.
import { Facet, type EditorState, type Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { blockField } from './field'
import type { TableModel } from './tableModel'
import {
  applyStructuralOpToOverride,
  clampColWidth,
  clampRowHeight,
  extractTableLayouts,
  hasLayoutOverrides,
  headerSignatureAfterStructuralOp,
  mergeReadingStateWithTableLayouts,
  pruneStaleTableKeys,
  rekeyTableLayout,
  sanitizeTableOverride,
  tableHeaderSignature,
  type TableLayoutOverride,
  type TableLayoutsMap,
  type TableStructuralOp,
} from './tableResizeState'

export interface TableLayoutStoreOptions {
  /** Invoked whenever user actions mutate the layout state (triggers debounced
   * ADR 0005 SQLite persistence in `MarkdownCard`). Not fired during initial
   * hydration from persistence. */
  onMutate?: () => void
}

export class TableLayoutStore {
  private layouts: TableLayoutsMap = {}
  private existingReadingState: Record<string, unknown> | null = null
  private listeners = new Set<() => void>()
  private readonly onMutate?: () => void

  constructor(opts?: TableLayoutStoreOptions) {
    this.onMutate = opts?.onMutate
  }

  private notifyDom(): void {
    for (const cb of this.listeners) cb()
  }

  private notifyMutate(): void {
    this.notifyDom()
    this.onMutate?.()
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  get(tableKey: string): TableLayoutOverride | undefined {
    if (!tableKey) return undefined
    return this.layouts[tableKey]
  }

  getAll(): TableLayoutsMap {
    return this.layouts
  }

  hasOverrides(tableKey: string): boolean {
    return hasLayoutOverrides(this.get(tableKey))
  }

  hasAnyOverrides(): boolean {
    for (const ov of Object.values(this.layouts)) {
      if (hasLayoutOverrides(ov)) return true
    }
    return false
  }

  setColWidth(tableKey: string, col: number, px: number): boolean {
    if (!tableKey || col < 0 || !Number.isInteger(col)) return false
    const clamped = clampColWidth(px)
    if (clamped === null) return false
    const prev = this.layouts[tableKey]
    const colKey = String(col)
    if (prev?.cols?.[colKey] === clamped) return false
    this.layouts = {
      ...this.layouts,
      [tableKey]: {
        ...prev,
        cols: { ...prev?.cols, [colKey]: clamped },
      },
    }
    this.notifyMutate()
    return true
  }

  resetColWidth(tableKey: string, col: number): boolean {
    if (!tableKey || col < 0 || !Number.isInteger(col)) return false
    const prev = this.layouts[tableKey]
    const colKey = String(col)
    if (!prev?.cols || prev.cols[colKey] === undefined) return false
    const nextCols = { ...prev.cols }
    delete nextCols[colKey]
    const clean = sanitizeTableOverride({ ...prev, cols: nextCols })
    const next = { ...this.layouts }
    if (clean) next[tableKey] = clean
    else delete next[tableKey]
    this.layouts = next
    this.notifyMutate()
    return true
  }

  setRowHeight(tableKey: string, row: number, px: number): boolean {
    if (!tableKey || row < 0 || !Number.isInteger(row)) return false
    const clamped = clampRowHeight(px)
    if (clamped === null) return false
    const prev = this.layouts[tableKey]
    const rowKey = String(row)
    if (prev?.rows?.[rowKey] === clamped) return false
    this.layouts = {
      ...this.layouts,
      [tableKey]: {
        ...prev,
        rows: { ...prev?.rows, [rowKey]: clamped },
      },
    }
    this.notifyMutate()
    return true
  }

  resetTable(tableKey: string): boolean {
    if (!tableKey || !this.layouts[tableKey]) return false
    const next = { ...this.layouts }
    delete next[tableKey]
    this.layouts = next
    this.notifyMutate()
    return true
  }

  deleteTable(tableKey: string): boolean {
    return this.resetTable(tableKey)
  }

  rekey(oldKey: string, newKey: string): boolean {
    if (!oldKey || !newKey || oldKey === newKey || !this.layouts[oldKey]) return false
    this.layouts = rekeyTableLayout(this.layouts, oldKey, newKey)
    this.notifyMutate()
    return true
  }

  /** Applies a structural row/column index shift and optional header re-key in
   * one atomic mutation (called right before dispatching a structural edit). */
  applyStructuralShift(oldKey: string, newKey: string, op: TableStructuralOp): boolean {
    if (!oldKey) return false
    const prev = this.layouts[oldKey]
    if (!prev) return false
    const shifted = applyStructuralOpToOverride(prev, op)
    const next = { ...this.layouts }
    delete next[oldKey]
    const targetKey = newKey || oldKey
    if (shifted) next[targetKey] = shifted
    this.layouts = next
    this.notifyMutate()
    return true
  }

  /** Resets in-memory state when loading a different document into the card. */
  clearAll(emitMutate = false): void {
    this.layouts = {}
    this.existingReadingState = null
    if (emitMutate) this.notifyMutate()
    else this.notifyDom()
  }

  /** Hydrates layouts asynchronously loaded from ADR 0005 `reading_state`.
   * Preserves any newer local edits made while the async DB read was in flight. */
  hydrateFromPersistence(rawReadingState: unknown): void {
    if (
      typeof rawReadingState === 'object' &&
      rawReadingState !== null &&
      !Array.isArray(rawReadingState)
    ) {
      this.existingReadingState = { ...(rawReadingState as Record<string, unknown>) }
    } else {
      this.existingReadingState = null
    }
    const loaded = extractTableLayouts(rawReadingState)
    if (Object.keys(loaded).length === 0) return
    // Local in-memory overrides win over stale persisted entries for the same key.
    const merged: TableLayoutsMap = { ...loaded, ...this.layouts }
    this.layouts = merged
    this.notifyDom()
  }

  /** Builds the shallow-merged `reading_state` JSON payload to persist via
   * `platform.metadataReadingStateSet`. When `validKeys` is provided, prunes
   * keys that no longer match any table in the document. */
  snapshotForPersistence(validKeys?: ReadonlySet<string>): Record<string, unknown> {
    if (validKeys) {
      this.layouts = pruneStaleTableKeys(this.layouts, validKeys)
    }
    const merged = mergeReadingStateWithTableLayouts(this.existingReadingState, this.layouts)
    this.existingReadingState = merged
    return merged
  }
}

export function createTableLayoutStore(opts?: TableLayoutStoreOptions): TableLayoutStore {
  return new TableLayoutStore(opts)
}

export const tableLayoutStoreFacet = Facet.define<TableLayoutStore | null, TableLayoutStore | null>(
  {
    combine(values) {
      for (let i = values.length - 1; i >= 0; i--) {
        if (values[i]) return values[i]
      }
      return null
    },
  },
)

export function tableLayoutStoreExtension(store: TableLayoutStore): Extension {
  return tableLayoutStoreFacet.of(store)
}

const fallbackStores = new WeakMap<EditorView, TableLayoutStore>()

/** Returns the `TableLayoutStore` bound to `view` (shared across main & split
 * views inside `MarkdownCard`, or an isolated fallback store for standalone
 * `EditorView` instances in tests). */
export function getTableLayoutStore(view: EditorView): TableLayoutStore {
  const fromFacet = view.state.facet(tableLayoutStoreFacet)
  if (fromFacet) return fromFacet
  let fallback = fallbackStores.get(view)
  if (!fallback) {
    fallback = createTableLayoutStore()
    fallbackStores.set(view, fallback)
  }
  return fallback
}

function collectOrderedTableModels(state: EditorState): TableModel[] {
  const layer = state.field(blockField, false)
  if (!layer || layer.blockSet.size === 0) return []
  const models: TableModel[] = []
  const iter = layer.blockSet.iter()
  while (iter.value) {
    if (iter.value.kind === 'table') {
      const m = iter.value.data.model as TableModel | null
      if (m) models.push(m)
    }
    iter.next()
  }
  return models
}

/** Computes the `<sig>#<occ>` tableKey for `model` using the already-parsed
 * table models stored in `blockField` (zero `doc.toString()`, zero re-parse). */
export function tableKeyForModel(state: EditorState, model: TableModel): string {
  const sig = tableHeaderSignature(model)
  const models = collectOrderedTableModels(state)
  let occ = 0
  for (const m of models) {
    if (m.from === model.from) break
    if (m.from < model.from && tableHeaderSignature(m) === sig) occ++
  }
  return `${sig}#${occ}`
}

/** Predicts the `<sig>#<occ>` tableKey that `model` will have immediately after
 * applying `op`, so index shift + re-key runs before CM6 recreates the DOM. */
export function predictedTableKeyAfterOp(
  state: EditorState,
  model: TableModel,
  op: TableStructuralOp,
): string {
  const nextSig = headerSignatureAfterStructuralOp(model, op)
  const models = collectOrderedTableModels(state)
  let occ = 0
  for (const m of models) {
    if (m.from === model.from) break
    if (m.from < model.from && tableHeaderSignature(m) === nextSig) occ++
  }
  return `${nextSig}#${occ}`
}

/** Collects the set of all current table keys in `state` (or `undefined` when
 * `blockField` is not installed, e.g. in pure source mode, so callers skip
 * pruning rather than dropping valid layouts). */
export function allTableKeysInState(state: EditorState): Set<string> | undefined {
  const layer = state.field(blockField, false)
  if (!layer) return undefined
  const counts = new Map<string, number>()
  const keys = new Set<string>()
  const iter = layer.blockSet.iter()
  while (iter.value) {
    if (iter.value.kind === 'table') {
      const m = iter.value.data.model as TableModel | null
      if (m) {
        const sig = tableHeaderSignature(m)
        const occ = counts.get(sig) ?? 0
        counts.set(sig, occ + 1)
        keys.add(`${sig}#${occ}`)
      }
    }
    iter.next()
  }
  return keys
}
