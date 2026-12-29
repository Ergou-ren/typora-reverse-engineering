import { describe, expect, it } from 'vitest'
import {
  addSequenceMessage,
  addSequenceNote,
  addSequenceParticipant,
  deleteSequenceParticipant,
  deleteSequenceStep,
  layoutSequence,
  moveSequenceParticipant,
  moveSequenceStep,
  parseSequence,
  serializeSequence,
  swapSequenceMessageEndpoints,
  toggleSequenceAutonumber,
  updateSequenceMessage,
  updateSequenceNote,
  updateSequenceParticipant,
  type SequenceArrowType,
} from './mermaidSequence'

const DEMO_SECTION_9_2 = [
  'sequenceDiagram',
  '  participant U as 用户',
  '  participant UI as 终端卡片底栏',
  '  participant S as Settings Store',
  '  participant X as xterm.js 实例',
  '  U->>UI: 点击「深炭」色点',
  "  UI->>S: setSettings({ terminal.surfaceTone: 'slate' })",
  '  S-->>X: MutationObserver / 订阅通知',
  '  X->>X: 热更新 options.theme + fitAddon.fit()',
  '  Note over X: 零 PTY 重建、零清屏、零断连',
].join('\n')

describe('mermaidSequence parser, serializer, mutators, and layout (Issue #313)', () => {
  it('parses Pica-全组件演示文档.md §9.2 cleanly and round-trips byte-for-byte', () => {
    const parsed = parseSequence(DEMO_SECTION_9_2)
    expect(parsed.supported).toBe(true)
    if (!parsed.supported) return

    expect(parsed.diagramKind).toBe('sequenceDiagram')
    expect(parsed.model.autonumber).toBe(false)
    expect(parsed.model.participants).toEqual([
      { id: 'U', label: '用户', kind: 'participant', explicit: true },
      { id: 'UI', label: '终端卡片底栏', kind: 'participant', explicit: true },
      { id: 'S', label: 'Settings Store', kind: 'participant', explicit: true },
      { id: 'X', label: 'xterm.js 实例', kind: 'participant', explicit: true },
    ])
    expect(parsed.model.steps).toHaveLength(5)
    // Message label with embedded ':' must remain completely intact
    expect(parsed.model.steps[1]).toMatchObject({
      kind: 'message',
      from: 'UI',
      to: 'S',
      arrow: '->>',
      label: "setSettings({ terminal.surfaceTone: 'slate' })",
    })
    // Self-message
    expect(parsed.model.steps[3]).toMatchObject({
      kind: 'message',
      from: 'X',
      to: 'X',
      arrow: '->>',
      label: '热更新 options.theme + fitAddon.fit()',
    })
    // Note over single participant
    expect(parsed.model.steps[4]).toMatchObject({
      kind: 'note',
      placement: 'over',
      participants: ['X'],
      text: '零 PTY 重建、零清屏、零断连',
    })

    // 1-based line maps
    expect(parsed.participantLines).toEqual({ U: 2, UI: 3, S: 4, X: 5 })
    expect(parsed.stepLines).toEqual({
      's-1': 6,
      's-2': 7,
      's-3': 8,
      's-4': 9,
      's-5': 10,
    })

    // Byte-for-byte round-trip
    const serialized = serializeSequence(parsed.model)
    expect(serialized.source).toBe(DEMO_SECTION_9_2)
    expect(serialized.participantLines).toEqual(parsed.participantLines)
    expect(serialized.stepLines).toEqual(parsed.stepLines)
  })

  it('supports autonumber, actor/participant declarations, implicit participants, all 6 arrows, and all 4 Note forms', () => {
    const arrows: SequenceArrowType[] = ['->>', '-->>', '->', '-->', '-x', '--x']
    const src = [
      'sequenceDiagram',
      '  %% Leading comment',
      '  autonumber',
      '  actor Client as 浏览器',
      '  participant API',
      ...arrows.map((a, idx) => `  Client${a}API: Step ${idx + 1}`),
      '  API-->>DB: Query implicit DB',
      '  Note left of Client: Left note',
      '  Note right of DB: Right note',
      '  Note over Client,API: Span note',
      '  Note over API: Single span',
    ].join('\n')

    const parsed = parseSequence(src)
    expect(parsed.supported).toBe(true)
    if (!parsed.supported) return

    expect(parsed.model.autonumber).toBe(true)
    expect(parsed.model.participants).toEqual([
      { id: 'Client', label: '浏览器', kind: 'actor', explicit: true },
      { id: 'API', label: 'API', kind: 'participant', explicit: true },
      { id: 'DB', label: 'DB', kind: 'participant', explicit: false },
    ])
    expect(parsed.model.steps).toHaveLength(11)
    for (let i = 0; i < arrows.length; i++) {
      expect(parsed.model.steps[i]).toMatchObject({
        kind: 'message',
        from: 'Client',
        to: 'API',
        arrow: arrows[i],
        label: `Step ${i + 1}`,
      })
    }
    expect(parsed.model.steps[7]).toMatchObject({
      kind: 'note',
      placement: 'left of',
      participants: ['Client'],
      text: 'Left note',
    })
    expect(parsed.model.steps[8]).toMatchObject({
      kind: 'note',
      placement: 'right of',
      participants: ['DB'],
      text: 'Right note',
    })
    expect(parsed.model.steps[9]).toMatchObject({
      kind: 'note',
      placement: 'over',
      participants: ['Client', 'API'],
      text: 'Span note',
    })

    // Round-trip re-parse yields identical model (with explicit participants)
    const serialized = serializeSequence(parsed.model)
    expect(serialized.source).toContain('  autonumber')
    expect(serialized.source).toContain('  actor Client as 浏览器')
    expect(serialized.source).toContain('  Note over Client,API: Span note')
    const reparsed = parseSequence(serialized.source)
    expect(reparsed.supported).toBe(true)
    if (!reparsed.supported) return
    expect(reparsed.model.autonumber).toBe(true)
    expect(reparsed.model.steps).toEqual(parsed.model.steps)
  })

  it('safely falls back to advanced_syntax on unsupported directives, activation shorthands, and special arrows', () => {
    const advancedSamples = [
      'sequenceDiagram\n  loop Every minute\n    A->>B: Ping\n  end',
      'sequenceDiagram\n  alt Success\n    A->>B: OK\n  else Error\n    A->>B: Fail\n  end',
      'sequenceDiagram\n  opt Extra\n    A->>B: Optional\n  end',
      'sequenceDiagram\n  par Parallel\n    A->>B: One\n  and\n    A->>C: Two\n  end',
      'sequenceDiagram\n  critical DB tx\n    A->>B: Write\n  end',
      'sequenceDiagram\n  break Failure\n    A->>B: Abort\n  end',
      'sequenceDiagram\n  rect rgb(200, 200, 200)\n    A->>B: Highlight\n  end',
      'sequenceDiagram\n  box Purple Team\n    participant A\n  end',
      'sequenceDiagram\n  A->>B: Call\n  activate B\n  deactivate B',
      'sequenceDiagram\n  A->>+B: Activate shorthand\n  B-->>-A: Deactivate shorthand',
      'sequenceDiagram\n  create participant B\n  A->>B: Hello',
      'sequenceDiagram\n  destroy B\n  A->>B: Bye',
      'sequenceDiagram\n  link A: Dashboard @ https://example.com',
      'sequenceDiagram\n  links A: {"Dashboard": "https://example.com"}',
      '%%{init: {"theme": "dark"}}%%\nsequenceDiagram\n  A->>B: Init',
      'sequenceDiagram\n  A<<->>B: Bidirectional',
      'sequenceDiagram\n  A-)B: Async open',
      'sequenceDiagram\n  Note over A\n    Multi-line note\n  end',
    ]

    for (const sample of advancedSamples) {
      const res = parseSequence(sample)
      expect(res.supported, `Expected fallback for:\n${sample}`).toBe(false)
      if (!res.supported) {
        expect(res.reason, `Expected advanced_syntax for:\n${sample}`).toBe('advanced_syntax')
        expect(res.diagramKind).toBe('sequenceDiagram')
      }
    }
  })

  it('distinguishes empty and non-sequence diagrams cleanly', () => {
    expect(parseSequence('   \n  ')).toMatchObject({ supported: false, reason: 'empty' })
    expect(parseSequence('flowchart LR\n  A --> B')).toMatchObject({
      supported: false,
      reason: 'unsupported_diagram',
      diagramKind: 'flowchart',
    })
    expect(parseSequence('stateDiagram-v2\n  [*] --> Idle')).toMatchObject({
      supported: false,
      reason: 'unsupported_diagram',
      diagramKind: 'stateDiagram-v2',
    })
  })

  it('supports all immutable mutators including cascading participant deletion and empty bootstrap', () => {
    // Empty diagram bootstrap via addSequenceMessage & addSequenceNote
    const emptyParsed = parseSequence('sequenceDiagram')
    expect(emptyParsed.supported).toBe(true)
    if (!emptyParsed.supported) return

    let model = emptyParsed.model
    const msgRes = addSequenceMessage(model, { label: 'Bootstrap' })
    model = msgRes.model
    expect(model.participants.map((p) => p.id)).toEqual(['P1', 'P2'])
    expect(model.steps).toHaveLength(1)

    const pRes = addSequenceParticipant(model, { label: 'Cache', kind: 'actor' })
    model = pRes.model
    expect(pRes.participantId).toBe('P3')

    model = updateSequenceParticipant(model, 'P3', { label: 'Redis Cache' })
    expect(model.participants[2]).toMatchObject({ label: 'Redis Cache', kind: 'actor' })

    // Reorder participant left
    model = moveSequenceParticipant(model, 'P3', -1)
    expect(model.participants.map((p) => p.id)).toEqual(['P1', 'P3', 'P2'])

    // Add spanning note over P1,P3
    const noteRes = addSequenceNote(model, {
      placement: 'over',
      participants: ['P1', 'P3'],
      text: 'Shared span',
    })
    model = noteRes.model
    expect(model.steps).toHaveLength(2)

    // Move note up & swap message endpoints & toggle autonumber
    model = moveSequenceStep(model, noteRes.stepId, -1)
    expect(model.steps[0].id).toBe(noteRes.stepId)
    model = swapSequenceMessageEndpoints(model, msgRes.stepId)
    expect(model.steps[1]).toMatchObject({ kind: 'message', from: 'P2', to: 'P1' })
    model = updateSequenceMessage(model, msgRes.stepId, { arrow: '--x', label: 'Timeout' })
    expect(model.steps[1]).toMatchObject({ arrow: '--x', label: 'Timeout' })
    model = toggleSequenceAutonumber(model)
    expect(model.autonumber).toBe(true)

    // Changing note placement from 'over' [P1, P3] to 'left of' trims to 1 target
    const leftNoteModel = updateSequenceNote(model, noteRes.stepId, { placement: 'left of' })
    expect(leftNoteModel.steps[0]).toMatchObject({ placement: 'left of', participants: ['P1'] })

    // Deleting P1 removes P2--xP1 message and collapses [P1,P3] note down to [P3]
    const afterDelP1 = deleteSequenceParticipant(model, 'P1')
    expect(afterDelP1.participants.map((p) => p.id)).toEqual(['P3', 'P2'])
    expect(afterDelP1.steps).toHaveLength(1)
    expect(afterDelP1.steps[0]).toMatchObject({ kind: 'note', participants: ['P3'] })

    // Deleting the remaining step leaves 0 steps
    const afterDelStep = deleteSequenceStep(afterDelP1, afterDelP1.steps[0].id)
    expect(afterDelStep.steps).toHaveLength(0)
  })

  it('computes deterministic positive layout coordinates, autonumber indices, self-loop paths, and left-note shifting', () => {
    const src = [
      'sequenceDiagram',
      '  autonumber',
      '  participant A as Alice',
      '  participant B as Bob',
      '  Note left of A: Wide left note outside column A',
      '  A->>B: Hello',
      '  B->>B: Self check',
      '  Note over A,B: Spanning note',
      '  B-->>A: Done',
    ].join('\n')

    const parsed = parseSequence(src)
    expect(parsed.supported).toBe(true)
    if (!parsed.supported) return

    const layout = layoutSequence(parsed.model)
    expect(layout.participants).toHaveLength(2)
    expect(layout.steps).toHaveLength(5)

    // Left note triggers positive X shift so nothing clips into negative coordinates
    const leftNote = layout.steps[0]
    expect(leftNote.kind).toBe('note')
    if (leftNote.kind === 'note') {
      expect(leftNote.x).toBeGreaterThanOrEqual(32)
      expect(leftNote.x + leftNote.width).toBeLessThan(layout.participants[0].centerX)
    }

    // Autonumber increments ONLY on messages (1, 2, 3), skipping notes
    const m1 = layout.steps[1]
    const m2 = layout.steps[2]
    const m3 = layout.steps[4]
    expect(m1.kind === 'message' && m1.number).toBe(1)
    expect(m2.kind === 'message' && m2.number).toBe(2)
    expect(m2.kind === 'message' && m2.isSelf).toBe(true)
    expect(m2.kind === 'message' && m2.path).toContain('Q ')
    expect(m3.kind === 'message' && m3.number).toBe(3)
    expect(m3.kind === 'message' && m3.isDashed).toBe(true)

    // Positive finite bounds
    expect(layout.bounds.minX).toBeGreaterThanOrEqual(0)
    expect(layout.bounds.width).toBeGreaterThan(200)
    expect(layout.bounds.height).toBeGreaterThan(200)
  })
})
