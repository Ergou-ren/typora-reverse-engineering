// Pure zero-dependency Mermaid flowchart/graph bidirectional parser,
// serializer, immutable graph mutators, and layered auto-layout engine
// (ADR 0022, Issue #311).
//
// Design boundary:
// - Supports `flowchart` / `graph` (`LR | TD | TB | RL | BT`), 4 node shapes
//   (`rect []`, `rounded ()`, `diamond {}`, `pill ([])`), 3 edge styles
//   (`solid -->`, `dashed -.->`, `thick ==>`) with optional `|label|`.
// - Any unsupported diagram type (`sequenceDiagram`, `stateDiagram-v2`,
//   `erDiagram`, etc.) or advanced flowchart directive (`subgraph`, `classDef`,
//   `class `, `style `, `linkStyle`, `click `, `:::`, unsupported arrows/shapes)
//   returns `{ supported: false, reason, diagramKind }` so the studio falls back
//   safely to live SVG + source split without mutating or damaging user source.

export type FlowchartDirection = 'LR' | 'TD' | 'TB' | 'RL' | 'BT'
export type FlowchartShape = 'rect' | 'rounded' | 'diamond' | 'pill'
export type FlowchartEdgeStyle = 'solid' | 'dashed' | 'thick'

export interface FlowchartNode {
  id: string
  label: string
  shape: FlowchartShape
}

export interface FlowchartEdge {
  id: string
  from: string
  to: string
  style: FlowchartEdgeStyle
  label: string
}

export interface FlowchartModel {
  keyword: 'flowchart' | 'graph'
  direction: FlowchartDirection
  nodes: FlowchartNode[]
  edges: FlowchartEdge[]
}

export type ParseUnsupportedReason =
  'empty' | 'unsupported_diagram' | 'advanced_syntax' | 'parse_error'

export type ParseFlowchartResult =
  | {
      supported: true
      diagramKind: 'flowchart'
      model: FlowchartModel
      /** 1-based source line numbers for each node id. */
      nodeLines: Record<string, number>
      /** 1-based source line numbers for each edge id. */
      edgeLines: Record<string, number>
    }
  | {
      supported: false
      diagramKind: string
      reason: ParseUnsupportedReason
      detail?: string
    }

export interface SerializeFlowchartResult {
  source: string
  nodeLines: Record<string, number>
  edgeLines: Record<string, number>
}

export interface FlowchartLayoutNode {
  id: string
  label: string
  shape: FlowchartShape
  x: number
  y: number
  width: number
  height: number
  layer: number
}

export interface FlowchartLayoutEdge {
  id: string
  from: string
  to: string
  style: FlowchartEdgeStyle
  label: string
  path: string
  labelX: number
  labelY: number
  isSelfLoop: boolean
}

export interface FlowchartLayout {
  nodes: FlowchartLayoutNode[]
  nodeMap: Map<string, FlowchartLayoutNode>
  edges: FlowchartLayoutEdge[]
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number }
}

export interface MermaidTemplateSpec {
  id: 'architecture' | 'decision' | 'sequence' | 'state' | 'er'
  source: string
}

export const MERMAID_TEMPLATES: readonly MermaidTemplateSpec[] = [
  {
    id: 'architecture',
    source: [
      'flowchart LR',
      '  A(["User Input"])',
      '  B("Validate")',
      '  C["Render SVG"]',
      '  D{"Fallback"}',
      '',
      '  A --> B',
      '  B -->|Pass| C',
      '  B -->|Error| D',
    ].join('\n'),
  },
  {
    id: 'decision',
    source: [
      'flowchart TD',
      '  Start(["Start"])',
      '  Check{"Condition Met?"}',
      '  Ok["Run Main Path"]',
      '  Alt("Fallback Branch")',
      '  Done(["Done"])',
      '',
      '  Start --> Check',
      '  Check -->|Yes| Ok',
      '  Check -.->|No| Alt',
      '  Ok --> Done',
      '  Alt --> Done',
    ].join('\n'),
  },
  {
    id: 'sequence',
    source: [
      'sequenceDiagram',
      '  participant U as User',
      '  participant UI as Editor',
      '  participant S as Store',
      '  U->>UI: Trigger action',
      '  UI->>S: Commit update',
      '  S-->>UI: Sync view',
    ].join('\n'),
  },
  {
    id: 'state',
    source: [
      'stateDiagram-v2',
      '  [*] --> Draft',
      '  Draft --> Review: Submit',
      '  Review --> Published: Approve',
      '  Review --> Draft: Request changes',
      '  Published --> [*]',
    ].join('\n'),
  },
  {
    id: 'er',
    source: [
      'erDiagram',
      '  DOCUMENT ||--o{ ANNOTATION : contains',
      '  DOCUMENT {',
      '    string id PK',
      '    string title',
      '  }',
      '  ANNOTATION {',
      '    string id PK',
      '    string quote',
      '  }',
    ].join('\n'),
  },
]

const ADVANCED_LINE_RE = /^\s*(?:subgraph|end|classDef|class|style|linkStyle|click|direction)\b/i
const DIRECTIONS = new Set<FlowchartDirection>(['LR', 'TD', 'TB', 'RL', 'BT'])

interface ParsedNodeToken {
  id: string
  label?: string
  shape?: FlowchartShape
  nextPos: number
}

interface ParsedEdgeToken {
  style: FlowchartEdgeStyle
  label: string
  nextPos: number
}

function skipSpaces(s: string, pos: number): number {
  let i = pos
  while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++
  return i
}

function unescapeLabel(raw: string): string {
  return raw
    .replace(/\\"/g, '"')
    .replace(/#quot;/gi, '"')
    .replace(/&quot;/gi, '"')
    .trim()
}

function escapeNodeLabel(raw: string): string {
  const normalized = raw.replace(/\r?\n/g, ' ').trim()
  return normalized.replace(/"/g, '#quot;')
}

function escapeEdgeLabel(raw: string): string {
  return raw.replace(/\r?\n/g, ' ').replace(/\|/g, '/').trim()
}

/**
 * Reads an identifier `[A-Za-z_][A-Za-z0-9_-]*`, stopping before Mermaid arrow
 * operators (`--`, `-.`, `==`, `~~`) so compact forms like `A-->B` or `A-.->B`
 * parse cleanly without requiring surrounding spaces.
 */
function readIdentifier(s: string, pos: number): { id: string; nextPos: number } | null {
  if (pos >= s.length || !/[A-Za-z_]/.test(s[pos])) return null
  let i = pos + 1
  while (i < s.length) {
    const ch = s[i]
    if (ch === '-') {
      const next = s[i + 1]
      if (next === '-' || next === '.' || next === '>') break
      if (/[A-Za-z0-9_]/.test(next ?? '')) {
        i++
        continue
      }
      break
    }
    if (/[A-Za-z0-9_]/.test(ch)) {
      i++
      continue
    }
    break
  }
  return { id: s.slice(pos, i), nextPos: i }
}

function readDelimitedLabel(
  s: string,
  contentStart: number,
  closeSeq: string,
): { label: string; nextPos: number } | null {
  let i = skipSpaces(s, contentStart)
  if (i < s.length && s[i] === '"') {
    i++
    let out = ''
    while (i < s.length) {
      if (s[i] === '\\' && i + 1 < s.length && s[i + 1] === '"') {
        out += '"'
        i += 2
        continue
      }
      if (s[i] === '"') {
        i++
        const afterQuote = skipSpaces(s, i)
        if (!s.startsWith(closeSeq, afterQuote)) return null
        return { label: unescapeLabel(out), nextPos: afterQuote + closeSeq.length }
      }
      out += s[i]
      i++
    }
    return null
  }

  const endIdx = s.indexOf(closeSeq, contentStart)
  if (endIdx < 0) return null
  const raw = s.slice(contentStart, endIdx)
  // Reject nested unquoted brackets/braces that indicate unsupported shapes or malformed text
  if (closeSeq === ']' && (raw.includes('[') || raw.includes(']'))) return null
  if (closeSeq === ')' && (raw.includes('(') || raw.includes(')'))) return null
  if (closeSeq === '}' && (raw.includes('{') || raw.includes('}'))) return null
  return { label: unescapeLabel(raw), nextPos: endIdx + closeSeq.length }
}

function parseNodeToken(
  s: string,
  startPos: number,
): { ok: true; token: ParsedNodeToken } | { ok: false; reason: 'advanced_syntax' | 'parse_error' } {
  const pos = skipSpaces(s, startPos)
  const ident = readIdentifier(s, pos)
  if (!ident) return { ok: false, reason: 'parse_error' }

  const i = ident.nextPos
  if (i >= s.length) {
    return { ok: true, token: { id: ident.id, nextPos: i } }
  }

  const two = s.slice(i, i + 2)
  // Supported 2-char opening delimiter: pill `([...])`
  if (two === '([') {
    const body = readDelimitedLabel(s, i + 2, '])')
    if (!body) return { ok: false, reason: 'parse_error' }
    return {
      ok: true,
      token: { id: ident.id, label: body.label, shape: 'pill', nextPos: body.nextPos },
    }
  }
  // Unsupported 2-char Mermaid shapes -> safe fallback
  if (
    two === '((' ||
    two === '[[' ||
    two === '[(' ||
    two === '{{' ||
    two === '[/' ||
    two === '[\\'
  ) {
    return { ok: false, reason: 'advanced_syntax' }
  }
  if (s[i] === '>') {
    return { ok: false, reason: 'advanced_syntax' }
  }

  if (s[i] === '[') {
    const body = readDelimitedLabel(s, i + 1, ']')
    if (!body) return { ok: false, reason: 'parse_error' }
    return {
      ok: true,
      token: { id: ident.id, label: body.label, shape: 'rect', nextPos: body.nextPos },
    }
  }
  if (s[i] === '(') {
    const body = readDelimitedLabel(s, i + 1, ')')
    if (!body) return { ok: false, reason: 'parse_error' }
    return {
      ok: true,
      token: { id: ident.id, label: body.label, shape: 'rounded', nextPos: body.nextPos },
    }
  }
  if (s[i] === '{') {
    const body = readDelimitedLabel(s, i + 1, '}')
    if (!body) return { ok: false, reason: 'parse_error' }
    return {
      ok: true,
      token: { id: ident.id, label: body.label, shape: 'diamond', nextPos: body.nextPos },
    }
  }

  return { ok: true, token: { id: ident.id, nextPos: i } }
}

function parseEdgeToken(
  s: string,
  startPos: number,
): { ok: true; token: ParsedEdgeToken } | { ok: false; reason: 'advanced_syntax' | 'parse_error' } {
  const pos = skipSpaces(s, startPos)
  if (pos >= s.length) return { ok: false, reason: 'parse_error' }

  // Unsupported bidirectional / open / invisible / circle / cross arrows -> safe fallback
  if (
    s.startsWith('<-->', pos) ||
    s.startsWith('o--o', pos) ||
    s.startsWith('x--x', pos) ||
    s.startsWith('~~~', pos) ||
    s.startsWith('---', pos) ||
    (s.startsWith('-.-', pos) && !s.startsWith('-.->', pos)) ||
    s.startsWith('===', pos)
  ) {
    return { ok: false, reason: 'advanced_syntax' }
  }

  let style: FlowchartEdgeStyle | null = null
  let nextPos = pos
  let label = ''

  if (s.startsWith('-.->', pos)) {
    style = 'dashed'
    nextPos = pos + 4
  } else if (s.startsWith('-->', pos)) {
    style = 'solid'
    nextPos = pos + 3
  } else if (s.startsWith('==>', pos)) {
    style = 'thick'
    nextPos = pos + 3
  } else if (s.startsWith('-.', pos)) {
    // Inline dashed label form: `-. label .->`
    const endIdx = s.indexOf('.->', pos + 2)
    if (endIdx < 0) return { ok: false, reason: 'advanced_syntax' }
    style = 'dashed'
    label = unescapeLabel(s.slice(pos + 2, endIdx))
    nextPos = endIdx + 3
  } else if (s.startsWith('--', pos)) {
    // Inline solid label form: `-- label -->`
    const endIdx = s.indexOf('-->', pos + 2)
    if (endIdx < 0) return { ok: false, reason: 'advanced_syntax' }
    style = 'solid'
    label = unescapeLabel(s.slice(pos + 2, endIdx))
    nextPos = endIdx + 3
  } else if (s.startsWith('==', pos)) {
    // Inline thick label form: `== label ==>`
    const endIdx = s.indexOf('==>', pos + 2)
    if (endIdx < 0) return { ok: false, reason: 'advanced_syntax' }
    style = 'thick'
    label = unescapeLabel(s.slice(pos + 2, endIdx))
    nextPos = endIdx + 3
  } else {
    return { ok: false, reason: 'parse_error' }
  }

  // Optional `|label|` syntax after `-->`, `-.->`, `==>`
  const afterArrow = skipSpaces(s, nextPos)
  if (!label && afterArrow < s.length && s[afterArrow] === '|') {
    const closePipe = s.indexOf('|', afterArrow + 1)
    if (closePipe < 0) return { ok: false, reason: 'parse_error' }
    let rawPipe = s.slice(afterArrow + 1, closePipe).trim()
    if (rawPipe.length >= 2 && rawPipe.startsWith('"') && rawPipe.endsWith('"')) {
      rawPipe = rawPipe.slice(1, -1)
    }
    label = unescapeLabel(rawPipe)
    nextPos = closePipe + 1
  }

  return { ok: true, token: { style, label, nextPos } }
}

/** Detects the Mermaid diagram keyword from the first non-empty, non-comment line. */
export function detectMermaidDiagramKind(source: string): string {
  const lines = source.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('%%')) continue
    const m = trimmed.match(/^([A-Za-z][A-Za-z0-9_-]*)/)
    return m ? m[1] : 'unknown'
  }
  return 'empty'
}

/**
 * Parses Mermaid `flowchart` / `graph` source into a structured AST suitable
 * for bidirectional visual editing, or returns `{ supported: false }` when
 * encountering another diagram kind or unsupported advanced syntax.
 */
export function parseFlowchart(source: string): ParseFlowchartResult {
  const rawLines = source.split(/\r?\n/)
  let headerIdx = -1
  let keyword: 'flowchart' | 'graph' = 'flowchart'
  let direction: FlowchartDirection = 'TD'

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim()
    if (!trimmed) continue
    if (trimmed.startsWith('%%{')) {
      return {
        supported: false,
        diagramKind: detectMermaidDiagramKind(source),
        reason: 'advanced_syntax',
        detail: 'init directive',
      }
    }
    if (trimmed.startsWith('%%')) continue
    headerIdx = i
    const headerMatch = trimmed.match(/^(flowchart|graph)(?:\s+([A-Za-z]+))?\s*;?$/i)
    if (!headerMatch) {
      const kind = detectMermaidDiagramKind(trimmed)
      return {
        supported: false,
        diagramKind: kind,
        reason:
          kind.toLowerCase() === 'flowchart' || kind.toLowerCase() === 'graph'
            ? 'parse_error'
            : 'unsupported_diagram',
      }
    }
    keyword = headerMatch[1].toLowerCase() === 'graph' ? 'graph' : 'flowchart'
    const dirRaw = (headerMatch[2] ?? 'TD').toUpperCase() as FlowchartDirection
    if (!DIRECTIONS.has(dirRaw)) {
      return {
        supported: false,
        diagramKind: 'flowchart',
        reason: 'parse_error',
        detail: `unknown direction ${headerMatch[2]}`,
      }
    }
    direction = dirRaw
    break
  }

  if (headerIdx < 0) {
    return { supported: false, diagramKind: 'empty', reason: 'empty' }
  }

  const nodes: FlowchartNode[] = []
  const nodeMap = new Map<string, FlowchartNode>()
  const edges: FlowchartEdge[] = []
  const nodeLines: Record<string, number> = {}
  const edgeLines: Record<string, number> = {}
  let edgeSeq = 0

  const upsertNode = (tok: ParsedNodeToken, lineNo: number): void => {
    const existing = nodeMap.get(tok.id)
    if (!existing) {
      const created: FlowchartNode = {
        id: tok.id,
        label: tok.label !== undefined && tok.label.length > 0 ? tok.label : tok.id,
        shape: tok.shape ?? 'rect',
      }
      nodes.push(created)
      nodeMap.set(tok.id, created)
      nodeLines[tok.id] = lineNo
      return
    }
    if (tok.shape !== undefined) {
      existing.shape = tok.shape
      if (tok.label !== undefined && tok.label.length > 0) {
        existing.label = tok.label
      }
      nodeLines[tok.id] = lineNo
    }
  }

  for (let i = headerIdx + 1; i < rawLines.length; i++) {
    const lineNo = i + 1
    const trimmed = rawLines[i].trim()
    if (!trimmed) continue
    if (trimmed.startsWith('%%{')) {
      return {
        supported: false,
        diagramKind: 'flowchart',
        reason: 'advanced_syntax',
        detail: 'init directive',
      }
    }
    if (trimmed.startsWith('%%')) continue
    if (ADVANCED_LINE_RE.test(trimmed)) {
      return {
        supported: false,
        diagramKind: 'flowchart',
        reason: 'advanced_syntax',
        detail: trimmed,
      }
    }
    if (trimmed.includes(':::')) {
      return {
        supported: false,
        diagramKind: 'flowchart',
        reason: 'advanced_syntax',
        detail: ':::',
      }
    }

    // Strip optional trailing semicolon
    const stmt = trimmed.endsWith(';') ? trimmed.slice(0, -1).trim() : trimmed
    const first = parseNodeToken(stmt, 0)
    if (!first.ok) {
      return { supported: false, diagramKind: 'flowchart', reason: first.reason, detail: stmt }
    }
    upsertNode(first.token, lineNo)

    let prevId = first.token.id
    let pos = skipSpaces(stmt, first.token.nextPos)
    while (pos < stmt.length) {
      if (stmt[pos] === '&') {
        return {
          supported: false,
          diagramKind: 'flowchart',
          reason: 'advanced_syntax',
          detail: 'multi-target &',
        }
      }
      const edgeRes = parseEdgeToken(stmt, pos)
      if (!edgeRes.ok) {
        return { supported: false, diagramKind: 'flowchart', reason: edgeRes.reason, detail: stmt }
      }
      const targetRes = parseNodeToken(stmt, edgeRes.token.nextPos)
      if (!targetRes.ok) {
        return {
          supported: false,
          diagramKind: 'flowchart',
          reason: targetRes.reason,
          detail: stmt,
        }
      }
      upsertNode(targetRes.token, lineNo)
      const edgeId = `e-${++edgeSeq}`
      edges.push({
        id: edgeId,
        from: prevId,
        to: targetRes.token.id,
        style: edgeRes.token.style,
        label: edgeRes.token.label,
      })
      edgeLines[edgeId] = lineNo
      prevId = targetRes.token.id
      pos = skipSpaces(stmt, targetRes.token.nextPos)
    }
  }

  return {
    supported: true,
    diagramKind: 'flowchart',
    model: { keyword, direction, nodes, edges },
    nodeLines,
    edgeLines,
  }
}

function formatNodeDeclaration(node: FlowchartNode): string {
  const escaped = escapeNodeLabel(node.label || node.id)
  switch (node.shape) {
    case 'rounded':
      return `  ${node.id}("${escaped}")`
    case 'diamond':
      return `  ${node.id}{"${escaped}"}`
    case 'pill':
      return `  ${node.id}(["${escaped}"])`
    case 'rect':
    default:
      return `  ${node.id}["${escaped}"]`
  }
}

function formatEdgeArrow(style: FlowchartEdgeStyle): string {
  if (style === 'dashed') return '-.->'
  if (style === 'thick') return '==>'
  return '-->'
}

/**
 * Serializes a `FlowchartModel` to clean, canonical Mermaid source and returns
 * 1-based line mappings for every node and edge so the source pane highlights
 * stay synchronized with canvas selection.
 */
export function serializeFlowchart(model: FlowchartModel): SerializeFlowchartResult {
  const lines: string[] = [`${model.keyword} ${model.direction}`]
  const nodeLines: Record<string, number> = {}
  const edgeLines: Record<string, number> = {}

  for (const node of model.nodes) {
    lines.push(formatNodeDeclaration(node))
    nodeLines[node.id] = lines.length
  }

  if (model.nodes.length > 0 && model.edges.length > 0) {
    lines.push('')
  }

  for (const edge of model.edges) {
    const arrow = formatEdgeArrow(edge.style)
    const safeLabel = escapeEdgeLabel(edge.label)
    if (safeLabel.length > 0) {
      lines.push(`  ${edge.from} ${arrow}|${safeLabel}| ${edge.to}`)
    } else {
      lines.push(`  ${edge.from} ${arrow} ${edge.to}`)
    }
    edgeLines[edge.id] = lines.length
  }

  return { source: lines.join('\n'), nodeLines, edgeLines }
}

// ---------- Immutable graph mutators ----------

export function nextFlowchartNodeId(model: FlowchartModel): string {
  const used = new Set(model.nodes.map((n) => n.id))
  for (let code = 65; code <= 90; code++) {
    const candidate = String.fromCharCode(code)
    if (!used.has(candidate)) return candidate
  }
  let n = 1
  while (used.has(`N${n}`)) n++
  return `N${n}`
}

function nextFlowchartEdgeId(model: FlowchartModel): string {
  const used = new Set(model.edges.map((e) => e.id))
  let n = model.edges.length + 1
  while (used.has(`e-${n}`)) n++
  return `e-${n}`
}

export function addFlowchartNode(
  model: FlowchartModel,
  opts?: { label?: string; shape?: FlowchartShape },
): { model: FlowchartModel; nodeId: string } {
  const nodeId = nextFlowchartNodeId(model)
  const node: FlowchartNode = {
    id: nodeId,
    label: opts?.label?.trim() || nodeId,
    shape: opts?.shape ?? 'rounded',
  }
  return {
    model: { ...model, nodes: [...model.nodes, node] },
    nodeId,
  }
}

export function addDownstreamNode(
  model: FlowchartModel,
  parentId: string,
  opts?: {
    label?: string
    shape?: FlowchartShape
    edgeStyle?: FlowchartEdgeStyle
    edgeLabel?: string
  },
): { model: FlowchartModel; nodeId: string; edgeId: string } {
  const { model: withNode, nodeId } = addFlowchartNode(model, {
    label: opts?.label,
    shape: opts?.shape ?? 'rect',
  })
  const edgeId = nextFlowchartEdgeId(withNode)
  const edge: FlowchartEdge = {
    id: edgeId,
    from: parentId,
    to: nodeId,
    style: opts?.edgeStyle ?? 'solid',
    label: opts?.edgeLabel ?? '',
  }
  return {
    model: { ...withNode, edges: [...withNode.edges, edge] },
    nodeId,
    edgeId,
  }
}

export function updateFlowchartNode(
  model: FlowchartModel,
  nodeId: string,
  patch: Partial<Pick<FlowchartNode, 'label' | 'shape'>>,
): FlowchartModel {
  return {
    ...model,
    nodes: model.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)),
  }
}

export function deleteFlowchartNode(model: FlowchartModel, nodeId: string): FlowchartModel {
  return {
    ...model,
    nodes: model.nodes.filter((n) => n.id !== nodeId),
    edges: model.edges.filter((e) => e.from !== nodeId && e.to !== nodeId),
  }
}

export function addFlowchartEdge(
  model: FlowchartModel,
  from: string,
  to: string,
  opts?: { style?: FlowchartEdgeStyle; label?: string },
): { model: FlowchartModel; edgeId: string } {
  const edgeId = nextFlowchartEdgeId(model)
  const edge: FlowchartEdge = {
    id: edgeId,
    from,
    to,
    style: opts?.style ?? 'solid',
    label: opts?.label ?? '',
  }
  return {
    model: { ...model, edges: [...model.edges, edge] },
    edgeId,
  }
}

export function updateFlowchartEdge(
  model: FlowchartModel,
  edgeId: string,
  patch: Partial<Pick<FlowchartEdge, 'style' | 'label'>>,
): FlowchartModel {
  return {
    ...model,
    edges: model.edges.map((e) => (e.id === edgeId ? { ...e, ...patch } : e)),
  }
}

export function deleteFlowchartEdge(model: FlowchartModel, edgeId: string): FlowchartModel {
  return {
    ...model,
    edges: model.edges.filter((e) => e.id !== edgeId),
  }
}

export function setFlowchartDirection(
  model: FlowchartModel,
  direction: FlowchartDirection,
): FlowchartModel {
  return { ...model, direction }
}

// ---------- Layered auto-layout (LR / RL / TD / TB / BT) ----------

function estimateTextWidth(text: string): number {
  let w = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      w += 13.5
    } else if (code === 0x20) {
      w += 4.5
    } else {
      w += 7.8
    }
  }
  return w
}

function measureFlowNode(node: FlowchartNode): { width: number; height: number } {
  const textW = estimateTextWidth(node.label || node.id)
  if (node.shape === 'diamond') {
    const width = Math.ceil(Math.min(220, Math.max(118, textW + 48)))
    const height = Math.ceil(Math.max(54, Math.min(72, width * 0.48)))
    return { width, height }
  }
  const padX = node.shape === 'pill' ? 36 : 28
  const width = Math.ceil(Math.min(220, Math.max(96, textW + padX)))
  const height = 40
  return { width, height }
}

export function layoutFlowchart(model: FlowchartModel): FlowchartLayout {
  const horizontal = model.direction === 'LR' || model.direction === 'RL'
  const reversed = model.direction === 'RL' || model.direction === 'BT'

  const layerOf = new Map<string, number>()
  const inDegree = new Map<string, number>()
  const outgoing = new Map<string, string[]>()

  for (const n of model.nodes) {
    layerOf.set(n.id, 0)
    inDegree.set(n.id, 0)
    outgoing.set(n.id, [])
  }
  for (const e of model.edges) {
    if (e.from === e.to) continue
    if (!outgoing.has(e.from) || !inDegree.has(e.to)) continue
    outgoing.get(e.from)!.push(e.to)
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1)
  }

  // Kahn topological BFS with cycle-safe rank cap
  const queue: string[] = []
  for (const n of model.nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) queue.push(n.id)
  }
  if (queue.length === 0 && model.nodes.length > 0) {
    queue.push(model.nodes[0].id)
  }

  const maxLayer = Math.max(0, model.nodes.length - 1)
  const visited = new Set<string>()
  while (queue.length > 0) {
    const id = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    const curLayer = layerOf.get(id) ?? 0
    for (const next of outgoing.get(id) ?? []) {
      const nextRank = Math.min(maxLayer, curLayer + 1)
      if (nextRank > (layerOf.get(next) ?? 0)) {
        layerOf.set(next, nextRank)
      }
      const deg = (inDegree.get(next) ?? 1) - 1
      inDegree.set(next, deg)
      if (deg <= 0 && !visited.has(next)) {
        queue.push(next)
      }
    }
  }

  // Assign any remaining cyclic component nodes deterministically
  for (const n of model.nodes) {
    if (!visited.has(n.id)) {
      const cur = layerOf.get(n.id) ?? 0
      for (const next of outgoing.get(n.id) ?? []) {
        if ((layerOf.get(next) ?? 0) <= cur) {
          layerOf.set(next, Math.min(maxLayer, cur + 1))
        }
      }
    }
  }

  const layers = new Map<number, FlowchartNode[]>()
  let highestLayer = 0
  for (const n of model.nodes) {
    const l = layerOf.get(n.id) ?? 0
    if (l > highestLayer) highestLayer = l
    const bucket = layers.get(l) ?? []
    bucket.push(n)
    layers.set(l, bucket)
  }

  const LAYER_GAP = horizontal ? 86 : 72
  const SIBLING_GAP = horizontal ? 36 : 44

  const measured = new Map<string, { width: number; height: number }>()
  for (const n of model.nodes) {
    measured.set(n.id, measureFlowNode(n))
  }

  const layoutNodes: FlowchartLayoutNode[] = []
  const nodeMap = new Map<string, FlowchartLayoutNode>()

  const orderedLayers = Array.from({ length: highestLayer + 1 }, (_, i) => i)
  if (reversed) orderedLayers.reverse()

  let primaryCursor = 40
  for (const layerIdx of orderedLayers) {
    const bucket = layers.get(layerIdx) ?? []
    if (bucket.length === 0) continue

    let layerPrimarySize = 0
    let totalCrossSize = 0
    for (let i = 0; i < bucket.length; i++) {
      const dim = measured.get(bucket[i].id)!
      if (horizontal) {
        layerPrimarySize = Math.max(layerPrimarySize, dim.width)
        totalCrossSize += dim.height
      } else {
        layerPrimarySize = Math.max(layerPrimarySize, dim.height)
        totalCrossSize += dim.width
      }
      if (i > 0) totalCrossSize += SIBLING_GAP
    }

    let crossCursor = -totalCrossSize / 2
    for (const n of bucket) {
      const dim = measured.get(n.id)!
      const x = horizontal ? primaryCursor + (layerPrimarySize - dim.width) / 2 : crossCursor
      const y = horizontal ? crossCursor : primaryCursor + (layerPrimarySize - dim.height) / 2
      const ln: FlowchartLayoutNode = {
        id: n.id,
        label: n.label,
        shape: n.shape,
        x: Math.round(x),
        y: Math.round(y),
        width: dim.width,
        height: dim.height,
        layer: layerIdx,
      }
      layoutNodes.push(ln)
      nodeMap.set(n.id, ln)
      crossCursor += (horizontal ? dim.height : dim.width) + SIBLING_GAP
    }
    primaryCursor += layerPrimarySize + LAYER_GAP
  }

  // Shift coordinates so minX / minY start neatly at padding (40, 40)
  if (layoutNodes.length > 0) {
    let minX = Infinity
    let minY = Infinity
    for (const ln of layoutNodes) {
      if (ln.x < minX) minX = ln.x
      if (ln.y < minY) minY = ln.y
    }
    const shiftX = 48 - minX
    const shiftY = 48 - minY
    for (const ln of layoutNodes) {
      ln.x = Math.round(ln.x + shiftX)
      ln.y = Math.round(ln.y + shiftY)
    }
  }

  // Compute cubic Bézier edge paths
  const layoutEdges: FlowchartLayoutEdge[] = []
  for (const e of model.edges) {
    const src = nodeMap.get(e.from)
    const dst = nodeMap.get(e.to)
    if (!src || !dst) continue

    if (src.id === dst.id) {
      const sx = src.x + src.width
      const sy = src.y + src.height * 0.35
      const ex = src.x + src.width
      const ey = src.y + src.height * 0.65
      const path = `M ${sx} ${sy} C ${sx + 44} ${sy - 26}, ${ex + 44} ${ey + 26}, ${ex} ${ey}`
      layoutEdges.push({
        id: e.id,
        from: e.from,
        to: e.to,
        style: e.style,
        label: e.label,
        path,
        labelX: sx + 36,
        labelY: (sy + ey) / 2,
        isSelfLoop: true,
      })
      continue
    }

    if (horizontal) {
      const goingRight = dst.x + dst.width / 2 >= src.x + src.width / 2
      const x1 = goingRight ? src.x + src.width : src.x
      const y1 = src.y + src.height / 2
      const x2 = goingRight ? dst.x : dst.x + dst.width
      const y2 = dst.y + dst.height / 2
      const dx = Math.max(36, Math.abs(x2 - x1) * 0.48)
      const cx1 = goingRight ? x1 + dx : x1 - dx
      const cx2 = goingRight ? x2 - dx : x2 + dx
      const path = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`
      layoutEdges.push({
        id: e.id,
        from: e.from,
        to: e.to,
        style: e.style,
        label: e.label,
        path,
        labelX: Math.round((x1 + x2) / 2),
        labelY: Math.round((y1 + y2) / 2),
        isSelfLoop: false,
      })
    } else {
      const goingDown = dst.y + dst.height / 2 >= src.y + src.height / 2
      const x1 = src.x + src.width / 2
      const y1 = goingDown ? src.y + src.height : src.y
      const x2 = dst.x + dst.width / 2
      const y2 = goingDown ? dst.y : dst.y + dst.height
      const dy = Math.max(32, Math.abs(y2 - y1) * 0.48)
      const cy1 = goingDown ? y1 + dy : y1 - dy
      const cy2 = goingDown ? y2 - dy : y2 + dy
      const path = `M ${x1} ${y1} C ${x1} ${cy1}, ${x2} ${cy2}, ${x2} ${y2}`
      layoutEdges.push({
        id: e.id,
        from: e.from,
        to: e.to,
        style: e.style,
        label: e.label,
        path,
        labelX: Math.round((x1 + x2) / 2),
        labelY: Math.round((y1 + y2) / 2),
        isSelfLoop: false,
      })
    }
  }

  let minX = 0
  let minY = 0
  let maxX = 320
  let maxY = 200
  if (layoutNodes.length > 0) {
    minX = Infinity
    minY = Infinity
    maxX = -Infinity
    maxY = -Infinity
    for (const ln of layoutNodes) {
      minX = Math.min(minX, ln.x)
      minY = Math.min(minY, ln.y)
      maxX = Math.max(maxX, ln.x + ln.width)
      maxY = Math.max(maxY, ln.y + ln.height)
    }
  }

  return {
    nodes: layoutNodes,
    nodeMap,
    edges: layoutEdges,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    },
  }
}
