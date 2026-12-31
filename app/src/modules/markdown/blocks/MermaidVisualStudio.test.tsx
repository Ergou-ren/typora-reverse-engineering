// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from '../syntax'
import { docPathField, setDocPath } from '../docState'
import { blockField } from './field'
import { resetAgentHandoffForTest } from '../../../shell/agentHandoff'
import { getAntigravityState, resetAntigravityStoreForTest } from '../../../shell/antigravityStore'
import { getUi, setUi } from '../../../shell/uiStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const renderMermaidMock =
  vi.fn<(src: string) => Promise<{ ok: boolean; svg?: string; error?: string }>>()
const cachedMermaidSvgMock = vi.fn<(src: string) => string | undefined>()

vi.mock('../mermaidrender', () => ({
  renderMermaid: (src: string) => renderMermaidMock(src),
  cachedMermaidSvg: (src: string) => cachedMermaidSvgMock(src),
  debounce: <T extends () => void>(fn: T) => fn,
}))

import { MermaidVisualStudio, type MermaidVisualStudioProps } from './MermaidVisualStudio'
import { openMermaidVisualStudio } from './mermaidStudioHost'
import { findMermaidBlockMeta, replaceMermaidBlockSource } from './mermaid'
import { buildMermaidOptimizeRequest } from './mermaidAgentHandoff'

function mountStudio(props: Partial<MermaidVisualStudioProps> = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root: Root = createRoot(container)
  const onApply = vi.fn()
  const onClose = vi.fn()
  const onExportSvg = vi.fn()
  const merged: MermaidVisualStudioProps = {
    initialSource: 'flowchart LR\n  A[Start] --> B[End]',
    onApply,
    onClose,
    onExportSvg,
    ...props,
  }
  act(() => {
    root.render(<MermaidVisualStudio {...merged} />)
  })
  return {
    container,
    onApply,
    onClose,
    onExportSvg,
    unmount() {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function createMarkdownView(
  doc: string,
  readOnly = false,
): {
  view: EditorView
  parent: HTMLDivElement
} {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const extensions = [
    history(),
    markdown({ extensions: [GFM, ...workbenchSyntaxExtensions] }),
    blockField,
    ...(readOnly ? [EditorState.readOnly.of(true)] : []),
  ]
  const state = EditorState.create({
    doc,
    selection: { anchor: 0 },
    extensions,
  })
  const view = new EditorView({ state, parent })
  return { view, parent }
}

describe('MermaidVisualStudio & CM6 hover pill (Issue #311)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    renderMermaidMock.mockReset()
    cachedMermaidSvgMock.mockReset()
    cachedMermaidSvgMock.mockReturnValue(undefined)
    renderMermaidMock.mockImplementation(async (src: string) => {
      if (src.includes('%%ERROR%%')) {
        return { ok: false, error: 'Syntax error in mermaid diagram' }
      }
      return {
        ok: true,
        svg: `<svg id="wbmm2" width="100%" style="max-width: 450px;" viewBox="-50 -10 450 269" data-fallback-svg="${src.length}"><style>#wbmm2{font-family:sans-serif;}</style><rect /></svg>`,
      }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('renders Scheme 3 dual-pane studio, adds nodes/downstream/edges, changes shapes/direction, and syncs live source', () => {
    const { container, onApply, unmount } = mountStudio()

    expect(container.querySelector('[role="dialog"][aria-modal="true"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-studio-node]').length).toBe(2)

    // Flowchart edges SVG uses explicit pixel dimensions derived from layout.bounds (never 1x1)
    const edgesSvg = container.querySelector('.wb-ms-edges-svg') as SVGElement
    expect(Number(edgesSvg.getAttribute('width'))).toBeGreaterThan(100)
    expect(Number(edgesSvg.getAttribute('height'))).toBeGreaterThan(100)

    // Click node A -> shows floating micro property bar + highlights source line
    const nodeA = container.querySelector('[data-studio-node="A"]') as HTMLElement
    act(() => {
      nodeA.click()
    })
    expect(container.querySelector('[data-testid="mermaid-node-propbar"]')).toBeTruthy()
    expect(
      container.querySelector('[data-testid="mermaid-source-line-hint"]')?.textContent,
    ).toContain('A[Start] --> B[End]')

    // Switch node A shape to diamond
    const diamondBtn = container.querySelector(
      '[data-testid="mermaid-node-propbar"] [data-shape-option="diamond"]',
    ) as HTMLButtonElement
    act(() => {
      diamondBtn.click()
    })
    const textarea = container.querySelector(
      '[data-testid="mermaid-studio-source"]',
    ) as HTMLTextAreaElement
    expect(textarea.value).toContain('A{"Start"}')

    // Change direction LR -> TD
    const dirSelect = container.querySelector(
      '[data-testid="mermaid-studio-direction"]',
    ) as HTMLSelectElement
    act(() => {
      dirSelect.value = 'TD'
      dirSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(textarea.value).toMatch(/^flowchart TD/)

    // Click outer "+" downstream button on node B
    const addDownstreamBtn = container.querySelector(
      '[data-add-downstream="B"]',
    ) as HTMLButtonElement
    act(() => {
      addDownstreamBtn.click()
    })
    expect(container.querySelectorAll('[data-studio-node]').length).toBe(3)
    expect(textarea.value).toContain('B --> C')

    // Blur inline input to exit editing mode, then test Undo & Redo
    const inlineInput = container.querySelector('.wb-ms-node-input') as HTMLInputElement | null
    if (inlineInput) {
      act(() => {
        inlineInput.blur()
      })
    }

    const undoBtn = container.querySelector('[data-action="studio-undo"]') as HTMLButtonElement
    const redoBtn = container.querySelector('[data-action="studio-redo"]') as HTMLButtonElement
    expect(undoBtn.disabled).toBe(false)
    act(() => {
      undoBtn.click()
    })
    expect(container.querySelectorAll('[data-studio-node]').length).toBe(2)
    expect(redoBtn.disabled).toBe(false)
    act(() => {
      redoBtn.click()
    })
    expect(container.querySelectorAll('[data-studio-node]').length).toBe(3)

    // Connect mode: connect A -> C
    const connectBtn = container.querySelector(
      '[data-action="studio-connect"]',
    ) as HTMLButtonElement
    act(() => {
      connectBtn.click()
    })
    expect(container.querySelector('[data-testid="mermaid-connect-banner"]')).toBeTruthy()
    act(() => {
      ;(container.querySelector('[data-studio-node="A"]') as HTMLElement).click()
    })
    act(() => {
      ;(container.querySelector('[data-studio-node="C"]') as HTMLElement).click()
    })
    expect(textarea.value).toContain('A --> C')

    // Edge property bar: switch selected edge to dashed & edit label in inspector
    expect(container.querySelector('[data-testid="mermaid-edge-propbar"]')).toBeTruthy()
    const dashedBtn = container.querySelector(
      '[data-testid="mermaid-edge-propbar"] [data-edge-style-option="dashed"]',
    ) as HTMLButtonElement
    act(() => {
      dashedBtn.click()
    })
    expect(textarea.value).toContain('A -.-> C')

    const editLabelBtn = container.querySelector(
      '[data-testid="mermaid-edge-propbar"] [data-action="edge-edit-label"]',
    ) as HTMLButtonElement
    expect(editLabelBtn).toBeTruthy()
    act(() => {
      editLabelBtn.click()
    })
    const edgeLabelInput = container.querySelector(
      '[data-testid="mermaid-edge-label-input"]',
    ) as HTMLInputElement
    expect(document.activeElement).toBe(edgeLabelInput)
    act(() => {
      setNativeValue(edgeLabelInput, 'fallback')
    })
    act(() => {
      edgeLabelInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(textarea.value).toContain('A -.->|fallback| C')

    // Apply emits exact current source
    const applyBtn = container.querySelector('[data-action="studio-apply"]') as HTMLButtonElement
    act(() => {
      applyBtn.click()
    })
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply.mock.calls[0][0]).toContain('A -.->|fallback| C')

    unmount()
  })

  it('supports multi-word spaces, empty-and-refill, IME guard, Escape revert, and single-step undo in inspector inputs', () => {
    const { container, onClose, unmount } = mountStudio()
    const textarea = container.querySelector(
      '[data-testid="mermaid-studio-source"]',
    ) as HTMLTextAreaElement

    // Select node A and edit label in inspector
    act(() => {
      ;(container.querySelector('[data-studio-node="A"]') as HTMLElement).click()
    })
    const nodeInput = container.querySelector(
      '[data-testid="mermaid-node-label-input"]',
    ) as HTMLInputElement
    expect(nodeInput.value).toBe('Start')

    // Clearing mid-edit must keep empty string (no bounce back) and NOT push undo history
    act(() => {
      setNativeValue(nodeInput, '')
    })
    expect(nodeInput.value).toBe('')
    expect(
      (container.querySelector('[data-action="studio-undo"]') as HTMLButtonElement).disabled,
    ).toBe(true)

    // Typing spaces mid-edit must keep trailing space cleanly
    act(() => {
      setNativeValue(nodeInput, 'API ')
    })
    expect(nodeInput.value).toBe('API ')

    // Chinese IME composing Enter must NOT commit prematurely
    act(() => {
      nodeInput.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      setNativeValue(nodeInput, 'API Gateway')
      nodeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(textarea.value).not.toContain('API Gateway')

    // Ending composition and pressing Enter commits ONCE
    act(() => {
      nodeInput.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      nodeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(textarea.value).toContain('A["API Gateway"]')

    // A single Undo click reverts the entire multi-character edit
    const undoBtn = container.querySelector('[data-action="studio-undo"]') as HTMLButtonElement
    expect(undoBtn.disabled).toBe(false)
    act(() => {
      undoBtn.click()
    })
    expect(textarea.value).toContain('A[Start] --> B[End]')
    expect(undoBtn.disabled).toBe(true)

    // Pressing Escape inside inspector input reverts draft without closing studio dialog
    const refreshedInput = container.querySelector(
      '[data-testid="mermaid-node-label-input"]',
    ) as HTMLInputElement
    act(() => {
      setNativeValue(refreshedInput, 'Unsaved Draft')
    })
    act(() => {
      refreshedInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(refreshedInput.value).toBe('Start')
    expect(onClose).not.toHaveBeenCalled()

    // Select edge and test edge label spaces + blur single-step commit/undo
    act(() => {
      ;(container.querySelector('[data-studio-edge]') as SVGElement).dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      )
    })
    const edgeInput = container.querySelector(
      '[data-testid="mermaid-edge-label-input"]',
    ) as HTMLInputElement
    act(() => {
      edgeInput.focus()
      setNativeValue(edgeInput, 'Retry ')
    })
    expect(edgeInput.value).toBe('Retry ')
    act(() => {
      setNativeValue(edgeInput, 'Retry Request')
    })
    act(() => {
      edgeInput.blur()
    })
    expect(textarea.value).toContain('A -->|Retry Request| B')
    act(() => {
      ;(container.querySelector('[data-action="studio-undo"]') as HTMLButtonElement).click()
    })
    expect(textarea.value).not.toContain('Retry Request')

    unmount()
  })

  it('syncs source textarea edits back to visual canvas and supports Node List tab deletion', () => {
    const { container, unmount } = mountStudio()
    const textarea = container.querySelector(
      '[data-testid="mermaid-studio-source"]',
    ) as HTMLTextAreaElement

    act(() => {
      setNativeValue(textarea, 'flowchart LR\n  X[Alpha] --> Y([Beta])\n  Y ==> Z{Gamma}')
      vi.advanceTimersByTime(220)
    })
    expect(container.querySelectorAll('[data-studio-node]').length).toBe(3)
    expect(container.querySelector('[data-studio-node="Y"]')?.getAttribute('data-shape')).toBe(
      'pill',
    )
    expect(container.querySelector('[data-studio-node="Z"]')?.getAttribute('data-shape')).toBe(
      'diamond',
    )

    // Switch to Node List tab and delete node Z
    const listTab = container.querySelector('[data-tab="list"]') as HTMLButtonElement
    act(() => {
      listTab.click()
    })
    const nodeList = container.querySelector('[data-testid="mermaid-studio-node-list"]')
    expect(nodeList).toBeTruthy()
    const deleteBtns = nodeList!.querySelectorAll('.wb-ms-prop-btn.is-danger')
    act(() => {
      ;(deleteBtns[2] as HTMLButtonElement).click()
    })
    expect(container.querySelectorAll('[data-studio-node]').length).toBe(2)

    unmount()
  })

  it('safely falls back for stateDiagram-v2, advanced sequenceDiagram (loop/alt), and subgraph without altering source, keeping last valid SVG on syntax error', async () => {
    // Renders cached Mermaid 12 SVG synchronously (0ms) with explicit pixel size and unique IDs
    const stateSource = 'stateDiagram-v2\n  [*] --> Idle\n  Idle --> Running'
    const cachedStateSvg =
      '<svg id="wbmm2" width="100%" style="max-width: 450px;" viewBox="-50 -10 450 269" data-fallback-svg="cached"><style>#wbmm2 .actor{stroke:#333;}</style><defs><marker id="arrowhead"><path d="M0,0 L10,5 L0,10 z"/></marker></defs><line marker-end="url(#arrowhead)" /></svg>'
    cachedMermaidSvgMock.mockImplementation((src) =>
      src === stateSource ? cachedStateSvg : undefined,
    )

    const { container, onApply, unmount } = mountStudio({ initialSource: stateSource })

    expect(container.querySelector('[data-testid="mermaid-fallback-banner"]')).toBeTruthy()
    expect(container.querySelector('[data-action="studio-add-node"]')).toBeNull()
    expect(container.querySelector('[data-action="studio-seq-add-participant"]')).toBeNull()

    // Immediate frame-0 render on cache hit — zero timer advance needed!
    const svgEl = container.querySelector('[data-fallback-svg]') as SVGElement
    expect(svgEl).toBeTruthy()
    expect(svgEl.getAttribute('width')).toBe('450')
    expect(svgEl.getAttribute('height')).toBe('269')
    expect(svgEl.getAttribute('id')).not.toBe('wbmm2')
    expect(svgEl.getAttribute('style') ?? '').not.toContain('max-width')
    const previewBox = container.querySelector(
      '[data-testid="mermaid-fallback-preview"]',
    ) as HTMLElement
    expect(previewBox.style.width).toBe('450px')
    expect(previewBox.style.height).toBe('269px')

    // Inject syntax error: previous valid SVG must stay rendered (no blank flicker)
    const textarea = container.querySelector(
      '[data-testid="mermaid-studio-source"]',
    ) as HTMLTextAreaElement
    await act(async () => {
      setNativeValue(textarea, `${stateSource}\n%%ERROR%%`)
      vi.advanceTimersByTime(220)
    })
    await act(async () => {
      vi.advanceTimersByTime(220)
      await Promise.resolve()
    })
    expect(container.querySelector('[data-fallback-svg]')).toBeTruthy()
    expect(container.querySelector('.wb-ms-status-dot.is-error')).toBeTruthy()

    // Subgraph advanced flowchart preserves original source verbatim
    unmount()
    const subSource = 'flowchart LR\n  subgraph Core\n    A --> B\n  end'
    const second = mountStudio({ initialSource: subSource })
    expect(second.container.querySelector('[data-testid="mermaid-fallback-banner"]')).toBeTruthy()
    act(() => {
      ;(second.container.querySelector('[data-action="studio-apply"]') as HTMLButtonElement).click()
    })
    expect(second.onApply).toHaveBeenCalledWith(subSource)
    second.unmount()

    // Advanced sequenceDiagram (loop / alt / activate) safely falls back & preserves source verbatim
    const advSeqSource = 'sequenceDiagram\n  loop Retry\n    A->>B: Ping\n  end'
    const third = mountStudio({ initialSource: advSeqSource })
    expect(third.container.querySelector('[data-testid="mermaid-fallback-banner"]')).toBeTruthy()
    expect(third.container.querySelector('[role="dialog"]')?.getAttribute('data-studio-mode')).toBe(
      'fallback',
    )
    act(() => {
      ;(third.container.querySelector('[data-action="studio-apply"]') as HTMLButtonElement).click()
    })
    expect(third.onApply).toHaveBeenCalledWith(advSeqSource)
    third.unmount()
    expect(onApply).not.toHaveBeenCalled()
  })

  it('opens Pica §9.2 sequenceDiagram directly into visual mode with CRUD, reorder, swap, autonumber, notes, IME/undo, and template switching (Issue #313)', () => {
    const demo92 = [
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

    const { container, onApply, onClose, unmount } = mountStudio({ initialSource: demo92 })

    // Opens directly into sequence visual mode (NOT fallback!)
    const dialog = container.querySelector('[role="dialog"]') as HTMLDivElement
    expect(dialog.getAttribute('data-studio-mode')).toBe('sequence')
    expect(container.querySelector('[data-testid="mermaid-fallback-banner"]')).toBeNull()
    expect(container.querySelector('[data-testid="mermaid-studio-sequence-badge"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-studio-participant]').length).toBe(4)
    expect(container.querySelectorAll('[data-studio-seq-message]').length).toBe(4)
    expect(container.querySelectorAll('[data-studio-seq-note]').length).toBe(1)

    // Sequence SVG uses explicit pixel dimensions (never 1x1 WebKit collapse)
    const seqSvg = container.querySelector('.wb-ms-seq-svg') as SVGElement
    expect(Number(seqSvg.getAttribute('width'))).toBeGreaterThan(200)
    expect(Number(seqSvg.getAttribute('height'))).toBeGreaterThan(200)

    const textarea = container.querySelector(
      '[data-testid="mermaid-studio-source"]',
    ) as HTMLTextAreaElement

    // Select participant U -> floating micro bar + line hint + actor toggle + move right
    act(() => {
      ;(container.querySelector('[data-studio-participant="U"]') as HTMLElement).click()
    })
    expect(container.querySelector('[data-testid="mermaid-seq-participant-propbar"]')).toBeTruthy()
    expect(
      container.querySelector('[data-testid="mermaid-source-line-hint"]')?.textContent,
    ).toContain('participant U as 用户')

    act(() => {
      ;(
        container.querySelector(
          '[data-testid="mermaid-seq-participant-propbar"] [data-participant-kind-option="actor"]',
        ) as HTMLButtonElement
      ).click()
    })
    expect(textarea.value).toContain('actor U as 用户')

    act(() => {
      ;(
        container.querySelector(
          '[data-testid="mermaid-seq-participant-propbar"] [data-action="seq-participant-right"]',
        ) as HTMLButtonElement
      ).click()
    })
    const orderedIds = Array.from(container.querySelectorAll('[data-studio-participant]')).map(
      (el) => el.getAttribute('data-studio-participant'),
    )
    expect(orderedIds).toEqual(['UI', 'U', 'S', 'X'])

    // Toggle Autonumber -> sequence numbers render on messages
    const autoBtn = container.querySelector(
      '[data-action="studio-seq-autonumber"]',
    ) as HTMLButtonElement
    act(() => {
      autoBtn.click()
    })
    expect(textarea.value).toContain('  autonumber')
    expect(container.querySelector('[data-testid="seq-autonum-s-1"]')?.textContent).toBe('1')
    expect(container.querySelector('[data-testid="seq-autonum-s-4"]')?.textContent).toBe('4')

    // Select message s-1 -> swap endpoints + change arrow to --x in inspector + edit label with IME guard
    act(() => {
      ;(container.querySelector('[data-studio-seq-message="s-1"]') as HTMLElement).click()
    })
    expect(container.querySelector('[data-testid="mermaid-seq-message-propbar"]')).toBeTruthy()
    act(() => {
      ;(
        container.querySelector(
          '[data-testid="mermaid-seq-message-propbar"] [data-action="seq-message-swap"]',
        ) as HTMLButtonElement
      ).click()
    })
    expect(textarea.value).toContain('UI->>U: 点击「深炭」色点')

    // Move message s-1 down -> selection follows moved step to s-2
    act(() => {
      ;(
        container.querySelector(
          '[data-testid="mermaid-seq-message-propbar"] [data-action="seq-step-down"]',
        ) as HTMLButtonElement
      ).click()
    })
    expect(
      container.querySelector('[data-studio-seq-message="s-2"]')?.classList.contains('is-selected'),
    ).toBe(true)

    const arrowSelect = container.querySelector(
      '[data-testid="mermaid-seq-msg-arrow"]',
    ) as HTMLSelectElement
    act(() => {
      arrowSelect.value = '--x'
      arrowSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(textarea.value).toContain('UI--xU: 点击「深炭」色点')

    // IME composing Enter inside message inspector input must NOT commit prematurely
    const msgInput = container.querySelector(
      '[data-testid="mermaid-seq-msg-label-input"]',
    ) as HTMLInputElement
    act(() => {
      msgInput.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      setNativeValue(msgInput, '已触发深炭主题')
      msgInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(textarea.value).not.toContain('已触发深炭主题')
    act(() => {
      msgInput.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      msgInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(textarea.value).toContain('UI--xU: 已触发深炭主题')

    // Single Undo reverts that message edit cleanly
    act(() => {
      ;(container.querySelector('[data-action="studio-undo"]') as HTMLButtonElement).click()
    })
    expect(textarea.value).toContain('UI--xU: 点击「深炭」色点')

    // Select Note s-5 -> change to span over S,X via inspector & Escape in note input must not close dialog
    act(() => {
      ;(container.querySelector('[data-studio-seq-note="s-5"]') as HTMLElement).click()
    })
    expect(container.querySelector('[data-testid="mermaid-seq-note-propbar"]')).toBeTruthy()
    const noteP2 = container.querySelector(
      '[data-testid="mermaid-seq-note-p2"]',
    ) as HTMLSelectElement
    act(() => {
      noteP2.value = 'S'
      noteP2.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(textarea.value).toContain('Note over X,S: 零 PTY 重建、零清屏、零断连')

    const noteInput = container.querySelector(
      '[data-testid="mermaid-seq-note-text-input"]',
    ) as HTMLInputElement
    act(() => {
      setNativeValue(noteInput, 'Unsaved note draft')
      noteInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(noteInput.value).toBe('零 PTY 重建、零清屏、零断连')
    expect(onClose).not.toHaveBeenCalled()

    // Add participant via canvas "+" button & add message & add note via topbar
    act(() => {
      ;(
        container.querySelector(
          '[data-action="studio-seq-canvas-add-participant"]',
        ) as HTMLButtonElement
      ).click()
    })
    const inlineP = container.querySelector('.wb-ms-node-input') as HTMLInputElement | null
    if (inlineP) {
      act(() => {
        inlineP.blur()
      })
    }
    expect(container.querySelectorAll('[data-studio-participant]').length).toBe(5)

    // Switch to Structure tab and delete the newly added participant P1
    act(() => {
      ;(container.querySelector('[data-tab="list"]') as HTMLButtonElement).click()
    })
    const seqList = container.querySelector('[data-testid="mermaid-studio-seq-list"]')!
    expect(seqList).toBeTruthy()
    const p1Del = seqList.querySelector(
      '[data-seq-list-participant="P1"] .wb-ms-prop-btn.is-danger',
    ) as HTMLButtonElement
    act(() => {
      p1Del.click()
    })
    expect(container.querySelectorAll('[data-studio-participant]').length).toBe(4)

    // Switch back to Source tab and apply
    act(() => {
      ;(container.querySelector('[data-tab="source"]') as HTMLButtonElement).click()
    })
    act(() => {
      ;(container.querySelector('[data-action="studio-apply"]') as HTMLButtonElement).click()
    })
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply.mock.calls[0][0]).toContain('actor U as 用户')

    // Template switching: Sequence -> Architecture Flowchart -> State Fallback -> Sequence seamlessly
    const tplSelect = container.querySelector(
      '[data-testid="mermaid-studio-template"]',
    ) as HTMLSelectElement
    act(() => {
      tplSelect.value = 'architecture'
      tplSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(dialog.getAttribute('data-studio-mode')).toBe('flowchart')
    expect(container.querySelectorAll('[data-studio-node]').length).toBeGreaterThan(0)

    act(() => {
      tplSelect.value = 'state'
      tplSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(dialog.getAttribute('data-studio-mode')).toBe('fallback')

    act(() => {
      tplSelect.value = 'sequence'
      tplSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(dialog.getAttribute('data-studio-mode')).toBe('sequence')
    expect(container.querySelectorAll('[data-studio-participant]').length).toBe(3)

    unmount()
  })

  it('writes edited sequenceDiagram back to CM6 in a single transaction that reverts byte-for-byte on one Mod-z undo', () => {
    const originalSeq = [
      'sequenceDiagram',
      '  participant U as 用户',
      '  participant S as 服务',
      '  U->>S: 请求',
    ].join('\n')
    const editedSeq = [
      'sequenceDiagram',
      '  autonumber',
      '  actor U as 用户',
      '  participant S as 服务',
      '  U->>S: 请求',
      '  S-->>U: 响应',
    ].join('\n')
    const doc = `# Seq Doc\n\n\`\`\`mermaid\n${originalSeq}\n\`\`\`\n\nTail.\n`

    cachedMermaidSvgMock.mockReturnValue(
      '<svg id="wbmm21" width="100%" viewBox="0 0 280 140"><rect /></svg>',
    )
    const { view, parent } = createMarkdownView(doc, false)
    const ok = replaceMermaidBlockSource(view, 11, originalSeq, editedSeq)
    expect(ok).toBe(true)
    expect(view.state.doc.toString()).toBe(
      `# Seq Doc\n\n\`\`\`mermaid\n${editedSeq}\n\`\`\`\n\nTail.\n`,
    )
    undo(view)
    expect(view.state.doc.toString()).toBe(doc)

    view.destroy()
    parent.remove()
  })

  it('closes without applying on Cancel or Escape key', () => {
    const { container, onApply, onClose, unmount } = mountStudio()
    const dialog = container.querySelector('[role="dialog"]') as HTMLDivElement

    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onApply).not.toHaveBeenCalled()

    act(() => {
      ;(container.querySelector('[data-action="studio-cancel"]') as HTMLButtonElement).click()
    })
    expect(onClose).toHaveBeenCalledTimes(2)
    unmount()
  })

  it('renders hover action pill in CM6 Mermaid widget, hides Visual Edit in readOnly, and writes back in a single undoable transaction', () => {
    const doc = [
      '# Title',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[Alpha] --> B[Beta]',
      '```',
      '',
      'After paragraph.',
    ].join('\n')

    cachedMermaidSvgMock.mockReturnValue(
      '<svg id="wbmm7" width="100%" viewBox="0 0 240 120"><style>#wbmm7{color:inherit;}</style><rect /></svg>',
    )

    const { view, parent } = createMarkdownView(doc, false)
    const hoverBar = parent.querySelector('.wb-mermaid-hoverbar')
    expect(hoverBar).toBeTruthy()
    expect(hoverBar!.querySelector('[data-mermaid-action="visual-edit"]')).toBeTruthy()
    expect(hoverBar!.querySelector('[data-mermaid-action="source"]')).toBeTruthy()
    expect(hoverBar!.querySelector('[data-mermaid-action="export-svg"]')).toBeTruthy()

    // mousedown on hoverbar must NOT collapse/reveal raw source
    const prevSelection = view.state.selection.main.head
    const exportBtn = hoverBar!.querySelector(
      '[data-mermaid-action="export-svg"]',
    ) as HTMLButtonElement
    exportBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(view.state.selection.main.head).toBe(prevSelection)

    // Single-transaction writeback updates ONLY the CodeText slice and reverts with one undo()
    const updated = replaceMermaidBlockSource(
      view,
      9,
      'flowchart LR\n  A[Alpha] --> B[Beta]',
      'flowchart TD\n  A[Alpha] --> B[Beta]\n  B --> C[Gamma]',
    )
    expect(updated).toBe(true)
    expect(view.state.doc.toString()).toBe(
      [
        '# Title',
        '',
        '```mermaid',
        'flowchart TD',
        '  A[Alpha] --> B[Beta]',
        '  B --> C[Gamma]',
        '```',
        '',
        'After paragraph.',
      ].join('\n'),
    )

    // One Mod-z undo restores the original Markdown byte-for-byte
    undo(view)
    expect(view.state.doc.toString()).toBe(doc)

    view.destroy()
    parent.remove()

    // Read-only editor hides Visual Edit and refuses writeback
    const ro = createMarkdownView(doc, true)
    const roBar = ro.parent.querySelector('.wb-mermaid-hoverbar')
    expect(roBar).toBeTruthy()
    expect(roBar!.querySelector('[data-mermaid-action="visual-edit"]')).toBeNull()
    expect(roBar!.querySelector('[data-mermaid-action="source"]')).toBeTruthy()
    expect(roBar!.querySelector('[data-mermaid-action="export-svg"]')).toBeTruthy()
    expect(
      replaceMermaidBlockSource(
        ro.view,
        9,
        'flowchart LR\n  A[Alpha] --> B[Beta]',
        'flowchart TD\n  A --> B',
      ),
    ).toBe(false)
    ro.view.destroy()
    ro.parent.remove()
  })

  it('handles repeated open -> close -> reopen and Apply & Close cycles across flowchart, sequence, and state diagrams with unique scoped SVG IDs', () => {
    const flowSrc = 'flowchart LR\n  A[Request] --> B[Response]'
    const seqSrc = 'sequenceDiagram\n  Client->>Server: GET /api\n  Server-->>Client: 200 OK'
    const stateSrc = 'stateDiagram-v2\n  [*] --> Idle\n  Idle --> Running'

    cachedMermaidSvgMock.mockImplementation((src) => {
      if (src === seqSrc) {
        return '<svg id="wbmm10" width="100%" style="max-width: 420px;" viewBox="-20 0 420 220" data-kind="seq"><rect /></svg>'
      }
      if (src === stateSrc) {
        return '<svg id="wbmm11" width="100%" style="max-width: 360px;" viewBox="0 0 360 180" data-kind="state"><rect /></svg>'
      }
      return '<svg id="wbmm9" width="100%" viewBox="0 0 300 120" data-kind="flow"><rect /></svg>'
    })

    // Mount two simultaneous CM6 widgets of the same sequenceDiagram to verify zero duplicate DOM IDs
    const multiDoc = `\`\`\`mermaid\n${seqSrc}\n\`\`\`\n\n\`\`\`mermaid\n${seqSrc}\n\`\`\``
    const { view, parent } = createMarkdownView(multiDoc, false)
    const widgetSvgs = Array.from(parent.querySelectorAll('.wb-mermaid-body svg'))
    expect(widgetSvgs.length).toBe(2)
    const wId1 = widgetSvgs[0].getAttribute('id')
    const wId2 = widgetSvgs[1].getAttribute('id')
    expect(wId1).toBeTruthy()
    expect(wId2).toBeTruthy()
    expect(wId1).not.toBe(wId2)
    expect(wId1).not.toBe('wbmm10')

    const seenStudioSvgIds = new Set<string>([wId1!, wId2!])
    const openAndVerify = (
      src: string,
      expectedKind: 'flowchart' | 'seq' | 'state',
      action: 'cancel' | 'apply',
    ) => {
      const onApply = vi.fn()
      const onClose = vi.fn()
      act(() => {
        openMermaidVisualStudio({ initialSource: src, onApply, onClose })
      })
      const dialog = document.body.querySelector('[role="dialog"]')
      expect(dialog).toBeTruthy()
      if (expectedKind === 'flowchart') {
        expect(dialog!.getAttribute('data-studio-mode')).toBe('flowchart')
        expect(dialog!.querySelectorAll('[data-studio-node]').length).toBe(2)
      } else if (expectedKind === 'seq') {
        expect(dialog!.getAttribute('data-studio-mode')).toBe('sequence')
        expect(dialog!.querySelectorAll('[data-studio-participant]').length).toBe(2)
        const seqSvg = dialog!.querySelector('.wb-ms-seq-svg') as SVGElement
        expect(seqSvg).toBeTruthy()
        expect(Number(seqSvg.getAttribute('width'))).toBeGreaterThan(100)
        expect(Number(seqSvg.getAttribute('height'))).toBeGreaterThan(100)
      } else {
        const svg = dialog!.querySelector(`[data-kind="${expectedKind}"]`) as SVGElement
        expect(svg).toBeTruthy()
        expect(Number(svg.getAttribute('width'))).toBeGreaterThan(100)
        expect(Number(svg.getAttribute('height'))).toBeGreaterThan(100)
        const id = svg.getAttribute('id')!
        expect(seenStudioSvgIds.has(id)).toBe(false)
        seenStudioSvgIds.add(id)
      }
      act(() => {
        ;(
          dialog!.querySelector(
            action === 'apply' ? '[data-action="studio-apply"]' : '[data-action="studio-cancel"]',
          ) as HTMLButtonElement
        ).click()
      })
      expect(document.body.querySelector('.wb-ms-portal-host')).toBeNull()
      expect(onClose).toHaveBeenCalledTimes(1)
      if (action === 'apply') expect(onApply).toHaveBeenCalledTimes(1)
    }

    // 9.1 -> close -> 9.1 -> close -> 9.2 -> close -> 9.3 -> close -> 9.1 (apply) -> 9.2 (reopen)
    openAndVerify(flowSrc, 'flowchart', 'cancel')
    openAndVerify(flowSrc, 'flowchart', 'cancel')
    openAndVerify(seqSrc, 'seq', 'cancel')
    openAndVerify(stateSrc, 'state', 'cancel')
    openAndVerify(flowSrc, 'flowchart', 'apply')
    openAndVerify(seqSrc, 'seq', 'cancel')

    view.destroy()
    parent.remove()
  })

  it('sends Mermaid diagram with exact relative path, 1-based fence lines, and source from both hover pill and Visual Studio topbar (Issue #340)', async () => {
    resetAgentHandoffForTest()
    resetAntigravityStoreForTest()
    setUi({ workspaceRoot: '/ws', sidebarOpen: false, sidebarPanel: 'home' })

    const flowSrc = 'flowchart LR\n  A[Request] --> B[Response]'
    const doc = ['# Architecture', '', '```mermaid', flowSrc, '```', '', 'Footer.'].join('\n')

    cachedMermaidSvgMock.mockReturnValue(
      '<svg id="wbmm40" width="100%" viewBox="0 0 240 120"><rect /></svg>',
    )

    const parent = document.createElement('div')
    document.body.appendChild(parent)
    const state = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [
        docPathField,
        history(),
        markdown({ extensions: [GFM, ...workbenchSyntaxExtensions] }),
        blockField,
      ],
    })
    const view = new EditorView({ state, parent })
    view.dispatch({ effects: setDocPath.of('/ws/docs/arch.md') })

    // Verify exact metadata extraction: ```mermaid starts on line 3 and closes on line 6.
    const meta = findMermaidBlockMeta(view.state, 16, flowSrc)
    expect(meta).toMatchObject({
      docPath: '/ws/docs/arch.md',
      startLine: 3,
      endLine: 6,
      source: flowSrc,
    })

    // Pure request builder attaches kind: 'diagram' with sanitized relPath.
    const req = buildMermaidOptimizeRequest(
      {
        source: flowSrc,
        docPath: '/ws/docs/arch.md',
        startLine: 3,
        endLine: 6,
        origin: 'mermaid-hover',
      },
      '/ws',
    )
    expect(req.autoSend).toBe(true)
    expect(req.contexts).toHaveLength(1)
    expect(req.contexts?.[0]).toMatchObject({
      kind: 'diagram',
      relPath: 'docs/arch.md',
      startLine: 3,
      endLine: 6,
      snippet: flowSrc,
    })

    // Hover pill "Agent Optimize" button dispatches via agentHandoff -> wakes Antigravity & fills composer.
    const hoverOptBtn = parent.querySelector<HTMLButtonElement>(
      '.wb-mermaid-hoverbar [data-mermaid-action="agent-optimize"]',
    )
    expect(hoverOptBtn).toBeTruthy()
    await act(async () => {
      hoverOptBtn!.click()
      await Promise.resolve()
    })

    expect(getUi().sidebarOpen).toBe(true)
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('antigravity')
    const agyAfterHover = getAntigravityState()
    expect(agyAfterHover.composerAttachments).toEqual([
      { relPath: 'docs/arch.md', startLine: 3, endLine: 6 },
    ])
    expect(agyAfterHover.composerDraft).toContain('flowchart LR')
    expect(agyAfterHover.composerDraft).toContain('docs/arch.md (L3-L6)')

    // Visual Studio topbar "Agent Optimize" button sends edited live sourceDraft & closes modal.
    resetAntigravityStoreForTest()
    const seqSrc = 'sequenceDiagram\n  Client->>API: POST /sync\n  API-->>Client: 200 OK'
    const onApply = vi.fn()
    const onClose = vi.fn()
    act(() => {
      openMermaidVisualStudio({
        initialSource: seqSrc,
        docPath: '/ws/docs/sequence.md',
        startLine: 12,
        endLine: 16,
        onApply,
        onClose,
      })
    })
    const studioOptBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-action="studio-agent-optimize"]',
    )
    expect(studioOptBtn).toBeTruthy()
    await act(async () => {
      studioOptBtn!.click()
      await Promise.resolve()
    })

    expect(document.body.querySelector('.wb-ms-portal-host')).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
    const agyAfterStudio = getAntigravityState()
    expect(agyAfterStudio.composerAttachments).toEqual([
      { relPath: 'docs/sequence.md', startLine: 12, endLine: 16 },
    ])
    expect(agyAfterStudio.composerDraft).toContain('sequenceDiagram')
    expect(agyAfterStudio.composerDraft).toContain('docs/sequence.md (L12-L16)')

    view.destroy()
    parent.remove()
    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
  })
})
