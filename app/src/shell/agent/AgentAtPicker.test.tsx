// @vitest-environment jsdom
// Unit tests for shared Agent `@` workspace file/directory fuzzy picker (Issue #358).

import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installDispatcher } from '../../commands/dispatcher'
import { setWorkspaceFilesForTest } from '../workspaceFiles'
import { AgentAtPicker } from './AgentAtPicker'
import { AgentContextChips } from './AgentContextChips'
import {
  buildAtCandidates,
  extractAtQuery,
  rankAtCandidates,
  replaceAtQuery,
  sanitizeAtCandidatePath,
} from './atPickerModel'
import { useAgentAtPicker } from './useAgentAtPicker'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function PickerHarness({ initialFiles }: { initialFiles: string[] }) {
  const [text, setText] = useState('')
  const [chips, setChips] = useState<Array<{ relPath: string; kind: 'file' | 'dir' }>>([])
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const composingRef = useRef(false)
  const anchorRef = useRef<HTMLDivElement | null>(null)

  const picker = useAgentAtPicker({
    value: text,
    onChangeValue: setText,
    onPickCandidate: (cand) => {
      setChips((prev) =>
        prev.some((c) => c.relPath === cand.relPath)
          ? prev
          : [...prev, { relPath: cand.relPath, kind: cand.kind }],
      )
    },
    textareaRef,
    composingRef,
    workspaceFilesVersion: initialFiles.length,
  })

  return (
    <div ref={anchorRef}>
      <AgentAtPicker
        open={picker.open}
        query={picker.query}
        candidates={picker.candidates}
        activeIndex={picker.activeIndex}
        onSelect={picker.selectCandidate}
        onHoverIndex={picker.setActiveIndex}
        onClose={picker.close}
        anchorRef={anchorRef}
      />
      <AgentContextChips
        items={chips.map((c) => ({
          key: c.relPath,
          label: `@${c.relPath}`,
          kind: c.kind,
        }))}
        removeLabel="Remove"
        onRemove={(key) => setChips((prev) => prev.filter((c) => c.relPath !== key))}
      />
      <textarea
        ref={textareaRef}
        data-testid="harness-input"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          picker.syncFromInput(e.target.value, e.target.selectionStart)
        }}
        onCompositionStart={() => {
          composingRef.current = true
          picker.close()
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false
          picker.syncFromInput(e.currentTarget.value, e.currentTarget.selectionStart)
        }}
        onKeyDown={(e) => {
          picker.handleKeyDown(e)
        }}
      />
    </div>
  )
}

function setTextareaValue(el: HTMLTextAreaElement, value: string, cursor = value.length): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.setSelectionRange(cursor, cursor)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('AgentAtPicker & atPickerModel (Issue #358)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    setWorkspaceFilesForTest([])
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    setWorkspaceFilesForTest([])
  })

  it('sanitizes workspace-relative paths strictly against traversal, absolute paths, and .git internals', () => {
    expect(sanitizeAtCandidatePath('docs/adr/0025.md')).toBe('docs/adr/0025.md')
    expect(sanitizeAtCandidatePath('./src\\shell\\AgentPanel.tsx')).toBe('src/shell/AgentPanel.tsx')
    expect(sanitizeAtCandidatePath('')).toBeNull()
    expect(sanitizeAtCandidatePath('/etc/passwd')).toBeNull()
    expect(sanitizeAtCandidatePath('C:\\Windows\\system.ini')).toBeNull()
    expect(sanitizeAtCandidatePath('../secrets.env')).toBeNull()
    expect(sanitizeAtCandidatePath('docs/../../secrets.env')).toBeNull()
    expect(sanitizeAtCandidatePath('.git/config')).toBeNull()
    expect(sanitizeAtCandidatePath('sub/.git/HEAD')).toBeNull()
    expect(sanitizeAtCandidatePath('docs/a\nb.md')).toBeNull()
  })

  it('extracts @query only at start or after whitespace and builds/ranks files + ancestor directories', () => {
    expect(extractAtQuery('@doc', 4)).toEqual({ start: 0, end: 4, query: 'doc' })
    expect(extractAtQuery('Check @adr', 10)).toEqual({ start: 6, end: 10, query: 'adr' })
    // Email address must NOT trigger `@` picker
    expect(extractAtQuery('user@example.com', 16)).toBeNull()
    expect(extractAtQuery('Check @doc more', 15)).toBeNull()

    const candidates = buildAtCandidates([
      { relPath: 'docs/adr/0025-antigravity.md' },
      { relPath: 'docs/roadmap.md' },
      { relPath: '../escape.md' },
      { relPath: '.git/HEAD' },
      { relPath: 'app/src/shell/AgentPanel.tsx' },
    ])
    // Traversal & .git dropped; directories `docs`, `docs/adr`, `app`, `app/src`, `app/src/shell` added
    expect(candidates.some((c) => c.relPath.includes('escape') || c.relPath.includes('.git'))).toBe(
      false,
    )
    expect(candidates.some((c) => c.kind === 'dir' && c.relPath === 'docs/adr')).toBe(true)

    const ranked = rankAtCandidates(candidates, '0025')
    expect(ranked[0]?.relPath).toBe('docs/adr/0025-antigravity.md')
    expect(ranked[0]?.matchIndices.length).toBe(4)

    expect(replaceAtQuery('Review @doc please', { start: 7, end: 11 })).toEqual({
      text: 'Review please',
      cursor: 7,
    })
  })

  it('supports keyboard ArrowDown/Up/Enter/Tab/Escape, IME guard, multi-file chips, and one-click removal', () => {
    const files = [
      'docs/adr/0025-antigravity.md',
      'docs/roadmap.md',
      'app/src/shell/AgentPanel.tsx',
    ]
    setWorkspaceFilesForTest(
      files.map((relPath) => ({
        path: `/ws/${relPath}`,
        relPath,
        name: relPath.split('/').pop() ?? relPath,
      })),
    )

    const uninstall = installDispatcher({
      getTable: () => [],
      getActiveScopes: () => ['global'],
      getContext: () => ({ editor: null, card: null }),
      getOS: () => 'mac',
    })

    try {
      root = createRoot(host)
      act(() => {
        root!.render(<PickerHarness initialFiles={files} />)
      })

      const input = host.querySelector<HTMLTextAreaElement>('[data-testid="harness-input"]')!

      // 1. IME composition protects against accidental popup
      act(() => {
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        setTextareaValue(input, '@doc')
      })
      expect(host.querySelector('[data-testid="agent-at-picker"]')).toBeNull()

      // Ending composition syncs and opens picker
      act(() => {
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      })
      expect(host.querySelector('[data-testid="agent-at-picker"]')).not.toBeNull()

      // 2. ArrowDown moves active selection, Enter confirms & replaces @query + adds chip
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
        )
      })
      const activeBeforeEnter = host.querySelector<HTMLElement>(
        '[data-testid="agent-at-picker"] [aria-selected="true"]',
      )
      const firstPickedPath = activeBeforeEnter?.getAttribute('data-at-path')
      expect(firstPickedPath).toBeTruthy()

      act(() => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        )
      })
      expect(host.querySelector('[data-testid="agent-at-picker"]')).toBeNull()
      expect(input.value).toBe('')
      expect(host.querySelectorAll('[data-testid="agent-context-chip"]')).toHaveLength(1)

      // 3. Second attachment via Tab adds a second chip (multi-file support)
      act(() => {
        setTextareaValue(input, 'Compare @Agent')
      })
      expect(host.querySelector('[data-testid="agent-at-picker"]')).not.toBeNull()
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
        )
      })
      expect(host.querySelectorAll('[data-testid="agent-context-chip"]')).toHaveLength(2)
      expect(input.value).toBe('Compare ')

      // 4. Escape dismisses picker cleanly via ADR 0002 / element key handler
      act(() => {
        setTextareaValue(input, 'Compare @road')
      })
      expect(host.querySelector('[data-testid="agent-at-picker"]')).not.toBeNull()
      act(() => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
      })
      expect(host.querySelector('[data-testid="agent-at-picker"]')).toBeNull()

      // 5. Clicking chip remove button removes that chip
      const removeBtn = host.querySelector<HTMLButtonElement>('.wb-agent-chip-remove')!
      act(() => {
        removeBtn.click()
      })
      expect(host.querySelectorAll('[data-testid="agent-context-chip"]')).toHaveLength(1)
    } finally {
      uninstall()
    }
  })
})
