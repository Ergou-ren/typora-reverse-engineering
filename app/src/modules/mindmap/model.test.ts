// Unit tests for pure `.mindmap` v1 schema, validation, immutable tree ops,
// cycle-proof reparenting, and bounded undo/redo history (ADR 0021, Issue #208).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  addChild,
  addSibling,
  canRedo,
  canUndo,
  countNodes,
  createDefaultMindMapDocument,
  createHistory,
  deleteNode,
  documentContentSignature,
  expandAncestors,
  findNode,
  MINDMAP_MAX_DEPTH,
  parseMindMapDocument,
  pushHistory,
  redoHistory,
  reparentNode,
  serializeMindMapDocument,
  setLayout,
  toggleCollapse,
  undoHistory,
  updateText,
  type MindMapDocument,
} from './model'

describe('mindmap schema v1 parsing & serialization', () => {
  it('round-trips a valid version 1 document with layout, collapsed state, notes, and viewport', () => {
    const sample: MindMapDocument = {
      version: 1,
      layout: 'balanced',
      viewport: { x: 120.5, y: -40.25, zoom: 1.25 },
      root: {
        id: 'root',
        text: 'Pica Architecture',
        children: [
          {
            id: 'n-1',
            text: 'Core Engine',
            collapsed: true,
            note: 'Zero dependencies',
            children: [{ id: 'n-2', text: 'Layout', children: [] }],
          },
          { id: 'n-3', text: 'UI Shell', children: [] },
        ],
      },
    }

    const serialized = serializeMindMapDocument(sample, { includeViewport: true })
    const parsed = parseMindMapDocument(serialized)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.doc.version).toBe(1)
    expect(parsed.doc.layout).toBe('balanced')
    expect(parsed.doc.viewport).toEqual({ x: 120.5, y: -40.25, zoom: 1.25 })
    expect(parsed.doc.root.children).toHaveLength(2)
    expect(parsed.doc.root.children[0].collapsed).toBe(true)
    expect(parsed.doc.root.children[0].note).toBe('Zero dependencies')
    expect(countNodes(parsed.doc.root)).toBe(4)
  })

  it('rejects malformed JSON, wrong version, missing root, and non-array children', () => {
    expect(parseMindMapDocument('').ok).toBe(false)
    expect(parseMindMapDocument('{broken json').ok).toBe(false)
    expect(parseMindMapDocument('[]').ok).toBe(false)
    expect(
      parseMindMapDocument(
        JSON.stringify({ version: 2, root: { id: 'r', text: 'x', children: [] } }),
      ).ok,
    ).toBe(false)
    expect(parseMindMapDocument(JSON.stringify({ version: 1 })).ok).toBe(false)
    expect(
      parseMindMapDocument(
        JSON.stringify({ version: 1, root: { id: 'root', text: 'x', children: 'nope' } }),
      ).ok,
    ).toBe(false)
    expect(
      parseMindMapDocument(
        JSON.stringify({ version: 1, root: { id: 'root', text: 42, children: [] } }),
      ).ok,
    ).toBe(false)
  })

  it('deduplicates missing or repeated node IDs and normalizes unknown layout to right', () => {
    const raw = JSON.stringify({
      version: 1,
      layout: 'radial-unsupported',
      root: {
        id: 'dup',
        text: 'Root',
        children: [
          { id: 'dup', text: 'Child A', children: [] },
          { id: '', text: 'Child B', collapsed: true, children: [] },
        ],
      },
    })
    const parsed = parseMindMapDocument(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.doc.layout).toBe('right')
    const ids = [parsed.doc.root.id, parsed.doc.root.children[0].id, parsed.doc.root.children[1].id]
    expect(new Set(ids).size).toBe(3)
    // Leaf nodes cannot stay collapsed
    expect(parsed.doc.root.children[1].collapsed).toBeUndefined()
  })

  it('rejects trees exceeding the maximum depth guard', () => {
    let deep: Record<string, unknown> = { id: 'leaf', text: 'Leaf', children: [] }
    for (let i = 0; i <= MINDMAP_MAX_DEPTH + 1; i++) {
      deep = { id: `d-${i}`, text: `Level ${i}`, children: [deep] }
    }
    const res = parseMindMapDocument(JSON.stringify({ version: 1, root: deep }))
    expect(res.ok).toBe(false)
  })
})

describe('mindmap immutable tree operations & cycle guards', () => {
  it('supports addChild, addSibling (incl. root fallback), updateText, toggleCollapse, expandAncestors, and deleteNode', () => {
    let doc = createDefaultMindMapDocument('Root')

    // Root addSibling degrades to addChild
    const r1 = addSibling(doc, 'root', 'Branch 1', 'b1')
    expect(r1.changed).toBe(true)
    expect(r1.selectedId).toBe('b1')
    doc = r1.doc

    // Sibling after b1
    const r2 = addSibling(doc, 'b1', 'Branch 2', 'b2')
    expect(r2.changed).toBe(true)
    expect(r2.doc.root.children.map((c) => c.id)).toEqual(['b1', 'b2'])
    doc = r2.doc

    // Child under b1
    const r3 = addChild(doc, 'b1', 'Leaf 1.1', 'l1')
    expect(r3.changed).toBe(true)
    doc = r3.doc

    // Update text
    const r4 = updateText(doc, 'l1', 'Renamed Leaf')
    expect(r4.changed).toBe(true)
    expect(findNode(r4.doc.root, 'l1')?.text).toBe('Renamed Leaf')
    doc = r4.doc

    // Collapse b1, then expandAncestors for l1
    const r5 = toggleCollapse(doc, 'b1')
    expect(r5.changed).toBe(true)
    expect(findNode(r5.doc.root, 'b1')?.collapsed).toBe(true)
    doc = r5.doc

    const r6 = expandAncestors(doc, 'l1')
    expect(r6.changed).toBe(true)
    expect(findNode(r6.doc.root, 'b1')?.collapsed).toBeUndefined()
    doc = r6.doc

    // Adding a child to a collapsed parent auto-expands it
    doc = toggleCollapse(doc, 'b1').doc
    const r7 = addChild(doc, 'b1', 'Leaf 1.2', 'l2')
    expect(findNode(r7.doc.root, 'b1')?.collapsed).toBeUndefined()
    doc = r7.doc

    // Root is protected against deletion
    const delRoot = deleteNode(doc, 'root')
    expect(delRoot.changed).toBe(false)
    expect(delRoot.selectedId).toBe('root')

    // Delete non-root node selects previous sibling (or parent)
    const delL2 = deleteNode(doc, 'l2')
    expect(delL2.changed).toBe(true)
    expect(delL2.selectedId).toBe('l1')
    expect(findNode(delL2.doc.root, 'l2')).toBeNull()
  })

  it('reparents nodes cleanly while strictly blocking self and descendant cycles', () => {
    let doc = createDefaultMindMapDocument('Root')
    doc = addChild(doc, 'root', 'A', 'a').doc
    doc = addChild(doc, 'root', 'B', 'b').doc
    doc = addChild(doc, 'a', 'A1', 'a1').doc
    doc = addChild(doc, 'a1', 'A1a', 'a1a').doc

    // Cannot move root
    expect(reparentNode(doc, 'root', 'a').changed).toBe(false)
    // Cannot move onto self
    expect(reparentNode(doc, 'a', 'a').changed).toBe(false)
    // Cannot move ancestor onto direct child or deeper descendant (cycle guard!)
    expect(reparentNode(doc, 'a', 'a1').changed).toBe(false)
    expect(reparentNode(doc, 'a', 'a1a').changed).toBe(false)

    // Valid reparent: move `a` under collapsed `b` -> auto-expands `b` and preserves `a`'s subtree
    doc = addChild(doc, 'b', 'B1', 'b1').doc
    doc = toggleCollapse(doc, 'b').doc
    const moved = reparentNode(doc, 'a', 'b')
    expect(moved.changed).toBe(true)
    expect(moved.selectedId).toBe('a')
    expect(moved.doc.root.children.map((c) => c.id)).toEqual(['b'])
    const bNode = findNode(moved.doc.root, 'b')
    expect(bNode?.collapsed).toBeUndefined()
    expect(bNode?.children.map((c) => c.id)).toEqual(['b1', 'a'])
    expect(findNode(moved.doc.root, 'a1a')?.text).toBe('A1a')

    // Same-parent reorder
    const reordered = reparentNode(moved.doc, 'a', 'b', 0)
    expect(reordered.changed).toBe(true)
    expect(findNode(reordered.doc.root, 'b')?.children.map((c) => c.id)).toEqual(['a', 'b1'])
  })

  it('maintains bounded undo/redo history and stable content signatures', () => {
    const initial = createDefaultMindMapDocument('Root')
    let history = createHistory(initial, 'root', 3)
    expect(canUndo(history)).toBe(false)
    expect(canRedo(history)).toBe(false)

    // Push 5 edits into a limit-3 stack
    for (let i = 1; i <= 5; i++) {
      const next = addChild(history.present.doc, 'root', `N${i}`, `n-${i}`)
      history = pushHistory(history, next.doc, next.selectedId)
    }
    expect(history.past).toHaveLength(3)
    expect(countNodes(history.present.doc.root)).toBe(6)

    // Undo 3 times -> reaches oldest retained snapshot (2 children)
    history = undoHistory(history)
    expect(countNodes(history.present.doc.root)).toBe(5)
    history = undoHistory(history)
    history = undoHistory(history)
    expect(countNodes(history.present.doc.root)).toBe(3)
    expect(canUndo(history)).toBe(false)
    expect(canRedo(history)).toBe(true)

    // Redo restores step by step
    history = redoHistory(history)
    expect(countNodes(history.present.doc.root)).toBe(4)

    // Pushing a new edit clears future
    const layoutRes = setLayout(history.present.doc, 'balanced', 'root')
    history = pushHistory(history, layoutRes.doc, 'root')
    expect(canRedo(history)).toBe(false)

    // Transient viewport changes do not affect content signature
    const sig1 = documentContentSignature(history.present.doc)
    const sig2 = documentContentSignature({
      ...history.present.doc,
      viewport: { x: 999, y: -500, zoom: 2 },
    })
    expect(sig1).toBe(sig2)
  })

  it('uses 100% tokenized CSS in modules/mindmap/styles.css with zero hardcoded colors, font sizes, radii, or durations', () => {
    const cssText = readFileSync(
      fileURLToPath(new URL('./styles.css', import.meta.url)),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '')

    expect(cssText.match(/(#(?:[0-9a-fA-F]{3,8})\b|rgba?\([^)]*\)|hsla?\([^)]*\))/g)).toBeNull()
    expect(cssText.match(/\b\d+(?:\.\d+)?ms\b/g)).toBeNull()
    for (const m of cssText.matchAll(/font-size\s*:\s*([^;}\n]+)/g)) {
      const val = m[1].trim()
      expect(val.startsWith('var(--text-') || val === 'inherit').toBe(true)
    }
    for (const m of cssText.matchAll(/border-radius\s*:\s*([^;}\n]+)/g)) {
      const val = m[1].trim()
      expect(val.startsWith('var(--radius')).toBe(true)
    }
  })
})
