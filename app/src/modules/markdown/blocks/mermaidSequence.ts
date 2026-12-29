// Pure zero-dependency Mermaid `sequenceDiagram` bidirectional parser,
// canonical serializer, immutable mutators, and deterministic layout engine
// (ADR 0022 Phase 2, Issue #313).

export type SequenceParticipantKind = 'participant' | 'actor'

export type SequenceArrowType = '->>' | '-->>' | '->' | '-->' | '-x' | '--x'

export type SequenceNotePlacement = 'left of' | 'right of' | 'over'

export interface SequenceParticipant {
  id: string
  label: string
  kind: SequenceParticipantKind
  explicit: boolean
}

export interface SequenceMessageStep {
  id: string
  kind: 'message'
  from: string
  to: string
  arrow: SequenceArrowType
  label: string
}

export interface SequenceNoteStep {
  id: string
  kind: 'note'
  placement: SequenceNotePlacement
  participants: [string] | [string, string]
  text: string
}

export type SequenceStep = SequenceMessageStep | SequenceNoteStep

export interface SequenceModel {
  autonumber: boolean
  participants: SequenceParticipant[]
  steps: SequenceStep[]
}

export type SequenceFallbackReason =
  'unsupported_diagram' | 'advanced_syntax' | 'parse_error' | 'empty'

export type SequenceParseResult =
  | {
      supported: true
      diagramKind: 'sequenceDiagram'
      model: SequenceModel
      participantLines: Record<string, number>
      stepLines: Record<string, number>
    }
  | {
      supported: false
      diagramKind: string
      reason: SequenceFallbackReason
      detail?: string
    }

export interface SerializeSequenceResult {
  source: string
  participantLines: Record<string, number>
  stepLines: Record<string, number>
}

export interface LayoutSequenceParticipant {
  id: string
  label: string
  kind: SequenceParticipantKind
  x: number
  y: number
  footerY: number
  width: number
  height: number
  centerX: number
  lifelineTopY: number
  lifelineBottomY: number
}

export interface LayoutSequenceMessageStep {
  id: string
  kind: 'message'
  from: string
  to: string
  arrow: SequenceArrowType
  label: string
  isSelf: boolean
  isDashed: boolean
  headKind: 'solid' | 'open' | 'cross'
  number: number | null
  path: string
  arrowY: number
  labelX: number
  labelY: number
  bandX: number
  bandY: number
  bandWidth: number
  bandHeight: number
}

export interface LayoutSequenceNoteStep {
  id: string
  kind: 'note'
  placement: SequenceNotePlacement
  participants: [string] | [string, string]
  text: string
  x: number
  y: number
  width: number
  height: number
  centerX: number
}

export type LayoutSequenceStep = LayoutSequenceMessageStep | LayoutSequenceNoteStep

export interface LayoutSequenceResult {
  participants: LayoutSequenceParticipant[]
  participantMap: Map<string, LayoutSequenceParticipant>
  steps: LayoutSequenceStep[]
  addParticipantPos: { x: number; y: number }
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number }
}

const ADVANCED_DIRECTIVE_RE =
  /^(?:loop|alt|else|opt|par|and|critical|option|break|rect|box|end|activate|deactivate|create|destroy|link|links|properties|details|title|accTitle|accDescr)\b/i

// Unsupported arrow operators or activation +/- shorthands (e.g. A->>+B, B-->>-A, A<<->>B, A-)B)
const UNSUPPORTED_ARROW_RE = /(?:<<-->>|<<->>|--\)|-\)|(?:-->>|--x|-->|->>|-x|->)\s*[+-])/

const SUPPORTED_MESSAGE_HEAD_RE =
  /^([^\s:,;<>()[\]{}]+?)\s*(-->>|--x|-->|->>|-x|->)\s*([^\s:,;<>()[\]{}]+)$/

const PARTICIPANT_ID_RE = /^[^\s:,;<>()[\]{}]+$/

function isValidParticipantId(raw: string): boolean {
  if (!raw || !PARTICIPANT_ID_RE.test(raw)) return false
  if (raw.startsWith('-') || raw.endsWith('-') || raw.startsWith('+') || raw.endsWith('+')) {
    return false
  }
  if (raw.includes('->') || raw.includes('-x')) return false
  return true
}

function sanitizeInlineText(raw: string): string {
  return raw.replace(/\r?\n/g, ' ').trim()
}

function detectFirstTokenKind(line: string): string {
  const token = line.split(/[\s{(:;]/)[0]?.trim()
  return token || 'unknown'
}

export function parseSequence(source: string): SequenceParseResult {
  const rawLines = source.split(/\r?\n/)
  let headerIdx = -1

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim()
    if (!trimmed) continue
    if (trimmed.startsWith('%%{')) {
      return {
        supported: false,
        diagramKind: 'sequenceDiagram',
        reason: 'advanced_syntax',
        detail: 'init directive',
      }
    }
    if (trimmed.startsWith('%%')) continue
    headerIdx = i
    if (!/^sequenceDiagram\s*;?$/.test(trimmed)) {
      const kind = detectFirstTokenKind(trimmed)
      return {
        supported: false,
        diagramKind: kind,
        reason: kind.toLowerCase() === 'sequencediagram' ? 'parse_error' : 'unsupported_diagram',
        detail: trimmed,
      }
    }
    break
  }

  if (headerIdx < 0) {
    return { supported: false, diagramKind: 'empty', reason: 'empty' }
  }

  let autonumber = false
  const participants: SequenceParticipant[] = []
  const participantMap = new Map<string, SequenceParticipant>()
  const steps: SequenceStep[] = []
  const participantLines: Record<string, number> = {}
  const stepLines: Record<string, number> = {}
  let stepSeq = 0

  const ensureParticipant = (
    id: string,
    lineNo: number,
    explicitOpts?: { kind: SequenceParticipantKind; label: string },
  ): void => {
    const existing = participantMap.get(id)
    if (!existing) {
      const created: SequenceParticipant = {
        id,
        label: explicitOpts ? explicitOpts.label : id,
        kind: explicitOpts ? explicitOpts.kind : 'participant',
        explicit: Boolean(explicitOpts),
      }
      participants.push(created)
      participantMap.set(id, created)
      participantLines[id] = lineNo
      return
    }
    if (explicitOpts) {
      existing.kind = explicitOpts.kind
      existing.label = explicitOpts.label
      existing.explicit = true
      participantLines[id] = lineNo
    }
  }

  for (let i = headerIdx + 1; i < rawLines.length; i++) {
    const lineNo = i + 1
    const trimmed = rawLines[i].trim()
    if (!trimmed) continue
    if (trimmed.startsWith('%%{')) {
      return {
        supported: false,
        diagramKind: 'sequenceDiagram',
        reason: 'advanced_syntax',
        detail: 'init directive',
      }
    }
    if (trimmed.startsWith('%%')) continue

    if (/^autonumber\b/i.test(trimmed)) {
      if (/^autonumber\s*;?$/i.test(trimmed)) {
        autonumber = true
        continue
      }
      return {
        supported: false,
        diagramKind: 'sequenceDiagram',
        reason: 'advanced_syntax',
        detail: trimmed,
      }
    }

    if (ADVANCED_DIRECTIVE_RE.test(trimmed)) {
      return {
        supported: false,
        diagramKind: 'sequenceDiagram',
        reason: 'advanced_syntax',
        detail: trimmed,
      }
    }

    // Participant or actor declaration
    const declMatch = trimmed.match(/^(participant|actor)\s+(.+)$/i)
    if (declMatch) {
      const kind = declMatch[1].toLowerCase() as SequenceParticipantKind
      const rest = declMatch[2].replace(/;\s*$/, '').trim()
      if (rest.includes('@{')) {
        return {
          supported: false,
          diagramKind: 'sequenceDiagram',
          reason: 'advanced_syntax',
          detail: trimmed,
        }
      }
      const asMatch = rest.match(/^(\S+)\s+as\s+(.+)$/i)
      if (asMatch) {
        const id = asMatch[1].trim()
        const alias = asMatch[2].trim()
        if (!isValidParticipantId(id) || !alias) {
          return {
            supported: false,
            diagramKind: 'sequenceDiagram',
            reason: 'advanced_syntax',
            detail: trimmed,
          }
        }
        ensureParticipant(id, lineNo, { kind, label: alias })
        continue
      }
      if (!isValidParticipantId(rest)) {
        return {
          supported: false,
          diagramKind: 'sequenceDiagram',
          reason: 'advanced_syntax',
          detail: trimmed,
        }
      }
      ensureParticipant(rest, lineNo, { kind, label: rest })
      continue
    }

    // Single-line Note
    if (/^note\b/i.test(trimmed)) {
      const noteMatch = trimmed.match(/^note\s+(left of|right of|over)\s+([^:]+?)\s*:\s*(.*)$/i)
      if (!noteMatch) {
        return {
          supported: false,
          diagramKind: 'sequenceDiagram',
          reason: 'advanced_syntax',
          detail: trimmed,
        }
      }
      const placement = noteMatch[1].toLowerCase() as SequenceNotePlacement
      const rawTargets = noteMatch[2]
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      if (rawTargets.length === 0) {
        return {
          supported: false,
          diagramKind: 'sequenceDiagram',
          reason: 'parse_error',
          detail: trimmed,
        }
      }
      if (placement !== 'over' && rawTargets.length !== 1) {
        return {
          supported: false,
          diagramKind: 'sequenceDiagram',
          reason: 'advanced_syntax',
          detail: trimmed,
        }
      }
      if (placement === 'over' && rawTargets.length > 2) {
        return {
          supported: false,
          diagramKind: 'sequenceDiagram',
          reason: 'advanced_syntax',
          detail: trimmed,
        }
      }
      for (const pid of rawTargets) {
        if (!isValidParticipantId(pid)) {
          return {
            supported: false,
            diagramKind: 'sequenceDiagram',
            reason: 'advanced_syntax',
            detail: trimmed,
          }
        }
        ensureParticipant(pid, lineNo)
      }
      const targets: [string] | [string, string] =
        rawTargets.length === 2 && rawTargets[0] !== rawTargets[1]
          ? [rawTargets[0], rawTargets[1]]
          : [rawTargets[0]]
      const stepId = `s-${++stepSeq}`
      steps.push({
        id: stepId,
        kind: 'note',
        placement,
        participants: targets,
        text: noteMatch[3].trim(),
      })
      stepLines[stepId] = lineNo
      continue
    }

    // Message line: split on first ':' so colons inside the label stay intact
    const colonIdx = trimmed.indexOf(':')
    if (colonIdx < 0) {
      return {
        supported: false,
        diagramKind: 'sequenceDiagram',
        reason: 'parse_error',
        detail: trimmed,
      }
    }
    const head = trimmed.slice(0, colonIdx).trim()
    const label = trimmed.slice(colonIdx + 1).trim()
    if (UNSUPPORTED_ARROW_RE.test(head)) {
      return {
        supported: false,
        diagramKind: 'sequenceDiagram',
        reason: 'advanced_syntax',
        detail: trimmed,
      }
    }
    const msgMatch = head.match(SUPPORTED_MESSAGE_HEAD_RE)
    if (!msgMatch) {
      return {
        supported: false,
        diagramKind: 'sequenceDiagram',
        reason: 'parse_error',
        detail: trimmed,
      }
    }
    const from = msgMatch[1].trim()
    const arrow = msgMatch[2] as SequenceArrowType
    const to = msgMatch[3].trim()
    if (!isValidParticipantId(from) || !isValidParticipantId(to)) {
      return {
        supported: false,
        diagramKind: 'sequenceDiagram',
        reason: 'advanced_syntax',
        detail: trimmed,
      }
    }
    ensureParticipant(from, lineNo)
    ensureParticipant(to, lineNo)
    const stepId = `s-${++stepSeq}`
    steps.push({
      id: stepId,
      kind: 'message',
      from,
      to,
      arrow,
      label,
    })
    stepLines[stepId] = lineNo
  }

  return {
    supported: true,
    diagramKind: 'sequenceDiagram',
    model: { autonumber, participants, steps },
    participantLines,
    stepLines,
  }
}

export function serializeSequence(model: SequenceModel): SerializeSequenceResult {
  const lines: string[] = ['sequenceDiagram']
  const participantLines: Record<string, number> = {}
  const stepLines: Record<string, number> = {}

  if (model.autonumber) {
    lines.push('  autonumber')
  }

  for (const p of model.participants) {
    const cleanLabel = sanitizeInlineText(p.label)
    if (cleanLabel && cleanLabel !== p.id) {
      lines.push(`  ${p.kind} ${p.id} as ${cleanLabel}`)
    } else {
      lines.push(`  ${p.kind} ${p.id}`)
    }
    participantLines[p.id] = lines.length
  }

  for (const step of model.steps) {
    if (step.kind === 'message') {
      const cleanLabel = sanitizeInlineText(step.label)
      lines.push(
        cleanLabel.length > 0
          ? `  ${step.from}${step.arrow}${step.to}: ${cleanLabel}`
          : `  ${step.from}${step.arrow}${step.to}:`,
      )
      stepLines[step.id] = lines.length
    } else {
      const targets =
        step.placement === 'over' && step.participants.length === 2
          ? `${step.participants[0]},${step.participants[1]}`
          : step.participants[0]
      const cleanText = sanitizeInlineText(step.text)
      lines.push(
        cleanText.length > 0
          ? `  Note ${step.placement} ${targets}: ${cleanText}`
          : `  Note ${step.placement} ${targets}:`,
      )
      stepLines[step.id] = lines.length
    }
  }

  return { source: lines.join('\n'), participantLines, stepLines }
}

// ---------- Immutable mutators ----------

export function nextSequenceParticipantId(model: SequenceModel): string {
  const used = new Set(model.participants.map((p) => p.id))
  let n = 1
  while (used.has(`P${n}`)) n++
  return `P${n}`
}

function nextSequenceStepId(model: SequenceModel): string {
  const used = new Set(model.steps.map((s) => s.id))
  let n = model.steps.length + 1
  while (used.has(`s-${n}`)) n++
  return `s-${n}`
}

export function toggleSequenceAutonumber(model: SequenceModel): SequenceModel {
  return { ...model, autonumber: !model.autonumber }
}

export function addSequenceParticipant(
  model: SequenceModel,
  opts?: { label?: string; kind?: SequenceParticipantKind },
): { model: SequenceModel; participantId: string } {
  const participantId = nextSequenceParticipantId(model)
  const label = sanitizeInlineText(opts?.label ?? '') || participantId
  const participant: SequenceParticipant = {
    id: participantId,
    label,
    kind: opts?.kind ?? 'participant',
    explicit: true,
  }
  return {
    model: { ...model, participants: [...model.participants, participant] },
    participantId,
  }
}

export function updateSequenceParticipant(
  model: SequenceModel,
  participantId: string,
  patch: { label?: string; kind?: SequenceParticipantKind },
): SequenceModel {
  return {
    ...model,
    participants: model.participants.map((p) => {
      if (p.id !== participantId) return p
      const nextLabel =
        patch.label !== undefined ? sanitizeInlineText(patch.label) || p.id : p.label
      return {
        ...p,
        label: nextLabel,
        kind: patch.kind ?? p.kind,
        explicit: true,
      }
    }),
  }
}

export function moveSequenceParticipant(
  model: SequenceModel,
  participantId: string,
  delta: -1 | 1,
): SequenceModel {
  const idx = model.participants.findIndex((p) => p.id === participantId)
  if (idx < 0) return model
  const targetIdx = idx + delta
  if (targetIdx < 0 || targetIdx >= model.participants.length) return model
  const next = [...model.participants]
  const [moved] = next.splice(idx, 1)
  next.splice(targetIdx, 0, moved)
  return { ...model, participants: next }
}

export function deleteSequenceParticipant(
  model: SequenceModel,
  participantId: string,
): SequenceModel {
  const nextParticipants = model.participants.filter((p) => p.id !== participantId)
  const nextSteps: SequenceStep[] = []
  for (const step of model.steps) {
    if (step.kind === 'message') {
      if (step.from === participantId || step.to === participantId) continue
      nextSteps.push(step)
    } else {
      const remaining = step.participants.filter((id) => id !== participantId)
      if (remaining.length === 0) continue
      nextSteps.push({
        ...step,
        participants: remaining.length === 2 ? [remaining[0], remaining[1]] : [remaining[0]],
      })
    }
  }
  return { ...model, participants: nextParticipants, steps: nextSteps }
}

export function addSequenceMessage(
  model: SequenceModel,
  opts?: {
    from?: string
    to?: string
    arrow?: SequenceArrowType
    label?: string
  },
): { model: SequenceModel; stepId: string } {
  let working = model
  if (working.participants.length === 0) {
    working = addSequenceParticipant(working).model
    working = addSequenceParticipant(working).model
  }
  const from =
    opts?.from && working.participants.some((p) => p.id === opts.from)
      ? opts.from
      : working.participants[0].id
  const fallbackTo =
    working.participants.find((p) => p.id !== from)?.id ?? working.participants[0].id
  const to = opts?.to && working.participants.some((p) => p.id === opts.to) ? opts.to : fallbackTo
  const stepId = nextSequenceStepId(working)
  const step: SequenceMessageStep = {
    id: stepId,
    kind: 'message',
    from,
    to,
    arrow: opts?.arrow ?? '->>',
    label: sanitizeInlineText(opts?.label ?? ''),
  }
  return {
    model: { ...working, steps: [...working.steps, step] },
    stepId,
  }
}

export function updateSequenceMessage(
  model: SequenceModel,
  stepId: string,
  patch: {
    from?: string
    to?: string
    arrow?: SequenceArrowType
    label?: string
  },
): SequenceModel {
  return {
    ...model,
    steps: model.steps.map((s) => {
      if (s.id !== stepId || s.kind !== 'message') return s
      return {
        ...s,
        from: patch.from ?? s.from,
        to: patch.to ?? s.to,
        arrow: patch.arrow ?? s.arrow,
        label: patch.label !== undefined ? sanitizeInlineText(patch.label) : s.label,
      }
    }),
  }
}

export function swapSequenceMessageEndpoints(model: SequenceModel, stepId: string): SequenceModel {
  return {
    ...model,
    steps: model.steps.map((s) => {
      if (s.id !== stepId || s.kind !== 'message') return s
      return { ...s, from: s.to, to: s.from }
    }),
  }
}

export function addSequenceNote(
  model: SequenceModel,
  opts?: {
    placement?: SequenceNotePlacement
    participants?: [string] | [string, string]
    text?: string
  },
): { model: SequenceModel; stepId: string } {
  let working = model
  if (working.participants.length === 0) {
    working = addSequenceParticipant(working).model
  }
  const placement = opts?.placement ?? 'over'
  const validIds = new Set(working.participants.map((p) => p.id))
  const rawTargets = (opts?.participants ?? [working.participants[0].id]).filter((id) =>
    validIds.has(id),
  )
  const firstId = rawTargets[0] ?? working.participants[0].id
  const targets: [string] | [string, string] =
    placement === 'over' && rawTargets.length === 2 && rawTargets[1] !== firstId
      ? [firstId, rawTargets[1]]
      : [firstId]
  const stepId = nextSequenceStepId(working)
  const step: SequenceNoteStep = {
    id: stepId,
    kind: 'note',
    placement,
    participants: targets,
    text: sanitizeInlineText(opts?.text ?? ''),
  }
  return {
    model: { ...working, steps: [...working.steps, step] },
    stepId,
  }
}

export function updateSequenceNote(
  model: SequenceModel,
  stepId: string,
  patch: {
    placement?: SequenceNotePlacement
    participants?: [string] | [string, string]
    text?: string
  },
): SequenceModel {
  return {
    ...model,
    steps: model.steps.map((s) => {
      if (s.id !== stepId || s.kind !== 'note') return s
      const nextPlacement = patch.placement ?? s.placement
      const rawTargets = patch.participants ?? s.participants
      const p0 = rawTargets[0] ?? s.participants[0]
      const nextTargets: [string] | [string, string] =
        nextPlacement === 'over' && rawTargets.length === 2 && rawTargets[1] && rawTargets[1] !== p0
          ? [p0, rawTargets[1]]
          : [p0]
      return {
        ...s,
        placement: nextPlacement,
        participants: nextTargets,
        text: patch.text !== undefined ? sanitizeInlineText(patch.text) : s.text,
      }
    }),
  }
}

export function moveSequenceStep(
  model: SequenceModel,
  stepId: string,
  delta: -1 | 1,
): SequenceModel {
  const idx = model.steps.findIndex((s) => s.id === stepId)
  if (idx < 0) return model
  const targetIdx = idx + delta
  if (targetIdx < 0 || targetIdx >= model.steps.length) return model
  const next = [...model.steps]
  const [moved] = next.splice(idx, 1)
  next.splice(targetIdx, 0, moved)
  return { ...model, steps: next }
}

export function deleteSequenceStep(model: SequenceModel, stepId: string): SequenceModel {
  return {
    ...model,
    steps: model.steps.filter((s) => s.id !== stepId),
  }
}

// ---------- Deterministic layout engine ----------

function estimateTextWidth(text: string): number {
  let w = 0
  for (const ch of text) {
    w += ch.charCodeAt(0) > 0x2e7f ? 13 : 7.4
  }
  return w
}

function classifyArrow(arrow: SequenceArrowType): {
  isDashed: boolean
  headKind: 'solid' | 'open' | 'cross'
} {
  const isDashed = arrow.startsWith('--')
  if (arrow === '-x' || arrow === '--x') return { isDashed, headKind: 'cross' }
  if (arrow === '->' || arrow === '-->') return { isDashed, headKind: 'open' }
  return { isDashed, headKind: 'solid' }
}

export function layoutSequence(model: SequenceModel): LayoutSequenceResult {
  const headerY = 36
  const headerHeight = 46
  const colGap = 56
  const minCardW = 112
  const maxCardW = 196
  const padLeft = 48

  if (model.participants.length === 0) {
    return {
      participants: [],
      participantMap: new Map(),
      steps: [],
      addParticipantPos: { x: padLeft, y: headerY + 8 },
      bounds: { minX: 0, minY: 0, maxX: 280, maxY: 180, width: 280, height: 180 },
    }
  }

  // First pass: position participants sequentially from padLeft
  let curX = padLeft
  const rawParticipants = model.participants.map((p) => {
    const width = Math.round(
      Math.min(maxCardW, Math.max(minCardW, estimateTextWidth(p.label) + 34)),
    )
    const x = curX
    const centerX = Math.round(x + width / 2)
    curX += width + colGap
    return {
      id: p.id,
      label: p.label,
      kind: p.kind,
      x,
      y: headerY,
      width,
      height: headerHeight,
      centerX,
    }
  })

  const rawMap = new Map(rawParticipants.map((p) => [p.id, p]))
  const minColX = rawParticipants[0].x
  const lastParticipant = rawParticipants[rawParticipants.length - 1]
  const maxColRight = lastParticipant.x + lastParticipant.width

  // Second pass: lay out steps vertically and track min/max X extents (for Notes left/right and self-loops)
  const lifelineTopY = headerY + headerHeight
  let curY = lifelineTopY + 34
  let msgNum = 0
  let rawMinX = minColX
  let rawMaxX = maxColRight + 54 // room for dashed "+" button

  interface RawStepGeom {
    step: LayoutSequenceStep
    labelHalfW?: number
  }
  const rawSteps: RawStepGeom[] = []

  for (const step of model.steps) {
    if (step.kind === 'message') {
      const fromCol = rawMap.get(step.from)
      const toCol = rawMap.get(step.to)
      if (!fromCol || !toCol) continue
      msgNum += 1
      const number = model.autonumber ? msgNum : null
      const { isDashed, headKind } = classifyArrow(step.arrow)
      const isSelf = step.from === step.to

      if (isSelf) {
        const loopW = 54
        const loopH = 30
        const y1 = curY + 18
        const y2 = y1 + loopH
        const x = fromCol.centerX
        const r = 6
        const path = `M ${x} ${y1} L ${x + loopW - r} ${y1} Q ${x + loopW} ${y1} ${x + loopW} ${y1 + r} L ${x + loopW} ${y2 - r} Q ${x + loopW} ${y2} ${x + loopW - r} ${y2} L ${x} ${y2}`
        const labelX = Math.round(x + loopW / 2)
        const labelY = y1 - 14
        const labelW = Math.min(
          240,
          Math.max(60, estimateTextWidth(step.label) + (number ? 36 : 18)),
        )
        rawMinX = Math.min(rawMinX, labelX - labelW / 2)
        rawMaxX = Math.max(rawMaxX, x + loopW + 16, labelX + labelW / 2)
        rawSteps.push({
          step: {
            id: step.id,
            kind: 'message',
            from: step.from,
            to: step.to,
            arrow: step.arrow,
            label: step.label,
            isSelf: true,
            isDashed,
            headKind,
            number,
            path,
            arrowY: y1,
            labelX,
            labelY,
            bandX: minColX - 16,
            bandY: curY - 6,
            bandWidth: maxColRight - minColX + 32,
            bandHeight: 62,
          },
        })
        curY += 74
      } else {
        const arrowY = curY + 26
        const path = `M ${fromCol.centerX} ${arrowY} L ${toCol.centerX} ${arrowY}`
        const labelX = Math.round((fromCol.centerX + toCol.centerX) / 2)
        const labelY = arrowY - 14
        const labelW = Math.min(
          260,
          Math.max(60, estimateTextWidth(step.label) + (number ? 36 : 18)),
        )
        rawMinX = Math.min(rawMinX, labelX - labelW / 2)
        rawMaxX = Math.max(rawMaxX, labelX + labelW / 2)
        rawSteps.push({
          step: {
            id: step.id,
            kind: 'message',
            from: step.from,
            to: step.to,
            arrow: step.arrow,
            label: step.label,
            isSelf: false,
            isDashed,
            headKind,
            number,
            path,
            arrowY,
            labelX,
            labelY,
            bandX: minColX - 16,
            bandY: curY - 6,
            bandWidth: maxColRight - minColX + 32,
            bandHeight: 48,
          },
        })
        curY += 58
      }
    } else {
      const p0 = rawMap.get(step.participants[0])
      if (!p0) continue
      const p1 = step.participants[1] ? rawMap.get(step.participants[1]) : undefined
      const estW = estimateTextWidth(step.text || 'Note') + 28
      let noteW = Math.round(Math.min(280, Math.max(116, estW)))
      let noteX = Math.round(p0.centerX - noteW / 2)

      if (step.placement === 'left of') {
        noteX = Math.round(p0.centerX - noteW - 16)
      } else if (step.placement === 'right of') {
        noteX = Math.round(p0.centerX + 16)
      } else if (p1) {
        const leftCx = Math.min(p0.centerX, p1.centerX)
        const rightCx = Math.max(p0.centerX, p1.centerX)
        noteW = Math.round(Math.max(noteW, rightCx - leftCx + 72))
        noteX = Math.round((leftCx + rightCx) / 2 - noteW / 2)
      }

      const noteH = estW > 260 ? 48 : 36
      const noteY = curY + 4
      rawMinX = Math.min(rawMinX, noteX)
      rawMaxX = Math.max(rawMaxX, noteX + noteW)
      rawSteps.push({
        step: {
          id: step.id,
          kind: 'note',
          placement: step.placement,
          participants: step.participants,
          text: step.text,
          x: noteX,
          y: noteY,
          width: noteW,
          height: noteH,
          centerX: Math.round(noteX + noteW / 2),
        },
      })
      curY += noteH + 24
    }
  }

  // Ensure all coordinates stay strictly positive (>= 32) even when Note left of first participant exists
  const shiftX = rawMinX < 32 ? Math.ceil(32 - rawMinX) : 0
  const lifelineBottomY = Math.max(lifelineTopY + 72, curY + 14)
  const footerY = lifelineBottomY

  const participants: LayoutSequenceParticipant[] = rawParticipants.map((p) => ({
    ...p,
    x: p.x + shiftX,
    centerX: p.centerX + shiftX,
    footerY,
    lifelineTopY,
    lifelineBottomY,
  }))
  const participantMap = new Map(participants.map((p) => [p.id, p]))

  const steps: LayoutSequenceStep[] = rawSteps.map(({ step }) => {
    if (step.kind === 'note') {
      return {
        ...step,
        x: step.x + shiftX,
        centerX: step.centerX + shiftX,
      }
    }
    if (shiftX === 0) return step
    const fromCol = participantMap.get(step.from)!
    const toCol = participantMap.get(step.to)!
    if (step.isSelf) {
      const loopW = 54
      const loopH = 30
      const y1 = step.arrowY
      const y2 = y1 + loopH
      const x = fromCol.centerX
      const r = 6
      return {
        ...step,
        path: `M ${x} ${y1} L ${x + loopW - r} ${y1} Q ${x + loopW} ${y1} ${x + loopW} ${y1 + r} L ${x + loopW} ${y2 - r} Q ${x + loopW} ${y2} ${x + loopW - r} ${y2} L ${x} ${y2}`,
        labelX: step.labelX + shiftX,
        bandX: step.bandX + shiftX,
      }
    }
    return {
      ...step,
      path: `M ${fromCol.centerX} ${step.arrowY} L ${toCol.centerX} ${step.arrowY}`,
      labelX: step.labelX + shiftX,
      bandX: step.bandX + shiftX,
    }
  })

  const lastShifted = participants[participants.length - 1]
  const addParticipantPos = {
    x: lastShifted.x + lastShifted.width + 18,
    y: headerY + Math.round((headerHeight - 30) / 2),
  }

  const minX = Math.max(0, Math.floor(rawMinX + shiftX - 16))
  const minY = Math.max(0, headerY - 24)
  const maxX = Math.ceil(rawMaxX + shiftX + 24)
  const maxY = footerY + headerHeight + 28

  return {
    participants,
    participantMap,
    steps,
    addParticipantPos,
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
