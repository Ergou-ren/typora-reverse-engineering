// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { sharedMarkdownExtensions } from './parserConfig'
import {
  canRichPasteAt,
  decodeDataImageUri,
  exceedsRichPasteLimit,
  htmlToMarkdown,
  MAX_RICH_PASTE_BYTES,
  resolveRichPasteImages,
} from './richPaste'
import { createMarkdownEditor, toggleMode } from './editor'
import { markdownCommands } from './commands'
import { buildMenuSpec } from '../../menu'
import { initCommandsSync, registerModule } from '../../commands'
import { mergeBindings } from '../../commands/keymap'
import { coreDefaultBindings } from '../../commands/defaults'
import { platform } from '../../platform'
import { sanitizeForRichPaste } from '../export/sanitize'

// jsdom does not implement Range.getClientRects, which CM6's rAF measure calls
// while async tests flush microtasks/timers.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }) as unknown as DOMRectList
}

function readFixture(name: string): string {
  return readFileSync(resolve(process.cwd(), 'test-data/rich-paste', name), 'utf8')
}

function stateFor(doc: string, from: number, to = from): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.range(from, to),
    extensions: [markdown({ extensions: sharedMarkdownExtensions, pasteURLAsLink: false })],
  })
}

function dispatchPaste(
  target: EventTarget,
  data: { html?: string; plain?: string; files?: File[] },
): Event {
  const ev = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'clipboardData', {
    value: {
      getData(type: string) {
        if (type === 'text/html') return data.html ?? ''
        if (type === 'text/plain') return data.plain ?? ''
        return ''
      },
      files: data.files ?? [],
    },
  })
  target.dispatchEvent(ev)
  return ev
}

async function flushAsync(): Promise<void> {
  await new Promise((r) => setTimeout(r, 30))
}

describe('htmlToMarkdown — fixed fixtures (Issue #58, ADR 0013 §2.3)', () => {
  it('converts a web article fixture into clean Markdown with no excess blank lines', async () => {
    const res = await htmlToMarkdown(readFixture('web-article.html'))
    expect(res.dataImages).toHaveLength(0)
    expect(res.skippedImages).toBe(0)
    expect(res.markdown).toBe(
      [
        '# Technical Writing Guide',
        '',
        'Good docs use **clear prose**, *emphasis*, ~~old habits~~, and `inlineCode()`.',
        '',
        '> Keep every paragraph focused on one idea.',
        '',
        '## Key Steps',
        '',
        '1. Draft the outline',
        '2. Verify with [the spec](https://example.com/spec "Spec")',
        '',
        '- Parent bullet',
        '  - Nested bullet',
        '- Second bullet',
        '',
        '```js',
        'const greeting = "hello";',
        'console.log(greeting);',
        '```',
        '',
        '| Format | Speed |',
        '| :--- | ---: |',
        '| Markdown | Fast |',
        '| HTML \\| Rich | Clean |',
        '',
        '![Architecture](https://example.com/diagram.png)',
      ].join('\n'),
    )
  })

  it('converts a Microsoft Word fixture, stripping Office markup and counting skipped local file images', async () => {
    const res = await htmlToMarkdown(readFixture('word.html'))
    expect(res.dataImages).toHaveLength(0)
    expect(res.skippedImages).toBe(1)
    expect(res.markdown).not.toContain('MsoNormal')
    expect(res.markdown).not.toContain('WordDocument')
    expect(res.markdown).not.toContain('file:///')
    expect(res.markdown).toBe(
      [
        '## Project Plan',
        '',
        'Status: **Active** and *reviewed* with ~~legacy~~ notes.',
        '',
        '- First milestone',
        '- Second milestone',
        '',
        '| Owner | Task |',
        '| --- | --- |',
        '| Alice | Write ADR |',
      ].join('\n'),
    )
  })

  it('converts a Google Docs fixture, unwrapping normal-weight <b> and queueing data:image/* for import', async () => {
    const res = await htmlToMarkdown(readFixture('google-docs.html'))
    expect(res.skippedImages).toBe(0)
    expect(res.dataImages).toHaveLength(1)
    expect(res.dataImages[0].mime).toBe('image/png')
    expect(res.dataImages[0].alt).toBe('Pixel')
    expect(res.dataImages[0].bytes.length).toBeGreaterThan(20)

    const imported = await resolveRichPasteImages(res, {
      ensureDocPath: async () => '/docs/note.md',
      importImage: async (_docPath, _bytes, fileName, mime) => {
        expect(mime).toBe('image/png')
        expect(fileName).toMatch(/^image-\d{8}-\d{6}\.png$/)
        return 'assets/image-20261215-150000.png'
      },
      showError: () => {},
    })
    expect(imported.skippedImages).toBe(0)
    expect(imported.markdown).toBe(
      [
        '## Meeting Notes',
        '',
        'We agreed on **tight scope**, *fast iterations*, and dropping ~~extra fluff~~.',
        '',
        '- Ship parser fix',
        '- Review [ADR 0013](https://docs.example.com/adr)',
        '',
        '![Pixel](assets/image-20261215-150000.png)',
      ].join('\n'),
    )
  })

  it('converts a Feishu (Lark Docs) fixture with todos, code block language, and zero-width cleanup', async () => {
    const res = await htmlToMarkdown(readFixture('feishu.html'))
    expect(res.dataImages).toHaveLength(0)
    expect(res.skippedImages).toBe(0)
    expect(res.markdown).not.toContain('\u200b')
    expect(res.markdown).toBe(
      [
        '# 需求评审纪要',
        '',
        '核心结论：**按期交付**，并保留 [飞书原文档](https://feishu.example.com/doc/1)。',
        '',
        '- [x] 完成 ADR 0013 评审',
        '- [ ] 补充真机回归截图',
        '',
        '> 所有输入先经 DOMPurify 过滤。',
        '',
        '```typescript',
        'const ok = true',
        'export default ok',
        '```',
        '',
        '| 模块 | 状态 |',
        '| --- | --- |',
        '| 富文本粘贴 | 进行中 |',
      ].join('\n'),
    )
  })

  it('converts a GitHub page fixture with empty heading anchor stripped, task lists, and syntax-highlighted pre', async () => {
    const res = await htmlToMarkdown(readFixture('github.html'))
    expect(res.dataImages).toHaveLength(0)
    expect(res.skippedImages).toBe(0)
    expect(res.markdown).toBe(
      [
        '## Release Checklist',
        '',
        '- [x] Run `npm test`',
        '- [ ] Verify macOS build',
        '',
        '```ts',
        'export function sum(a: number, b: number) {',
        '  return a + b',
        '}',
        '```',
        '',
        '| Platform | Result |',
        '| :---: | :--- |',
        '| macOS | Pass |',
        '',
        '![CI Badge](https://github.example.com/badge.png)',
      ].join('\n'),
    )

    // WebKit clipboard HTML often emits `&nbsp;` after `<input type="checkbox">`.
    const webkitTask = await htmlToMarkdown(
      '<ul><li><input type="checkbox" checked>&nbsp;WebKit task</li></ul>',
    )
    expect(webkitTask.markdown).toBe('- [x] WebKit task')
  })
})

describe('rich-paste sanitization, security, and size/perf budgets', () => {
  it('strips scripts, event handlers, iframes, svgs, styles, and javascript: links', async () => {
    const malicious = [
      '<style>body{display:none}</style>',
      '<script>window.__xss = 1</script>',
      '<p onclick="window.__xss = 2">Safe <strong>text</strong></p>',
      '<img src="x" onerror="window.__xss = 3">',
      '<a href="javascript:alert(1)">Click</a>',
      '<a href="  JaVaScRiPt:alert(2)">Obfuscated</a>',
      '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
      '<svg onload="alert(1)"><circle/></svg>',
    ].join('')

    const sanitized = sanitizeForRichPaste(malicious)
    expect(sanitized).not.toMatch(/script|onerror|onclick|onload|javascript:|iframe|svg|<style/i)

    const res = await htmlToMarkdown(malicious)
    expect(res.markdown).toContain('Safe **text**')
    expect(res.markdown).toContain('Click')
    expect(res.markdown).not.toContain('javascript:')
    expect(res.markdown).not.toContain('<script')
    expect(res.markdown).not.toContain('onerror')
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined()
  })

  it('decodes valid data:image/* URIs and rejects unsupported MIME or invalid base64', () => {
    const validPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const decoded = decodeDataImageUri(validPng)
    expect(decoded).not.toBeNull()
    expect(decoded!.mime).toBe('image/png')
    expect(decoded!.bytes.length).toBeGreaterThan(20)

    expect(decodeDataImageUri('data:text/html;base64,PGgxPmhpPC9oMT4=')).toBeNull()
    expect(decodeDataImageUri('data:image/tiff;base64,AAAA')).toBeNull()
    expect(decodeDataImageUri('data:image/png;base64,')).toBeNull()
  })

  it('converts ~1 MB of realistic HTML cleanly without hanging', async () => {
    const chunk =
      '<h2>Section Heading</h2><p>Paragraph with <strong>bold</strong>, <em>italic</em>, and <a href="https://example.com">link</a>.</p><ul><li>Item A</li><li>Item B</li></ul>'
    const repeats = Math.ceil((1024 * 1024) / chunk.length)
    const bigHtml = `<div>${chunk.repeat(repeats)}</div>`
    expect(bigHtml.length).toBeGreaterThanOrEqual(1024 * 1024)
    expect(exceedsRichPasteLimit(bigHtml)).toBe(false)

    const t0 = performance.now()
    const res = await htmlToMarkdown(bigHtml)
    const elapsedMs = performance.now() - t0

    expect(res.markdown).toContain('## Section Heading')
    expect(res.markdown).toContain('**bold**')
    // Must complete promptly without freezing the UI.
    expect(elapsedMs).toBeLessThan(10_000)
  }, 15_000)

  it('flags HTML exceeding 2 MiB via exceedsRichPasteLimit', () => {
    expect(exceedsRichPasteLimit('a'.repeat(MAX_RICH_PASTE_BYTES + 1))).toBe(true)
    expect(exceedsRichPasteLimit('a'.repeat(1024))).toBe(false)
  })
})

describe('canRichPasteAt — context guards', () => {
  it('allows normal prose, headings, lists, and blockquotes', () => {
    expect(canRichPasteAt(stateFor('Hello world', 5))).toBe(true)
    expect(canRichPasteAt(stateFor('# Title', 7))).toBe(true)
    expect(canRichPasteAt(stateFor('- item', 6))).toBe(true)
    // Cursor right after closing backtick of inline code is outside inline code.
    expect(canRichPasteAt(stateFor('`code` ', 6))).toBe(true)
  })

  it('blocks rich paste inside fenced code, indented code, inline code, math, and front matter', () => {
    const fenced = '```ts\nconst x = 1\n```'
    expect(canRichPasteAt(stateFor(fenced, fenced.indexOf('const')))).toBe(false)

    const indented = '    const y = 2'
    expect(canRichPasteAt(stateFor(indented, indented.indexOf('const')))).toBe(false)

    const inlineCode = 'run `cmd` now'
    expect(canRichPasteAt(stateFor(inlineCode, inlineCode.indexOf('cmd') + 1))).toBe(false)

    const inlineMath = 'val $a + b$ end'
    expect(canRichPasteAt(stateFor(inlineMath, inlineMath.indexOf('a + b') + 1))).toBe(false)

    const blockMath = '$$\nx + y\n$$'
    expect(canRichPasteAt(stateFor(blockMath, blockMath.indexOf('x + y')))).toBe(false)

    const fm = '---\ntitle: Demo\n---\n\nbody'
    expect(canRichPasteAt(stateFor(fm, fm.indexOf('Demo')))).toBe(false)
  })
})

describe('richPasteExtension & editor.pasteAsPlainText in EditorView', () => {
  function mount(
    doc: string,
    opts: {
      mode?: 'hybrid' | 'source'
      statuses?: string[]
      importImage?: (
        docPath: string,
        bytes: Uint8Array,
        fileName: string | null,
        mime: string,
      ) => Promise<string>
      ensureDocPath?: () => Promise<string | null>
    } = {},
  ): EditorView {
    const parent = document.createElement('div')
    document.body.append(parent)
    return createMarkdownEditor({
      parent,
      doc,
      initialMode: opts.mode ?? 'hybrid',
      initialTable: [],
      onDocChanged: () => {},
      imageImport: {
        ensureDocPath: opts.ensureDocPath ?? (async () => '/docs/note.md'),
        importImage: opts.importImage ?? (async () => 'assets/image-test.png'),
        showError: () => {},
        showStatus: (m) => opts.statuses?.push(m),
      },
    })
  }

  it('converts rich HTML on paste, reports skipped local images, and restores in a single undo step', async () => {
    const statuses: string[] = []
    const view = mount('Start: ', { statuses })
    try {
      view.dispatch({ selection: EditorSelection.cursor(7) })
      const ev = dispatchPaste(view.contentDOM, {
        html: '<p><strong>Bold</strong> and <img src="file:///tmp/a.png"></p>',
        plain: 'Bold and ',
      })
      expect(ev.defaultPrevented).toBe(true)
      await flushAsync()

      expect(view.state.doc.toString()).toBe('Start: **Bold** and')
      expect(statuses).toHaveLength(1)
      expect(statuses[0]).toContain('1')

      // Single undo restores exact original document across hybrid/source toggle.
      toggleMode(view, 'hybrid')
      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe('Start: ')
    } finally {
      view.destroy()
    }
  })

  it('falls back to plain text inside fenced code blocks, inline code, and nested table cells', async () => {
    const vCode = mount('```ts\nconst a = 1\n```')
    try {
      const pos = vCode.state.doc.toString().indexOf('1')
      vCode.dispatch({ selection: EditorSelection.range(pos, pos + 1) })
      dispatchPaste(vCode.contentDOM, {
        html: '<strong>42</strong>',
        plain: '42',
      })
      await flushAsync()
      expect(vCode.state.doc.toString()).toBe('```ts\nconst a = 42\n```')
    } finally {
      vCode.destroy()
    }

    const vInline = mount('run `old` now')
    try {
      const from = vInline.state.doc.toString().indexOf('old')
      vInline.dispatch({ selection: EditorSelection.range(from, from + 3) })
      dispatchPaste(vInline.contentDOM, {
        html: '<em>new</em>',
        plain: 'new',
      })
      await flushAsync()
      expect(vInline.state.doc.toString()).toBe('run `new` now')
    } finally {
      vInline.destroy()
    }

    // Real rendered table cell widget must keep plain-text paste (no Markdown conversion).
    const vTable = mount('Intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n')
    try {
      vTable.dispatch({ selection: EditorSelection.cursor(0) })
      await flushAsync()
      const realCell = vTable.dom.querySelector<HTMLElement>('.wb-table td.wb-table-cell')
      expect(realCell).not.toBeNull()
      realCell!.focus()
      const range = document.createRange()
      range.selectNodeContents(realCell!)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      dispatchPaste(realCell!, {
        html: '<strong>Rich</strong>',
        plain: 'Rich',
      })
      await flushAsync()
      expect(vTable.state.doc.toString()).toContain('| Rich | 2 |')
      expect(vTable.state.doc.toString()).not.toContain('**Rich**')
    } finally {
      vTable.destroy()
    }
  })

  it('falls back to plain text with status notice when HTML exceeds 2 MiB', async () => {
    const statuses: string[] = []
    const view = mount('Prefix ', { statuses })
    try {
      view.dispatch({ selection: EditorSelection.cursor(7) })
      const hugeHtml = `<p>${'x'.repeat(MAX_RICH_PASTE_BYTES + 100)}</p>`
      dispatchPaste(view.contentDOM, {
        html: hugeHtml,
        plain: 'PLAIN_FALLBACK',
      })
      await flushAsync()
      expect(view.state.doc.toString()).toBe('Prefix PLAIN_FALLBACK')
      expect(statuses).toHaveLength(1)
    } finally {
      view.destroy()
    }
  })

  it('keeps Issue #59 pasteUrlExtension priority when pasting a URL over selected text even with text/html', async () => {
    const view = mount('Read docs now')
    try {
      view.dispatch({ selection: EditorSelection.range(5, 9) })
      dispatchPaste(view.contentDOM, {
        html: '<a href="https://example.com">Example Site</a>',
        plain: 'https://example.com',
      })
      await flushAsync()
      expect(view.state.doc.toString()).toBe('Read [docs](https://example.com) now')
    } finally {
      view.destroy()
    }
  })

  it('does not intercept paste while IME composing', async () => {
    const view = mount('Hello ')
    try {
      view.dispatch({ selection: EditorSelection.cursor(6) })
      Object.defineProperty(view, 'composing', { value: true, configurable: true })
      dispatchPaste(view.contentDOM, {
        html: '<strong>World</strong>',
        plain: 'World',
      })
      await flushAsync()
      expect(view.state.doc.toString()).not.toContain('**World**')
      Object.defineProperty(view, 'composing', { value: false, configurable: true })
    } finally {
      view.destroy()
    }
  })

  it('registers editor.pasteAsPlainText with Alt-Shift-Mod-v (no conflicts), exposes it in Edit menu, and inserts plain text', async () => {
    const { commands, bindings } = markdownCommands({
      getMode: () => 'hybrid',
      onToggleMode: () => {},
    })
    const cmd = commands.find((c) => c.id === 'editor.pasteAsPlainText')
    expect(cmd).toBeDefined()
    expect(
      bindings.some((b) => b.command === 'editor.pasteAsPlainText' && b.key === 'Alt-Shift-Mod-v'),
    ).toBe(true)

    // Verify no keybinding conflicts with core defaults + markdown bindings.
    const commandIds = new Set<string>([
      ...coreDefaultBindings.map((b) => b.command),
      ...commands.map((c) => c.id),
    ])
    const commandScopes = new Map<string, 'global' | 'module:markdown'>()
    for (const b of coreDefaultBindings) commandScopes.set(b.command, 'global')
    for (const c of commands) commandScopes.set(c.id, 'module:markdown')

    const merged = mergeBindings({
      core: coreDefaultBindings,
      modules: bindings,
      user: [],
      os: 'mac',
      commandIds,
      commandScopes,
    })
    expect(merged.warnings).toEqual([])
    registerModule(commands, bindings)
    initCommandsSync(() => ({ editor: null, card: null }))
    const menu = buildMenuSpec(['module:markdown', 'global'])
    const editMenu = menu.submenus.find((s) =>
      s.items.some((i) => i.kind === 'predefined' && i.name === 'paste'),
    )
    expect(editMenu).toBeDefined()
    expect(
      editMenu!.items.some(
        (i) => i.kind === 'command' && i.id === 'editor.pasteAsPlainText' && i.accelerator,
      ),
    ).toBe(true)

    // Executing editor.pasteAsPlainText inserts raw clipboard text without URL or HTML conversion.
    const spy = vi.spyOn(platform, 'readClipboardText').mockResolvedValue('https://example.com')
    const view = mount('Hello world')
    try {
      view.dispatch({ selection: EditorSelection.range(6, 11) })
      expect(cmd!.run({ editor: view, card: null })).toBe(true)
      await flushAsync()
      expect(view.state.doc.toString()).toBe('Hello https://example.com')
      // Single undo restores the original text.
      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe('Hello world')
    } finally {
      spy.mockRestore()
      view.destroy()
    }
  })
})
