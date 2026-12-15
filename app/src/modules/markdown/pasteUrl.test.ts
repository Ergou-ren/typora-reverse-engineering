// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { sharedMarkdownExtensions } from './parserConfig'
import {
  canAutoLinkRange,
  escapeLinkText,
  formatMarkdownLink,
  parsePasteUrl,
  pasteUrlTransaction,
} from './pasteUrl'
import { createMarkdownEditor, toggleMode } from './editor'

function stateFor(doc: string, from: number, to = from): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.range(from, to),
    extensions: [markdown({ extensions: sharedMarkdownExtensions })],
  })
}

function dispatchPaste(
  target: EventTarget,
  plainText: string,
  extra: Record<string, string> = {},
): Event {
  const ev = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'clipboardData', {
    value: {
      getData(type: string) {
        if (type === 'text/plain') return plainText
        return extra[type] ?? ''
      },
      files: [],
    },
  })
  target.dispatchEvent(ev)
  return ev
}

describe('parsePasteUrl', () => {
  it('accepts single http://, https://, and mailto: URLs verbatim', () => {
    const valid = [
      'https://example.com',
      'http://example.org/docs/guide?tab=1#top',
      'HTTPS://EXAMPLE.COM/CasePreserved',
      'http://localhost:3000/api',
      'https://en.wikipedia.org/wiki/Markdown_(markup)',
      'https://example.com/文档/路径',
      'mailto:user@example.com',
      'MAILTO:team@example.org?subject=Hello',
      'mailto:a@example.com,b@example.org',
    ]
    for (const url of valid) {
      expect(parsePasteUrl(url), url).toBe(url)
    }
  })

  it('rejects non-URLs, spaces, multi-line text, angle brackets, and disallowed schemes', () => {
    const invalid = [
      '',
      'hello world',
      'example.com',
      './relative/path.md',
      '/abs/path.md',
      'https://',
      'http://',
      'http:///missing-host',
      'https://?query=only',
      'http:example.com',
      'mailto:',
      'mailto:not-an-email',
      'mailto:@example.com',
      'mailto:user@',
      'mailto:a@b@c.com',
      'mailto:a@b.com,',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'file:///etc/passwd',
      'ftp://files.example.com/a.zip',
      'tel:+1234567890',
      'vbscript:msgbox(1)',
      'https://a.com https://b.com',
      ' https://a.com',
      'https://a.com ',
      'https://a.com\n',
      'https://a.com\nhttps://b.com',
      'https://a.com\r\nhttps://b.com',
      'https://a.com\tfoo',
      'https://a.com/\u0007bell',
      '<https://a.com>',
      'https://a.com/<script>',
    ]
    for (const raw of invalid) {
      expect(parsePasteUrl(raw), JSON.stringify(raw)).toBeNull()
    }
  })
})

describe('escapeLinkText & formatMarkdownLink', () => {
  it('escapes unescaped brackets without double-escaping existing escapes', () => {
    expect(escapeLinkText('plain text')).toBe('plain text')
    expect(escapeLinkText('array[0]')).toBe('array\\[0\\]')
    expect(escapeLinkText('already \\[escaped\\]')).toBe('already \\[escaped\\]')
    expect(escapeLinkText('slash\\\\[unescaped]')).toBe('slash\\\\\\[unescaped\\]')
  })

  it('formats [text](url) directly when parens are balanced and wraps unbalanced URLs in <…>', () => {
    expect(formatMarkdownLink('阅读文档', 'https://example.com')).toBe(
      '[阅读文档](https://example.com)',
    )
    expect(formatMarkdownLink('Markdown', 'https://en.wikipedia.org/wiki/Markdown_(markup)')).toBe(
      '[Markdown](https://en.wikipedia.org/wiki/Markdown_(markup))',
    )
    expect(formatMarkdownLink('odd', 'https://example.com/a)b')).toBe(
      '[odd](<https://example.com/a)b>)',
    )
    expect(formatMarkdownLink('item[1]', 'https://example.com')).toBe(
      '[item\\[1\\]](https://example.com)',
    )
  })
})

describe('canAutoLinkRange & pasteUrlTransaction', () => {
  it('converts selected plain text across paragraphs, headings, lists, and emphasis', () => {
    const cases: [string, string, string][] = [
      ['Hello world', 'world', 'Hello [world](https://example.com)'],
      ['# Section Title', 'Title', '# Section [Title](https://example.com)'],
      ['- list item here', 'item', '- list [item](https://example.com) here'],
      ['> quoted text', 'quoted', '> [quoted](https://example.com) text'],
      ['**bold words**', 'bold', '**[bold](https://example.com) words**'],
      ['==highlighted==', 'highlighted', '==[highlighted](https://example.com)=='],
    ]
    for (const [doc, target, expected] of cases) {
      const from = doc.indexOf(target)
      const st = stateFor(doc, from, from + target.length)
      const tr = pasteUrlTransaction(st, 'https://example.com')
      expect(tr, doc).not.toBeNull()
      const next = st.update(tr!).state
      expect(next.doc.toString()).toBe(expected)
    }
  })

  it('allows converting text immediately adjacent to a link or inline code', () => {
    const doc1 = '[a](https://a.com)hello'
    const s1 = stateFor(doc1, doc1.indexOf('hello'), doc1.length)
    const tr1 = pasteUrlTransaction(s1, 'https://b.com')
    expect(tr1).not.toBeNull()
    expect(s1.update(tr1!).state.doc.toString()).toBe('[a](https://a.com)[hello](https://b.com)')

    const doc2 = '`code`hello'
    const s2 = stateFor(doc2, doc2.indexOf('hello'), doc2.length)
    const tr2 = pasteUrlTransaction(s2, 'https://b.com')
    expect(tr2).not.toBeNull()
    expect(s2.update(tr2!).state.doc.toString()).toBe('`code`[hello](https://b.com)')
  })

  it('allows wrapping a complete inline code span or a phrase containing inline code', () => {
    const doc = 'see `foo` here'
    const codeFrom = doc.indexOf('`foo`')
    const s1 = stateFor(doc, codeFrom, codeFrom + 5)
    expect(s1.update(pasteUrlTransaction(s1, 'https://example.com')!).state.doc.toString()).toBe(
      'see [`foo`](https://example.com) here',
    )

    const s2 = stateFor(doc, 0, doc.length)
    expect(s2.update(pasteUrlTransaction(s2, 'https://example.com')!).state.doc.toString()).toBe(
      '[see `foo` here](https://example.com)',
    )
  })

  it('does NOT convert when selection is empty, whitespace-only, multi-line, or already a URL', () => {
    expect(pasteUrlTransaction(stateFor('hello', 2, 2), 'https://example.com')).toBeNull()
    expect(pasteUrlTransaction(stateFor('a   b', 1, 4), 'https://example.com')).toBeNull()
    expect(pasteUrlTransaction(stateFor('line 1\nline 2', 2, 10), 'https://example.com')).toBeNull()
    expect(
      pasteUrlTransaction(stateFor('see https://old.com here', 4, 19), 'https://new.com'),
    ).toBeNull()
  })

  it('does NOT convert inside fenced code blocks, indented code blocks, or inline code', () => {
    const fenced = '```ts\nconst foo = 1\n```'
    const fFrom = fenced.indexOf('foo')
    expect(canAutoLinkRange(stateFor(fenced, fFrom, fFrom + 3), fFrom, fFrom + 3)).toBe(false)

    const indented = '    const bar = 2'
    const iFrom = indented.indexOf('bar')
    expect(canAutoLinkRange(stateFor(indented, iFrom, iFrom + 3), iFrom, iFrom + 3)).toBe(false)

    const inlineCode = 'run `myCmd` now'
    const cFrom = inlineCode.indexOf('myCmd')
    expect(canAutoLinkRange(stateFor(inlineCode, cFrom, cFrom + 5), cFrom, cFrom + 5)).toBe(false)
    // Partial overlap with inline code delimiters is also blocked.
    expect(canAutoLinkRange(stateFor(inlineCode, cFrom - 1, cFrom + 2), cFrom - 1, cFrom + 2)).toBe(
      false,
    )
  })

  it('does NOT convert inside links, reference links, images, autolinks, or link definitions', () => {
    const inlineLink = 'see [click here](https://old.com) now'
    const labelFrom = inlineLink.indexOf('click')
    expect(
      canAutoLinkRange(stateFor(inlineLink, labelFrom, labelFrom + 5), labelFrom, labelFrom + 5),
    ).toBe(false)
    const destFrom = inlineLink.indexOf('old')
    expect(
      canAutoLinkRange(stateFor(inlineLink, destFrom, destFrom + 3), destFrom, destFrom + 3),
    ).toBe(false)
    // Selecting the entire link or a range spanning it must not nest links.
    const linkStart = inlineLink.indexOf('[click')
    const linkEnd = inlineLink.indexOf(')') + 1
    expect(canAutoLinkRange(stateFor(inlineLink, linkStart, linkEnd), linkStart, linkEnd)).toBe(
      false,
    )
    expect(canAutoLinkRange(stateFor(inlineLink, 0, inlineLink.length), 0, inlineLink.length)).toBe(
      false,
    )

    const refLink = '[docs][r]\n\n[r]: https://old.com'
    expect(canAutoLinkRange(stateFor(refLink, 1, 5), 1, 5)).toBe(false)
    const defFrom = refLink.indexOf('old')
    expect(canAutoLinkRange(stateFor(refLink, defFrom, defFrom + 3), defFrom, defFrom + 3)).toBe(
      false,
    )

    const img = '![my photo](assets/pic.png)'
    expect(canAutoLinkRange(stateFor(img, 2, 10), 2, 10)).toBe(false)

    const autolink = 'visit <https://old.com> today'
    const aFrom = autolink.indexOf('old')
    expect(canAutoLinkRange(stateFor(autolink, aFrom, aFrom + 3), aFrom, aFrom + 3)).toBe(false)
  })

  it('does NOT convert inside math, front matter, footnote refs, or HTML blocks', () => {
    const inlineMath = 'value $x + y$ end'
    const mFrom = inlineMath.indexOf('x + y')
    expect(canAutoLinkRange(stateFor(inlineMath, mFrom, mFrom + 5), mFrom, mFrom + 5)).toBe(false)

    const blockMath = '$$\na + b\n$$'
    const bmFrom = blockMath.indexOf('a + b')
    expect(canAutoLinkRange(stateFor(blockMath, bmFrom, bmFrom + 5), bmFrom, bmFrom + 5)).toBe(
      false,
    )

    const fm = '---\ntitle: My Note\n---\n\nbody'
    const fmFrom = fm.indexOf('My Note')
    expect(canAutoLinkRange(stateFor(fm, fmFrom, fmFrom + 7), fmFrom, fmFrom + 7)).toBe(false)

    const fn = 'see note[^ref1] here'
    const fnFrom = fn.indexOf('ref1')
    expect(canAutoLinkRange(stateFor(fn, fnFrom, fnFrom + 4), fnFrom, fnFrom + 4)).toBe(false)

    const htmlBlock = '<div>\nhello\n</div>'
    const hFrom = htmlBlock.indexOf('hello')
    expect(canAutoLinkRange(stateFor(htmlBlock, hFrom, hFrom + 5), hFrom, hFrom + 5)).toBe(false)
  })

  it('supports multiple eligible selections in one transaction and bails out if any is ineligible', () => {
    const doc = 'alpha and beta'
    const st = EditorState.create({
      doc,
      selection: EditorSelection.create([
        EditorSelection.range(0, 5),
        EditorSelection.range(10, 14),
      ]),
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        markdown({ extensions: sharedMarkdownExtensions }),
      ],
    })
    const tr = pasteUrlTransaction(st, 'https://example.com')
    expect(tr).not.toBeNull()
    expect(st.update(tr!).state.doc.toString()).toBe(
      '[alpha](https://example.com) and [beta](https://example.com)',
    )

    const mixed = EditorState.create({
      doc: 'alpha and `beta`',
      selection: EditorSelection.create([
        EditorSelection.range(0, 5),
        EditorSelection.range(11, 15),
      ]),
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        markdown({ extensions: sharedMarkdownExtensions }),
      ],
    })
    expect(pasteUrlTransaction(mixed, 'https://example.com')).toBeNull()
  })

  it('returns null on read-only editor state', () => {
    const st = EditorState.create({
      doc: 'hello world',
      selection: EditorSelection.range(0, 5),
      extensions: [
        markdown({ extensions: sharedMarkdownExtensions }),
        EditorState.readOnly.of(true),
      ],
    })
    expect(pasteUrlTransaction(st, 'https://example.com')).toBeNull()
  })
})

describe('pasteUrlExtension in EditorView', () => {
  function mount(doc: string, mode: 'hybrid' | 'source' = 'hybrid'): EditorView {
    const parent = document.createElement('div')
    document.body.append(parent)
    return createMarkdownEditor({
      parent,
      doc,
      initialMode: mode,
      initialTable: [],
      onDocChanged: () => {},
    })
  }

  it('wraps selection on URL paste, places cursor after ), and restores via single undo', () => {
    const view = mount('Hello ')
    try {
      // Simulate immediate typing followed by selection + URL paste (<500ms)
      // to ensure `input.paste` stays a separate undo step from typing.
      view.dispatch({
        changes: { from: 6, to: 6, insert: 'Workbench' },
        selection: EditorSelection.range(6, 15),
        userEvent: 'input.type',
      })

      const ev = dispatchPaste(view.contentDOM, 'https://example.com/docs', {
        'text/html': '<a href="https://example.com/docs">Docs</a>',
      })
      expect(ev.defaultPrevented).toBe(true)
      expect(view.state.doc.toString()).toBe('Hello [Workbench](https://example.com/docs)')
      expect(view.state.selection.main.from).toBe(view.state.doc.length)
      expect(view.state.selection.main.empty).toBe(true)

      // Single undo restores the original text and selection (not the typed word).
      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe('Hello Workbench')
      expect(view.state.selection.main.from).toBe(6)
      expect(view.state.selection.main.to).toBe(15)
    } finally {
      view.destroy()
    }
  })

  it('handles http:// and mailto: pastes and preserves undo across hybrid/source mode toggle', () => {
    const view = mount('Contact support team', 'hybrid')
    try {
      const from = 'Contact '.length
      const to = from + 'support'.length
      view.dispatch({ selection: EditorSelection.range(from, to) })

      const ev = dispatchPaste(view.contentDOM, 'mailto:help@example.com')
      expect(ev.defaultPrevented).toBe(true)
      expect(view.state.doc.toString()).toBe('Contact [support](mailto:help@example.com) team')

      // Toggle to source mode, undo still restores cleanly in one step.
      toggleMode(view, 'hybrid')
      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe('Contact support team')

      // Works in source mode too.
      view.dispatch({ selection: EditorSelection.range(from, to) })
      const ev2 = dispatchPaste(view.contentDOM, 'http://status.example.com')
      expect(ev2.defaultPrevented).toBe(true)
      expect(view.state.doc.toString()).toBe('Contact [support](http://status.example.com) team')
    } finally {
      view.destroy()
    }
  })

  it('falls through to plain paste when no selection, invalid/multi-line URL, code, or link', () => {
    // No selection (caret only): plain URL inserted verbatim, not wrapped.
    const vCaret = mount('Hello')
    try {
      vCaret.dispatch({ selection: EditorSelection.cursor(5) })
      dispatchPaste(vCaret.contentDOM, 'https://example.com')
      expect(vCaret.state.doc.toString()).toBe('Hellohttps://example.com')
    } finally {
      vCaret.destroy()
    }

    // Inside link text: replaces text with raw URL instead of nesting a link.
    const vLink = mount('See [link](https://a.com)')
    try {
      vLink.dispatch({ selection: EditorSelection.range(5, 9) })
      dispatchPaste(vLink.contentDOM, 'https://b.com')
      expect(vLink.state.doc.toString()).toBe('See [https://b.com](https://a.com)')
    } finally {
      vLink.destroy()
    }

    // Inside inline code: replaces text with raw URL instead of inserting []().
    const vCode = mount('Run `code` now')
    try {
      vCode.dispatch({ selection: EditorSelection.range(5, 9) })
      dispatchPaste(vCode.contentDOM, 'https://example.com')
      expect(vCode.state.doc.toString()).toBe('Run `https://example.com` now')
    } finally {
      vCode.destroy()
    }

    // Spaced, multi-line, disallowed schemes, and www./xmpp: (which CM's built-in
    // pasteURLAsLink would have wrongly converted) all paste as plain text.
    const plainCases = [
      'https://a.com https://b.com',
      'https://a.com\nhttps://b.com',
      'javascript:alert(1)',
      'www.example.com',
      'xmpp:user@example.com',
    ]
    for (const payload of plainCases) {
      const v = mount('Hello world')
      try {
        v.dispatch({ selection: EditorSelection.range(6, 11) })
        dispatchPaste(v.contentDOM, payload)
        expect(v.state.doc.toString(), payload).toBe(`Hello ${payload}`)
      } finally {
        v.destroy()
      }
    }
  })

  it('does not intercept paste while IME composing or from nested contenteditable widgets', () => {
    const view = mount('Hello world')
    try {
      view.dispatch({ selection: EditorSelection.range(6, 11) })

      // Simulate active IME composition: pasteUrlExtension must not wrap selection.
      Object.defineProperty(view, 'composing', { value: true, configurable: true })
      dispatchPaste(view.contentDOM, 'https://example.com')
      expect(view.state.doc.toString()).not.toContain('[world](https://example.com)')
      Object.defineProperty(view, 'composing', { value: false, configurable: true })
    } finally {
      view.destroy()
    }

    const view2 = mount('Hello world')
    try {
      view2.dispatch({ selection: EditorSelection.range(6, 11) })
      // Simulate paste originating inside an embedded contenteditable (e.g. table cell,
      // which calls preventDefault() without stopPropagation()).
      const cell = document.createElement('div')
      cell.setAttribute('contenteditable', 'true')
      cell.addEventListener('paste', (e) => e.preventDefault())
      view2.contentDOM.append(cell)
      const cellEv = dispatchPaste(cell, 'https://example.com')
      expect(cellEv.defaultPrevented).toBe(true)
      expect(view2.state.doc.toString()).toBe('Hello world')
      cell.remove()
    } finally {
      view2.destroy()
    }

    const view3 = mount('Hello world')
    try {
      view3.dispatch({ selection: EditorSelection.range(6, 11) })
      // Even without preventDefault(), paste from a nested contenteditable must not auto-link.
      const nested = document.createElement('div')
      nested.setAttribute('contenteditable', 'true')
      view3.contentDOM.append(nested)
      dispatchPaste(nested, 'https://example.com')
      expect(view3.state.doc.toString()).not.toContain('[world](https://example.com)')
      nested.remove()
    } finally {
      view3.destroy()
    }
  })
})
