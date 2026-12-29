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
import { blockField } from './field'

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
import { replaceMermaidBlockSource } from './mermaid'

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

  it('safely falls back for sequenceDiagram and subgraph without altering source, keeping last valid SVG on syntax error', async () => {
    // Renders cached Mermaid 12 SVG synchronously (0ms) with explicit pixel size and unique IDs
    const seqSource = 'sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi'
    const cachedSeqSvg =
      '<svg id="wbmm2" width="100%" style="max-width: 450px;" viewBox="-50 -10 450 269" data-fallback-svg="cached"><style>#wbmm2 .actor{stroke:#333;}</style><defs><marker id="arrowhead"><path d="M0,0 L10,5 L0,10 z"/></marker></defs><line marker-end="url(#arrowhead)" /></svg>'
    cachedMermaidSvgMock.mockImplementation((src) => (src === seqSource ? cachedSeqSvg : undefined))

    const { container, onApply, unmount } = mountStudio({ initialSource: seqSource })

    expect(container.querySelector('[data-testid="mermaid-fallback-banner"]')).toBeTruthy()
    expect(container.querySelector('[data-action="studio-add-node"]')).toBeNull()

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
      setNativeValue(textarea, `${seqSource}\n%%ERROR%%`)
      vi.advanceTimersByTime(220)
    })
    await act(async () => {
      vi.advanceTimersByTime(220)
      await Promise.resolve()
    })
    expect(container.querySelector('[data-fallback-svg]')).toBeTruthy()
    expect(container.querySelector('.wb-ms-status-dot.is-error')).toBeTruthy()

    // Subgraph advanced flowchart also preserves original source verbatim
    unmount()
    const subSource = 'flowchart LR\n  subgraph Core\n    A --> B\n  end'
    const second = mountStudio({ initialSource: subSource })
    expect(second.container.querySelector('[data-testid="mermaid-fallback-banner"]')).toBeTruthy()
    act(() => {
      ;(second.container.querySelector('[data-action="studio-apply"]') as HTMLButtonElement).click()
    })
    expect(second.onApply).toHaveBeenCalledWith(subSource)
    second.unmount()
    expect(onApply).not.toHaveBeenCalled()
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
        expect(dialog!.querySelectorAll('[data-studio-node]').length).toBe(2)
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
})
