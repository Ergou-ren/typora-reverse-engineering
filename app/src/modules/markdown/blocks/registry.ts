// Block-layer kind registry (ADR 0008 §2.1). Each block kind is a small
// isolated module registering a renderer here; adding tables or mermaid
// later means adding one file and one entry. Widgets read only their own
// source range, write back only through transactions, and call
// view.requestMeasure() after async rendering changes their height.
import type { EditorState } from '@codemirror/state'
import type { WidgetType } from '@codemirror/view'

export interface Block {
  kind: string
  /** Exact syntax node range in the document. */
  from: number
  to: number
  /** Line-aligned range used for replacement decorations. */
  lineFrom: number
  lineTo: number
  /** Renderer-specific cached data (e.g. extracted TeX source). */
  data: Record<string, unknown>
}

export interface BlockRenderer {
  kind: string
  /** Syntax node name matched at top level (direct child of Document). */
  nodeName: string
  /**
   * Additional predicate for node names shared with non-block constructs
   * (e.g. FencedCode — only info string `mermaid` becomes a block). When
   * absent every node with this name matches.
   */
  match?(state: EditorState, from: number, to: number): boolean
  /** Extract renderer data from the node's source text. */
  extract(state: EditorState, from: number, to: number): Record<string, unknown>
  /** Where the caret lands when the rendered widget is clicked. */
  contentStart(state: EditorState, block: Block): number
  /** Rendered replacement widget for the hidden state. */
  render(state: EditorState, block: Block): WidgetType
  /** Live-preview widget appended after the block while revealed, or null. */
  preview?(state: EditorState, block: Block): WidgetType | null
  /**
   * Per-kind reveal policy override. Default: any eligible selection range
   * touching [from, to] inclusively reveals. Tables override this — an
   * empty caret never reveals; only a non-empty range inside does.
   */
  reveal?(sel: readonly { from: number; to: number; empty?: boolean }[], block: Block): boolean
  /**
   * Keyboard entry hook: when an arrow motion would cross the replaced
   * block, the entry keymap calls this instead of placing the caret at the
   * block edge. Tables use it to focus a grid cell. Return true when handled.
   */
  enter?(view: unknown, block: Block, direction: 'down' | 'up' | 'left' | 'right'): boolean
}

const renderers = new Map<string, BlockRenderer>()
const nodeNameIndex = new Map<string, BlockRenderer>()

export function registerBlockRenderer(r: BlockRenderer): void {
  renderers.set(r.kind, r)
  nodeNameIndex.set(r.nodeName, r)
}

export function rendererForNode(nodeName: string): BlockRenderer | undefined {
  return nodeNameIndex.get(nodeName)
}

export function rendererForKind(kind: string): BlockRenderer | undefined {
  return renderers.get(kind)
}
