// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { EmptyState } from './EmptyState'
import { FileText } from './Icon'
import { FileTreePanel } from '../shell/FileTreePanel'
import { OutlinePanel } from '../shell/OutlinePanel'
import { AnnotationsPanel } from '../shell/AnnotationsPanel'
import { SearchPanel } from '../shell/search/SearchPanel'
import { setUi } from '../shell/uiStore'
import { t, setLocale, resetLocaleForTests } from '../i18n'
import { registerShellCommands } from '../shell/shellCommands'
import { registerCommand } from '../commands/registry'
import { platform } from '../platform'
import type { CardManager } from '../shell/cardManager'
import type { WorkspaceController } from '../shell/workspaceController'
import type { CardInstance } from '../shell/types'

describe('EmptyState and unified empty surfaces (Issue #69)', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    setLocale('zh')
    setUi({ workspaceRoot: null, treeVersion: 0 })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    vi.useRealTimers()
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    container?.remove()
    container = null
    setUi({ workspaceRoot: null })
    resetLocaleForTests()
    vi.restoreAllMocks()
  })

  it('renders icon, title, description, primary and secondary actions in stage and panel variants', () => {
    const primary = vi.fn()
    const secondary = vi.fn()
    act(() => {
      root!.render(
        <EmptyState
          variant="stage"
          icon={FileText}
          title="No document"
          description="Create or open a file."
          action={{ label: 'New', variant: 'primary', onClick: primary }}
          secondaryAction={{ label: 'Open', onClick: secondary }}
        />,
      )
    })

    expect(container!.querySelector('.wb-emptystate-stage')).not.toBeNull()
    expect(container!.querySelector('.wb-emptystate-icon svg')).not.toBeNull()
    expect(container!.querySelector('.wb-emptystate-title')?.textContent).toBe('No document')
    expect(container!.querySelector('.wb-emptystate-desc')?.textContent).toBe(
      'Create or open a file.',
    )
    const buttons = Array.from(container!.querySelectorAll<HTMLButtonElement>('.wb-emptystate-btn'))
    expect(buttons).toHaveLength(2)
    expect(buttons[0].classList.contains('wb-emptystate-btn-primary')).toBe(true)
    act(() => {
      buttons[0].click()
      buttons[1].click()
    })
    expect(primary).toHaveBeenCalledTimes(1)
    expect(secondary).toHaveBeenCalledTimes(1)
  })

  it('FileTreePanel shows unified empty state for no folder and dispatches workspace.openFolder', () => {
    const openFolderSpy = vi.fn(() => true)
    registerShellCommands({ manager: () => fakeManager, notify: vi.fn() })
    registerCommand({
      id: 'workspace.openFolder',
      title: 'Open Folder',
      titleKey: 'cmd.workspace.openFolder',
      scope: 'global',
      run: openFolderSpy,
    })
    const fakeController = {
      tree: { rows: () => [], isExpanded: () => false, toggle: async () => {} },
    } as unknown as WorkspaceController
    const fakeManager = {
      cards: [],
      focused: null,
      openUntitled: vi.fn(),
    } as unknown as CardManager

    act(() => {
      root!.render(<FileTreePanel controller={fakeController} manager={fakeManager} />)
    })

    expect(container!.querySelector('.wb-treeempty.wb-emptystate-panel')).not.toBeNull()
    expect(container!.textContent).toContain(t('empty.files.title'))
    const btn = container!.querySelector<HTMLButtonElement>('.wb-emptystate-btn')!
    expect(btn.textContent).toBe(t('cmd.workspace.openFolder'))
    act(() => btn.click())
    expect(openFolderSpy).toHaveBeenCalledTimes(1)

    // When a folder IS open but contains 0 supported files, show folder-empty state with New Document
    act(() => {
      setUi({ workspaceRoot: '/empty-ws' })
    })
    expect(container!.textContent).toContain(t('empty.files.folderEmptyTitle'))
    const newBtn = container!.querySelector<HTMLButtonElement>('.wb-emptystate-btn')!
    act(() => newBtn.click())
    expect(fakeManager.openUntitled).toHaveBeenCalledTimes(1)
  })

  it('OutlinePanel and AnnotationsPanel show localized empty states with registered command actions', () => {
    const openSpy = vi.fn(() => true)
    const importSpy = vi.fn(() => true)
    registerCommand({
      id: 'file.open',
      title: 'Open',
      titleKey: 'cmd.file.open',
      scope: 'global',
      run: openSpy,
    })
    registerCommand({
      id: 'metadata.importAnnotations',
      title: 'Import Annotations',
      titleKey: 'cmd.metadata.importAnnotations',
      scope: 'global',
      run: importSpy,
    })

    const noCardManager = {
      focused: null,
      onChange: () => () => {},
    } as unknown as CardManager

    setLocale('en')
    act(() => {
      root!.render(<OutlinePanel manager={noCardManager} />)
    })
    expect(container!.querySelector('.wb-outlineempty.wb-emptystate-panel')).not.toBeNull()
    expect(container!.textContent).toContain(t('outline.notDocument'))
    act(() => container!.querySelector<HTMLButtonElement>('.wb-emptystate-btn')!.click())
    expect(openSpy).toHaveBeenCalledTimes(1)

    // Empty PDF card in AnnotationsPanel shows annotations.empty + importAnnotations action
    const emptyPdfCard: CardInstance = {
      kind: 'pdf',
      mount: () => {},
      unmount: () => {},
      focus: () => {},
      path: () => '/ws/paper.pdf',
      title: () => 'paper.pdf',
      dirty: () => false,
      dispose: () => {},
      onChange: () => () => {},
      annotations: () => [],
    }
    const pdfManager = {
      focused: emptyPdfCard,
      onChange: () => () => {},
    } as unknown as CardManager

    act(() => {
      root!.render(<AnnotationsPanel manager={pdfManager} />)
    })
    expect(container!.textContent).toContain(t('annotations.empty'))
    act(() =>
      container!
        .querySelector<HTMLButtonElement>('[data-annotations-action="import-annotations"]')!
        .click(),
    )
    expect(importSpy).toHaveBeenCalledTimes(1)
  })

  it('SearchPanel shows empty state for no folder and for settled zero-match searches', async () => {
    vi.useFakeTimers()
    const openFolderSpy = vi.fn(() => true)
    registerCommand({
      id: 'workspace.openFolder',
      title: 'Open Folder',
      titleKey: 'cmd.workspace.openFolder',
      scope: 'global',
      run: openFolderSpy,
    })
    vi.spyOn(platform, 'metadataSearchPdf').mockResolvedValue({
      results: [],
      truncated: false,
      regexSkipped: false,
    })

    const fakeManager = { cards: [], open: vi.fn() } as unknown as CardManager
    act(() => {
      root!.render(<SearchPanel manager={fakeManager} />)
    })

    // No folder + empty query -> openFolder button
    expect(container!.querySelector('.wb-searchempty.wb-emptystate-panel')).not.toBeNull()
    expect(container!.textContent).toContain(t('search.openFolderFirst'))
    act(() => container!.querySelector<HTMLButtonElement>('.wb-emptystate-btn')!.click())
    expect(openFolderSpy).toHaveBeenCalledTimes(1)

    // Type an unmatched query -> after debounce + pdf search resolves, show no-results EmptyState + Clear button
    const input = container!.querySelector<HTMLInputElement>('.wb-searchinput')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(input, 'zzznomatchzzz')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      vi.advanceTimersByTime(250)
      await Promise.resolve()
    })
    expect(container!.textContent).toContain(t('empty.search.noResultsTitle'))
    const clearBtn = container!.querySelector<HTMLButtonElement>('.wb-emptystate-btn')!
    expect(clearBtn.textContent).toBe(t('empty.search.clearQuery'))
    act(() => clearBtn.click())
    expect(input.value).toBe('')
  })
})
