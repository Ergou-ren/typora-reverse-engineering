// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { LanguageDescription, ensureSyntaxTree } from '@codemirror/language'
import { sharedMarkdownExtensions } from './parserConfig'
import { hybridModeView } from './hybridView'
import { createMarkdownEditor, createPreviewEditor, toggleMode } from './editor'
import {
  closeActiveLanguagePicker,
  extractFencedCodeAtCursor,
  extractFencedCodeContent,
  filterLanguages,
  getLanguageCatalog,
  matchesCurrentLanguage,
  rewriteFenceLanguage,
} from './codeBlock'
import { platform } from '../../platform'
import { setLocale } from '../../i18n'

// jsdom lacks Range.prototype.getClientRects used by CM6 layout measurement ticks.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
}

function makeState(doc: string): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ extensions: sharedMarkdownExtensions, codeLanguages: languages })],
  })
  ensureSyntaxTree(state, state.doc.length, 2000)
  return state
}

function applyRewrite(doc: string, fenceLinePos: number, newLang: string): string | null {
  const state = makeState(doc)
  const change = rewriteFenceLanguage(state, fenceLinePos, newLang)
  if (!change) return null
  return state.update({ changes: change }).state.doc.toString()
}

function mountHybridView(doc: string, anchor = 0): { view: EditorView; host: HTMLDivElement } {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const state = EditorState.create({
    doc,
    selection: { anchor },
    extensions: [
      history(),
      markdown({ extensions: sharedMarkdownExtensions, codeLanguages: languages }),
      hybridModeView(),
    ],
  })
  ensureSyntaxTree(state, state.doc.length, 2000)
  const view = new EditorView({ state, parent: host })
  return { view, host }
}

afterEach(() => {
  closeActiveLanguagePicker()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('extractFencedCodeContent', () => {
  it('extracts code without fence lines and preserves indentation', () => {
    const doc = 'intro\n\n```ts\n  const a = 1\n    const b = 2\n\treturn a + b\n```\n\nafter'
    const state = makeState(doc)
    expect(extractFencedCodeContent(state, doc.indexOf('```ts'))).toBe(
      '  const a = 1\n    const b = 2\n\treturn a + b',
    )
  })

  it('preserves trailing blank lines inside the block without adding a phantom newline', () => {
    const oneTrailing = '```py\nx = 1\n\n```'
    expect(extractFencedCodeContent(makeState(oneTrailing), 0)).toBe('x = 1\n')

    const twoTrailing = '```py\nx = 1\n\n\n```'
    expect(extractFencedCodeContent(makeState(twoTrailing), 0)).toBe('x = 1\n\n')

    const noTrailing = '```py\nx = 1\n```'
    expect(extractFencedCodeContent(makeState(noTrailing), 0)).toBe('x = 1')
  })

  it('handles empty blocks and blank-only blocks', () => {
    expect(extractFencedCodeContent(makeState('```\n```'), 0)).toBe('')
    expect(extractFencedCodeContent(makeState('```\n\n```'), 0)).toBe('')
    expect(extractFencedCodeContent(makeState('```\n\n\n```'), 0)).toBe('\n')
  })

  it('strips opening fence CommonMark indentation and blockquote prefix', () => {
    const indented = '  ```js\n    const x = 1\n  const y = 2\n  ```'
    expect(extractFencedCodeContent(makeState(indented), 0)).toBe('  const x = 1\nconst y = 2')

    const quoted = '> ```py\n> a = 1\n>   b = 2\n>\n> ```'
    expect(extractFencedCodeContent(makeState(quoted), 0)).toBe('a = 1\n  b = 2\n')
  })

  it('supports tilde fences, 4-backtick fences, and unclosed fences at EOF', () => {
    const tilde = '~~~bash\necho hi\n~~~'
    expect(extractFencedCodeContent(makeState(tilde), 0)).toBe('echo hi')

    const fourTicks = '````md\n```ts\nconst x = 1\n```\n````'
    expect(extractFencedCodeContent(makeState(fourTicks), 0)).toBe('```ts\nconst x = 1\n```')

    const unclosed = '```rs\nlet a = 1;\nlet b = 2;'
    expect(extractFencedCodeContent(makeState(unclosed), 0)).toBe('let a = 1;\nlet b = 2;')
  })

  it('returns null when position is not on a fenced code opening line', () => {
    const doc = 'plain paragraph\n\n```js\ncode\n```'
    const state = makeState(doc)
    expect(extractFencedCodeContent(state, 0)).toBeNull()
    expect(extractFencedCodeContent(state, doc.indexOf('code'))).toBeNull()
  })
})

describe('rewriteFenceLanguage', () => {
  it('adds, replaces, and clears the language tag on the opening fence line', () => {
    expect(applyRewrite('```\nconst a = 1\n```', 0, 'typescript')).toBe(
      '```typescript\nconst a = 1\n```',
    )
    expect(applyRewrite('```js\nconst a = 1\n```', 0, 'python')).toBe('```python\nconst a = 1\n```')
    expect(applyRewrite('```js\nconst a = 1\n```', 0, '')).toBe('```\nconst a = 1\n```')
  })

  it('preserves trailing info metadata, tilde/4-backtick fences, indentation, and blockquotes', () => {
    expect(applyRewrite('```js title="demo.ts"\nx\n```', 0, 'typescript')).toBe(
      '```typescript title="demo.ts"\nx\n```',
    )
    expect(applyRewrite('~~~\necho 1\n~~~', 0, 'bash')).toBe('~~~bash\necho 1\n~~~')
    expect(applyRewrite('````\nx\n````', 0, 'markdown')).toBe('````markdown\nx\n````')
    expect(applyRewrite('  ```js\n  x\n  ```', 0, 'rust')).toBe('  ```rust\n  x\n  ```')
    expect(applyRewrite('> ```\n> x\n> ```', 0, 'python')).toBe('> ```python\n> x\n> ```')
  })

  it('returns null on no-op or invalid language tags', () => {
    expect(applyRewrite('```ts\nx\n```', 0, 'ts')).toBeNull()
    expect(applyRewrite('```\nx\n```', 0, '')).toBeNull()
    expect(applyRewrite('```ts\nx\n```', 0, 'has space')).toBeNull()
    expect(applyRewrite('```ts\nx\n```', 0, 'bad`tick')).toBeNull()
  })
})

describe('language catalog and search', () => {
  it('every non-plain language option resolves in CodeMirror language-data', () => {
    const catalog = getLanguageCatalog('Plain Text')
    expect(catalog[0].isPlain).toBe(true)
    expect(catalog.length).toBeGreaterThan(100)
    for (const opt of catalog.slice(1)) {
      const desc = LanguageDescription.matchLanguageName(languages, opt.tag, true)
      expect(desc, `tag "${opt.tag}" (${opt.name}) must resolve`).toBeTruthy()
    }
  })

  it('ranks exact alias and prefix matches first and matches current aliases', () => {
    const catalog = getLanguageCatalog('Plain Text')
    const tsHits = filterLanguages(catalog, 'ts')
    expect(tsHits[0]?.tag).toBe('typescript')

    const pyHits = filterLanguages(catalog, 'py')
    expect(pyHits[0]?.tag).toBe('python')

    const shHits = filterLanguages(catalog, 'sh')
    expect(shHits[0]?.tag).toBe('bash')

    expect(filterLanguages(catalog, 'zzzz_no_such_lang')).toEqual([])

    const tsOption = catalog.find((o) => o.tag === 'typescript')!
    expect(matchesCurrentLanguage(tsOption, 'ts')).toBe(true)
    expect(matchesCurrentLanguage(tsOption, 'TypeScript')).toBe(true)
    expect(matchesCurrentLanguage(catalog[0], '')).toBe(true)
    expect(matchesCurrentLanguage(catalog[0], 'ts')).toBe(false)
  })
})

describe('FenceHeaderWidget UI integration', () => {
  it('copies exact code content through platform.writeClipboardText and toggles copied feedback', async () => {
    vi.useFakeTimers()
    setLocale('zh')
    const writeSpy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(true)
    const { view } = mountHybridView('Intro\n\n```ts\n  const x = 1\n\n```\n')

    const copyBtn = view.dom.querySelector<HTMLButtonElement>('.wb-fence-copy-btn')!
    expect(copyBtn).toBeTruthy()
    expect(copyBtn.querySelector('.wb-fence-copy-label')?.textContent).toBe('复制')
    expect(copyBtn.querySelector('.wb-fence-copied-label')?.textContent).toBe('已复制')

    copyBtn.click()
    await Promise.resolve()

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(writeSpy).toHaveBeenCalledWith('  const x = 1\n')
    expect(copyBtn.classList.contains('is-copied')).toBe(true)

    vi.advanceTimersByTime(1600)
    expect(copyBtn.classList.contains('is-copied')).toBe(false)
    view.destroy()
  })

  it('shows localized placeholder when fence has no language and switches via keyboard with single undo', () => {
    setLocale('zh')
    const { view } = mountHybridView('Intro\n\n```\ndef hi():\n    return 1\n```\n')

    const langBtn = view.dom.querySelector<HTMLButtonElement>('.wb-fence-lang-btn')!
    expect(langBtn).toBeTruthy()
    expect(langBtn.classList.contains('wb-fence-lang-empty')).toBe(true)
    expect(langBtn.querySelector('.wb-fence-lang-text')?.textContent).toBe('选择语言')

    // Open language picker
    langBtn.click()
    const picker = document.body.querySelector<HTMLElement>('.wb-lang-picker')!
    expect(picker).toBeTruthy()
    const input = picker.querySelector<HTMLInputElement>('.wb-lang-picker-input')!
    expect(document.activeElement).toBe(input)

    // Filter to python, navigate down then back up, press Enter
    input.value = 'py'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const items = picker.querySelectorAll<HTMLButtonElement>('.wb-lang-picker-item')
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].dataset.tag).toBe('python')

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    expect(document.body.querySelector('.wb-lang-picker')).toBeNull()
    expect(view.state.doc.toString()).toBe('Intro\n\n```python\ndef hi():\n    return 1\n```\n')

    // Single undo restores the bare fence line
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('Intro\n\n```\ndef hi():\n    return 1\n```\n')
    view.destroy()
  })

  it('closes language picker on Escape, outside mousedown, and ignores IME composing keys', () => {
    setLocale('en')
    const { view } = mountHybridView('Intro\n\n```js\nconst a = 1\n```\n')

    const langBtn = view.dom.querySelector<HTMLButtonElement>('.wb-fence-lang-btn')!
    langBtn.click()
    const input = document.body.querySelector<HTMLInputElement>('.wb-lang-picker-input')!
    expect(input).toBeTruthy()

    // Composing Enter/Escape must not commit or close the picker
    const composingEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      isComposing: true,
    })
    input.dispatchEvent(composingEnter)
    expect(document.body.querySelector('.wb-lang-picker')).not.toBeNull()

    // Escape closes without editing document
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.body.querySelector('.wb-lang-picker')).toBeNull()
    expect(view.state.doc.toString()).toBe('Intro\n\n```js\nconst a = 1\n```\n')

    // Reopen and close via outside mousedown
    langBtn.click()
    expect(document.body.querySelector('.wb-lang-picker')).not.toBeNull()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(document.body.querySelector('.wb-lang-picker')).toBeNull()
    view.destroy()
  })

  it('resolves live fence position after edits above the code block and survives mode toggle + undo', async () => {
    setLocale('en')
    const writeSpy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(true)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = createMarkdownEditor({
      parent: host,
      doc: 'Top\n\n```js\nconst v = 42\n```\n',
      initialMode: 'hybrid',
      initialTable: [],
      onDocChanged: () => {},
    })

    // Insert extra lines above the code block to shift offsets while widget DOM is reused
    view.dispatch({ changes: { from: 0, to: 0, insert: 'Line A\nLine B\n' } })

    const copyBtn = view.dom.querySelector<HTMLButtonElement>('.wb-fence-copy-btn')!
    copyBtn.click()
    await Promise.resolve()
    expect(writeSpy).toHaveBeenCalledWith('const v = 42')

    const langBtn = view.dom.querySelector<HTMLButtonElement>('.wb-fence-lang-btn')!
    langBtn.click()
    const rustItem = document.body.querySelector<HTMLButtonElement>(
      '.wb-lang-picker-item[data-tag="rust"]',
    )!
    expect(rustItem).toBeTruthy()
    rustItem.click()
    expect(view.state.doc.toString()).toContain('```rust\nconst v = 42\n```')

    // Source mode removes fence header; toggling back to hybrid and undoing restores ```js
    toggleMode(view, 'hybrid')
    expect(view.dom.querySelector('.wb-fence-header')).toBeNull()
    toggleMode(view, 'source')
    expect(view.dom.querySelector('.wb-fence-header')).not.toBeNull()
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toContain('```js\nconst v = 42\n```')
    view.destroy()
  })

  it('renders Send to Terminal button in editable hybrid mode, hides it in readOnly preview, and extracts code at cursor (Issue #164)', () => {
    setLocale('en')
    const sent: string[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = createMarkdownEditor({
      parent: host,
      doc: 'Intro\n\n```bash\necho hello\nls -la\n```\n\nOutro\n',
      initialMode: 'hybrid',
      initialTable: [],
      onDocChanged: () => {},
      onSendToTerminal: (code) => sent.push(code),
    })

    const sendBtn = view.dom.querySelector<HTMLButtonElement>('.wb-fence-send-btn')
    expect(sendBtn).not.toBeNull()
    expect(sendBtn!.dataset.codeblockAction).toBe('send-to-terminal')
    sendBtn!.click()
    expect(sent).toEqual(['echo hello\nls -la'])

    // Cursor inside code block extracts content; outside returns null.
    const bodyPos = view.state.doc.toString().indexOf('ls -la')
    view.dispatch({ selection: { anchor: bodyPos } })
    expect(extractFencedCodeAtCursor(view.state)).toBe('echo hello\nls -la')
    view.dispatch({ selection: { anchor: 0 } })
    expect(extractFencedCodeAtCursor(view.state)).toBeNull()

    // Read-only preview mode must NOT render the Send to Terminal button.
    const previewHost = document.createElement('div')
    document.body.appendChild(previewHost)
    const preview = createPreviewEditor({
      parent: previewHost,
      doc: view.state.doc,
      docPath: null,
    })
    expect(preview.view.dom.querySelector('.wb-fence-send-btn')).toBeNull()
    expect(preview.view.dom.querySelector('.wb-fence-copy-btn')).not.toBeNull()

    preview.dispose()
    view.destroy()
  })
})
