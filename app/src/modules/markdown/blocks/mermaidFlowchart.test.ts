import { describe, expect, it } from 'vitest'
import {
  addDownstreamNode,
  addFlowchartEdge,
  addFlowchartNode,
  deleteFlowchartEdge,
  deleteFlowchartNode,
  detectMermaidDiagramKind,
  layoutFlowchart,
  MERMAID_TEMPLATES,
  parseFlowchart,
  serializeFlowchart,
  setFlowchartDirection,
  updateFlowchartEdge,
  updateFlowchartNode,
} from './mermaidFlowchart'

describe('mermaidFlowchart bidirectional parser & serializer (ADR 0022, Issue #311)', () => {
  it('parses flowchart & graph with 4 shapes, 3 edge styles, labels, CJK text, and inline chains', () => {
    const src = [
      'flowchart LR',
      '  A(["用户提交"])',
      '  B("语法校验")',
      '  C["渲染 SVG"]',
      '  D{"降级源码"}',
      '',
      '  A --> B',
      '  B -->|通过| C',
      '  B -.->|失败| D',
      '  C ==> D',
    ].join('\n')

    const parsed = parseFlowchart(src)
    expect(parsed.supported).toBe(true)
    if (!parsed.supported) return

    expect(parsed.model.keyword).toBe('flowchart')
    expect(parsed.model.direction).toBe('LR')
    expect(parsed.model.nodes).toEqual([
      { id: 'A', label: '用户提交', shape: 'pill' },
      { id: 'B', label: '语法校验', shape: 'rounded' },
      { id: 'C', label: '渲染 SVG', shape: 'rect' },
      { id: 'D', label: '降级源码', shape: 'diamond' },
    ])
    expect(parsed.model.edges).toHaveLength(4)
    expect(parsed.model.edges[0]).toMatchObject({ from: 'A', to: 'B', style: 'solid', label: '' })
    expect(parsed.model.edges[1]).toMatchObject({
      from: 'B',
      to: 'C',
      style: 'solid',
      label: '通过',
    })
    expect(parsed.model.edges[2]).toMatchObject({
      from: 'B',
      to: 'D',
      style: 'dashed',
      label: '失败',
    })
    expect(parsed.model.edges[3]).toMatchObject({ from: 'C', to: 'D', style: 'thick', label: '' })
    expect(parsed.nodeLines).toEqual({ A: 2, B: 3, C: 4, D: 5 })
    expect(parsed.edgeLines[parsed.model.edges[1].id]).toBe(8)

    // Compact inline chain with `graph TD` and no spaces around `-->`
    const inline = parseFlowchart('graph TD\n  Start([Start])-->Mid("Step 1")-->End[Done]')
    expect(inline.supported).toBe(true)
    if (!inline.supported) return
    expect(inline.model.keyword).toBe('graph')
    expect(inline.model.direction).toBe('TD')
    expect(inline.model.nodes.map((n) => [n.id, n.shape, n.label])).toEqual([
      ['Start', 'pill', 'Start'],
      ['Mid', 'rounded', 'Step 1'],
      ['End', 'rect', 'Done'],
    ])
    expect(inline.model.edges).toHaveLength(2)
  })

  it('round-trips safely with quotes, punctuation, and CJK labels and returns line mappings', () => {
    const parsed = parseFlowchart(
      'flowchart TB\n  A["API (v2): \\"JSON\\""] -->|OK / 200| B(["Done"])',
    )
    expect(parsed.supported).toBe(true)
    if (!parsed.supported) return

    const serialized = serializeFlowchart(parsed.model)
    expect(serialized.source).toContain('A["API (v2): #quot;JSON#quot;"]')
    expect(serialized.nodeLines.A).toBe(2)
    expect(serialized.nodeLines.B).toBe(3)
    expect(serialized.edgeLines[parsed.model.edges[0].id]).toBe(5)

    const reparsed = parseFlowchart(serialized.source)
    expect(reparsed.supported).toBe(true)
    if (!reparsed.supported) return
    expect(reparsed.model.nodes[0].label).toBe('API (v2): "JSON"')
    expect(reparsed.model.edges[0].label).toBe('OK / 200')
  })

  it('falls back safely on non-flowchart diagrams and advanced flowchart directives without mutating source', () => {
    const seq = parseFlowchart('sequenceDiagram\n  Alice->>Bob: Hi')
    expect(seq.supported).toBe(false)
    if (!seq.supported) {
      expect(seq.reason).toBe('unsupported_diagram')
      expect(seq.diagramKind).toBe('sequenceDiagram')
    }

    const state = parseFlowchart('stateDiagram-v2\n  [*] --> Active')
    expect(state.supported).toBe(false)
    if (!state.supported) {
      expect(state.reason).toBe('unsupported_diagram')
      expect(state.diagramKind).toBe('stateDiagram-v2')
    }

    for (const advanced of [
      'flowchart LR\n  subgraph G1\n    A --> B\n  end',
      'flowchart LR\n  A --> B\n  classDef hot fill:#f96',
      'flowchart LR\n  A --> B\n  class A hot',
      'flowchart LR\n  A --> B\n  style A fill:#fff',
      'flowchart LR\n  A --> B\n  linkStyle 0 stroke:#333',
      'flowchart LR\n  A --> B\n  click A "https://example.com"',
      'flowchart LR\n  A:::hot --> B',
      'flowchart LR\n  A & B --> C',
      'flowchart LR\n  A((Circle)) --> B',
    ]) {
      const res = parseFlowchart(advanced)
      expect(res.supported, `expected fallback for: ${advanced}`).toBe(false)
      if (!res.supported) {
        expect(res.reason).toBe('advanced_syntax')
        expect(res.diagramKind).toBe('flowchart')
      }
    }

    expect(detectMermaidDiagramKind('%% comment\n  erDiagram\n  A ||--o{ B : has')).toBe(
      'erDiagram',
    )
    expect(parseFlowchart('   \n  ').supported).toBe(false)
  })

  it('supports immutable node/edge CRUD, direction switching, and non-overlapping layouts across LR/RL/TD/BT', () => {
    const initial = parseFlowchart(MERMAID_TEMPLATES[0].source)
    expect(initial.supported).toBe(true)
    if (!initial.supported) return

    let model = initial.model
    const added = addFlowchartNode(model, { label: '日志记录', shape: 'rounded' })
    model = added.model
    expect(model.nodes.find((n) => n.id === added.nodeId)?.label).toBe('日志记录')

    const downstream = addDownstreamNode(model, added.nodeId, {
      label: '告警推送',
      shape: 'pill',
      edgeStyle: 'dashed',
      edgeLabel: '异常',
    })
    model = downstream.model
    expect(model.edges.find((e) => e.id === downstream.edgeId)).toMatchObject({
      from: added.nodeId,
      to: downstream.nodeId,
      style: 'dashed',
      label: '异常',
    })

    model = updateFlowchartNode(model, downstream.nodeId, { shape: 'diamond', label: '人工复核' })
    expect(model.nodes.find((n) => n.id === downstream.nodeId)).toMatchObject({
      shape: 'diamond',
      label: '人工复核',
    })

    const extraEdge = addFlowchartEdge(model, 'C', added.nodeId, { style: 'thick', label: '记录' })
    model = updateFlowchartEdge(extraEdge.model, extraEdge.edgeId, {
      style: 'solid',
      label: '写入',
    })
    expect(model.edges.find((e) => e.id === extraEdge.edgeId)).toMatchObject({
      style: 'solid',
      label: '写入',
    })

    model = deleteFlowchartEdge(model, extraEdge.edgeId)
    expect(model.edges.find((e) => e.id === extraEdge.edgeId)).toBeUndefined()

    model = deleteFlowchartNode(model, added.nodeId)
    expect(model.nodes.find((n) => n.id === added.nodeId)).toBeUndefined()
    // Incident edge from deleted node is also cleaned up
    expect(
      model.edges.find((e) => e.from === added.nodeId || e.to === added.nodeId),
    ).toBeUndefined()

    // Layout works across all 4 directions without NaN coordinates or overlapping nodes
    for (const dir of ['LR', 'RL', 'TD', 'BT'] as const) {
      const laidOut = layoutFlowchart(setFlowchartDirection(model, dir))
      expect(laidOut.nodes.length).toBe(model.nodes.length)
      for (const n of laidOut.nodes) {
        expect(Number.isFinite(n.x)).toBe(true)
        expect(Number.isFinite(n.y)).toBe(true)
        expect(n.width).toBeGreaterThan(0)
        expect(n.height).toBeGreaterThan(0)
      }
      for (let i = 0; i < laidOut.nodes.length; i++) {
        for (let j = i + 1; j < laidOut.nodes.length; j++) {
          const a = laidOut.nodes[i]
          const b = laidOut.nodes[j]
          const overlaps =
            a.x < b.x + b.width &&
            a.x + a.width > b.x &&
            a.y < b.y + b.height &&
            a.y + a.height > b.y
          expect(overlaps, `${dir}: nodes ${a.id} and ${b.id} must not overlap`).toBe(false)
        }
      }
    }
  })
})
