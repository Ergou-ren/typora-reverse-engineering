// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { EditorState, EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import { sharedMarkdownExtensions } from './parserConfig'
import { classifyInlineHtmlTag, findInlineHtmlSpans } from './inlineHtml'
import { clearInlineHtmlCache, renderInlineHtml } from './inlineHtmlRender'
import * as renderHtmlMod from '../export/renderHtml'
import { computeHybridDecorations } from './hybrid'
import { hybridModeView } from './hybridView'
import { docPathField, setDocPath } from './docState'
import { createMarkdownEditor } from './editor'
import type { LinkHit } from './links'
import { fullyParsed } from './testSupport'

function stateFor(doc: string, caret = 0): EditorState {
  const s = EditorState.create({
    doc,
    selection: EditorSelection.cursor(caret),
    extensions: [markdown({ extensions: sharedMarkdownExtensions })],
  })
  return fullyParsed(s)
}

function collectAllSpans(doc: string) {
  const state = stateFor(doc)
  const out: ReturnType<typeof findInlineHtmlSpans> = []
  syntaxTree(state).iterate({
    enter(node) {
      const spans = findInlineHtmlSpans(node.node, state.doc)
      out.push(...spans)
    },
  })
  return out
}

const testRenderer = (raw: string, voidTag: boolean) =>
  renderInlineHtml(
    raw,
    voidTag,
    '/docs/note.md',
    (p) => `wbimg://localhost/${encodeURIComponent(p)}`,
    null,
  )

describe('classifyInlineHtmlTag', () => {
  it('classifies void, open, and close inline allowlist tags', () => {
    expect(classifyInlineHtmlTag('<br>')).toEqual({ kind: 'void', tag: 'br' })
    expect(classifyInlineHtmlTag('<BR/>')).toEqual({ kind: 'void', tag: 'br' })
    expect(classifyInlineHtmlTag('<wbr />')).toEqual({ kind: 'void', tag: 'wbr' })
    expect(classifyInlineHtmlTag('<img src="a.png" width="40">')).toEqual({
      kind: 'void',
      tag: 'img',
    })
    expect(classifyInlineHtmlTag('<kbd>')).toEqual({ kind: 'open', tag: 'kbd' })
    expect(classifyInlineHtmlTag('<SPAN style="color:red">')).toEqual({
      kind: 'open',
      tag: 'span',
    })
    expect(classifyInlineHtmlTag('</kbd>')).toEqual({ kind: 'close', tag: 'kbd' })
  })

  it('rejects disallowed tags, self-closing non-void tags, and void closing tags', () => {
    expect(classifyInlineHtmlTag('<script>')).toBeNull()
    expect(classifyInlineHtmlTag('</script>')).toBeNull()
    expect(classifyInlineHtmlTag('<video src="a.mp4">')).toBeNull()
    expect(classifyInlineHtmlTag('<div>')).toBeNull()
    expect(classifyInlineHtmlTag('<svg>')).toBeNull()
    expect(classifyInlineHtmlTag('<style>')).toBeNull()
    expect(classifyInlineHtmlTag('<span/>')).toBeNull()
    expect(classifyInlineHtmlTag('</br>')).toBeNull()
    expect(classifyInlineHtmlTag('<!-- comment -->')).toBeNull()
  })
})

describe('findInlineHtmlSpans', () => {
  it('matches paired tags, void tags, and outermost nested tags on a single line', () => {
    const d1 = 'press <kbd>Ctrl</kbd>+<kbd>C</kbd>'
    expect(collectAllSpans(d1).map((s) => d1.slice(s.from, s.to))).toEqual([
      '<kbd>Ctrl</kbd>',
      '<kbd>C</kbd>',
    ])

    const d2 = 'a <span style="color:red">hi <b>there</b></span> <mark>after</mark> end'
    expect(collectAllSpans(d2).map((s) => d2.slice(s.from, s.to))).toEqual([
      '<span style="color:red">hi <b>there</b></span>',
      '<mark>after</mark>',
    ])

    const d3 = 'a <br> b <wbr> c <img src="x.png" width="20"> d'
    expect(collectAllSpans(d3).map((s) => d3.slice(s.from, s.to))).toEqual([
      '<br>',
      '<wbr>',
      '<img src="x.png" width="20">',
    ])
  })

  it('keeps unclosed, stray, cross-line, cross-paragraph, and disallowed tags raw without breaking later spans', () => {
    // Unclosed <kbd> does not prevent <mark>ok</mark> from matching.
    const unclosed = 'a <kbd>oops **bold** <mark>ok</mark>'
    expect(collectAllSpans(unclosed).map((s) => unclosed.slice(s.from, s.to))).toEqual([
      '<mark>ok</mark>',
    ])

    // Stray closing tag is ignored; following span still matches.
    const stray = 'a </kbd> <mark>ok</mark>'
    expect(collectAllSpans(stray).map((s) => stray.slice(s.from, s.to))).toEqual([
      '<mark>ok</mark>',
    ])

    // Cross-line paired tag does not match (avoids CM6 multi-line ViewPlugin replace),
    // and does not break valid spans on the second line.
    const crossLine = 'a <kbd>line1\nline2</kbd> <mark>ok</mark>'
    expect(collectAllSpans(crossLine).map((s) => crossLine.slice(s.from, s.to))).toEqual([
      '<mark>ok</mark>',
    ])

    // Cross-paragraph unclosed tags leave both raw.
    const crossPara = 'a <kbd>p1\n\np2</kbd> <mark>ok</mark>'
    expect(collectAllSpans(crossPara).map((s) => crossPara.slice(s.from, s.to))).toEqual([
      '<mark>ok</mark>',
    ])

    // Multi-line single tag stays raw.
    const multilineTag = 'a <a\nhref="https://x.y">hi</a> b'
    expect(collectAllSpans(multilineTag)).toEqual([])

    // Overlapping Markdown emphasis and HTML tag live in different AST parents -> no match.
    const overlap = '**a <kbd>b** c</kbd>'
    expect(collectAllSpans(overlap)).toEqual([])

    // Crossed/misnested tags stay raw (no broken boundary / dangling closer),
    // and earlier/later valid spans of the same tag name remain intact.
    const crossed = 'a <kbd>text<strong>more</kbd></strong> <mark>ok</mark>'
    expect(collectAllSpans(crossed).map((s) => crossed.slice(s.from, s.to))).toEqual([
      '<mark>ok</mark>',
    ])
    const repeated = '<kbd>a</kbd> <kbd>b</kbd> <kbd>c</kbd>'
    expect(collectAllSpans(repeated).map((s) => repeated.slice(s.from, s.to))).toEqual([
      '<kbd>a</kbd>',
      '<kbd>b</kbd>',
      '<kbd>c</kbd>',
    ])
    const mixedCrossed = '<kbd>a</kbd> <kbd><b>x</kbd> <kbd>c</kbd>'
    expect(collectAllSpans(mixedCrossed).map((s) => mixedCrossed.slice(s.from, s.to))).toEqual([
      '<kbd>a</kbd>',
      '<kbd>c</kbd>',
    ])

    // Disallowed tags stay raw text; enclosing tags containing disallowed tags
    // or comments are tainted and stay raw so content is never swallowed.
    const disallowed = 'a <script>alert(1)</script> <video>v</video> <kbd>ok</kbd>'
    expect(collectAllSpans(disallowed).map((s) => disallowed.slice(s.from, s.to))).toEqual([
      '<kbd>ok</kbd>',
    ])

    const kbdEnter = '<kbd>Ctrl</kbd>+<kbd><Enter></kbd>'
    expect(collectAllSpans(kbdEnter).map((s) => kbdEnter.slice(s.from, s.to))).toEqual([
      '<kbd>Ctrl</kbd>',
    ])

    for (const raw of [
      '<span>a <script>alert(1)</script> b</span>',
      '<span>see <video src="x.mp4"></video> here</span>',
      '<span>x <foo>bar</foo> y</span>',
      '<span>a <!-- c --> b</span>',
      '<span>**a <foo> b**</span>',
      '<span>**a <!-- c --> b**</span>',
    ]) {
      expect(collectAllSpans(raw)).toEqual([])
    }

    // Clean inner paired tags inside a tainted outer tag may still render
    // individually while the outer tag stays raw.
    const cleanInner = '<span><b>x</b> <foo>bar</foo></span>'
    expect(collectAllSpans(cleanInner).map((s) => cleanInner.slice(s.from, s.to))).toEqual([
      '<b>x</b>',
    ])
  })
})

describe('renderInlineHtml', () => {
  it('renders inner Markdown and sanitizes output per ADR 0013', () => {
    clearInlineHtmlCache()
    expect(testRenderer('<sup>**粗**</sup>', false)).toBe('<sup><strong>粗</strong></sup>')
    expect(testRenderer('<kbd>Ctrl</kbd>', false)).toBe('<kbd>Ctrl</kbd>')
    expect(testRenderer('<br>', true)).toBe('<br>')
    expect(testRenderer('<img src="assets/red.png" width="48" onerror="alert(1)">', true)).toBe(
      '<img src="wbimg://localhost/%2Fdocs%2Fassets%2Fred.png" width="48">',
    )
    // Owner decision (ADR 0013 §2.1): `<img src="file://...">` resolves to wbimg://.
    expect(testRenderer('<img src="file:///Users/me/a.png" width="40">', true)).toBe(
      '<img src="wbimg://localhost/%2FUsers%2Fme%2Fa.png" width="40">',
    )
    // Images whose `src` was stripped (http:, disallowed scheme, untitled relative)
    // return '' so the editor keeps raw source visible instead of an empty <img>.
    expect(testRenderer('<img src="http://evil.example/a.png">', true)).toBe('')
    expect(testRenderer('<img src="javascript:alert(1)">', true)).toBe('')
    expect(
      renderInlineHtml(
        '<img src="assets/red.png">',
        true,
        null,
        (p) => `wbimg://localhost/${encodeURIComponent(p)}`,
        null,
      ),
    ).toBe('')
    expect(testRenderer('<a href="javascript:alert(1)" onclick="alert(2)">bad</a>', false)).toBe(
      '<a>bad</a>',
    )
    expect(testRenderer('<a href="file:///etc/passwd">secret</a>', false)).toBe('<a>secret</a>')
    expect(testRenderer('<span style="position:fixed;color:red">hi</span>', false)).toBe(
      '<span style="color: red">hi</span>',
    )
    expect(testRenderer('<span><script>alert(1)</script>ok</span>', false)).toBe('<span>ok</span>')
  })

  it('memoizes repeated renders in the LRU cache without re-running renderHtml', () => {
    clearInlineHtmlCache()
    const spy = vi.spyOn(renderHtmlMod, 'renderHtml')
    try {
      const first = testRenderer('<sup>**cached**</sup>', false)
      const second = testRenderer('<sup>**cached**</sup>', false)
      expect(first).toBe('<sup><strong>cached</strong></sup>')
      expect(second).toBe(first)
      expect(spy).toHaveBeenCalledTimes(1)

      // Different raw input misses the cache.
      testRenderer('<sup>**other**</sup>', false)
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('computeHybridDecorations inline HTML', () => {
  it('triggers lazy-load when renderer is null and renders widgets when provided', () => {
    const doc = 'x <sup>**粗**</sup> and <br> y'
    const unloaded = computeHybridDecorations(stateFor(doc, 0), [{ from: 0, to: doc.length }], {
      docPath: '/docs/note.md',
      renderInlineHtml: null,
    })
    expect(unloaded.inlineHtmlRendererNotLoaded).toBe(true)
    expect(unloaded.widgets.filter((w) => w.kind === 'inlineHtml')).toHaveLength(0)

    const plain = computeHybridDecorations(stateFor('plain text', 0), [{ from: 0, to: 10 }], {
      docPath: '/docs/note.md',
      renderInlineHtml: null,
    })
    expect(plain.inlineHtmlRendererNotLoaded).toBe(false)

    const rendered = computeHybridDecorations(stateFor(doc, 0), [{ from: 0, to: doc.length }], {
      docPath: '/docs/note.md',
      renderInlineHtml: testRenderer,
    })
    const htmlWidgets = rendered.widgets.filter((w) => w.kind === 'inlineHtml')
    expect(htmlWidgets).toHaveLength(2)
    if (htmlWidgets[0].kind === 'inlineHtml') {
      expect(htmlWidgets[0].data.html).toBe('<sup><strong>粗</strong></sup>')
    }
    if (htmlWidgets[1].kind === 'inlineHtml') {
      expect(htmlWidgets[1].data.html).toBe('<br>')
    }
    // Inner `**粗**` inside the replaced `<sup>` span must NOT emit overlapping marks/hidden ranges.
    expect(rendered.marks.filter((m) => m.class === 'wb-strong')).toHaveLength(0)
    expect(rendered.hidden).toHaveLength(0)

    // Caret inside `<sup>**粗**</sup>` reveals raw source (no widget for `<sup>`).
    const supPos = doc.indexOf('<sup>')
    const revealed = computeHybridDecorations(
      stateFor(doc, supPos + 3),
      [{ from: 0, to: doc.length }],
      { docPath: '/docs/note.md', renderInlineHtml: testRenderer },
    )
    expect(revealed.widgets.some((w) => w.kind === 'inlineHtml' && w.from === supPos)).toBe(false)
  })

  it('dims HTML comments without hiding them and ignores HTML inside code', () => {
    const doc = 'a <!-- note --> b\n\n<!-- block -->\n\n`<kbd>code</kbd>`'
    const res = computeHybridDecorations(stateFor(doc, 0), [{ from: 0, to: doc.length }], {
      docPath: '/docs/note.md',
      renderInlineHtml: testRenderer,
    })
    expect(res.marks.some((m) => m.class === 'wb-html-comment')).toBe(true)
    expect(res.lines.some((l) => l.class === 'wb-html-comment')).toBe(true)
    expect(res.widgets.filter((w) => w.kind === 'inlineHtml')).toHaveLength(0)
  })

  it('keeps disallowed inner tags, inline comments inside spans, and stripped images as raw text', () => {
    const doc = [
      '<kbd>Ctrl</kbd>+<kbd><Enter></kbd>',
      '<span>a <script>alert(1)</script> b</span>',
      '<span>see <video src="x.mp4"></video> here</span>',
      '<span>x <foo>bar</foo> y</span>',
      '<span>a <!-- c --> b</span>',
      '<img src="http://example.com/a.png">',
    ].join('\n\n')
    const res = computeHybridDecorations(stateFor(doc, doc.length), [{ from: 0, to: doc.length }], {
      docPath: '/docs/note.md',
      renderInlineHtml: testRenderer,
    })
    // Only `<kbd>Ctrl</kbd>` renders; every tainted construct and stripped `<img>` stays raw.
    const htmlWidgets = res.widgets.filter((w) => w.kind === 'inlineHtml')
    expect(htmlWidgets).toHaveLength(1)
    if (htmlWidgets[0].kind === 'inlineHtml') {
      expect(htmlWidgets[0].data.html).toBe('<kbd>Ctrl</kbd>')
    }
    // Comment inside `<span>a <!-- c --> b</span>` stays visible and dimmed.
    const commentPos = doc.indexOf('<!-- c -->')
    expect(
      res.marks.some(
        (m) =>
          m.class === 'wb-html-comment' &&
          m.from === commentPos &&
          m.to === commentPos + '<!-- c -->'.length,
      ),
    ).toBe(true)
  })

  it('handles unclosed and cross-line HTML without breaking following Markdown', () => {
    const doc = 'a <kbd>unclosed\nline2</kbd> **bold** <mark>ok</mark>'
    const res = computeHybridDecorations(stateFor(doc, 0), [{ from: 0, to: doc.length }], {
      docPath: '/docs/note.md',
      renderInlineHtml: testRenderer,
    })
    expect(res.marks.some((m) => m.class === 'wb-strong')).toBe(true)
    const htmlWidgets = res.widgets.filter((w) => w.kind === 'inlineHtml')
    expect(htmlWidgets).toHaveLength(1)
    if (htmlWidgets[0].kind === 'inlineHtml') {
      expect(htmlWidgets[0].data.html).toBe('<mark>ok</mark>')
    }
  })
})

describe('hybridModeView + markdownLinkExtension inline HTML integration', () => {
  it('lazy-loads renderer, renders safe inline HTML, blocks XSS, and routes <a href> via links.ts', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const opened: LinkHit[] = []
    const doc = [
      'intro',
      '',
      'Press <kbd>Ctrl</kbd>+<br><a href="https://example.com/guide">Guide</a>',
      'Bad <script>window.__xss=1</script> <img src="x" onerror="window.__xss=2"> <a href="javascript:alert(1)">evil</a>',
      'Broken <kbd>unclosed\nstill</kbd> **bold** <mark>ok</mark>',
    ].join('\n')

    const view = createMarkdownEditor({
      parent: host,
      doc,
      initialMode: 'hybrid',
      initialTable: [],
      onDocChanged: () => {},
      onOpenLink: (hit) => opened.push(hit),
      os: 'mac',
    })
    view.dispatch({ effects: setDocPath.of('/docs/note.md') })

    try {
      await vi.waitFor(() => {
        expect(view.contentDOM.querySelector('.wb-inline-html kbd')?.textContent).toBe('Ctrl')
      })

      // No script tag injected, no onerror executed, javascript: href stripped.
      expect(view.contentDOM.querySelector('script')).toBeNull()
      expect((window as unknown as { __xss?: number }).__xss).toBeUndefined()
      const imgs = Array.from(view.contentDOM.querySelectorAll('.wb-inline-html img'))
      for (const img of imgs) expect(img.getAttribute('onerror')).toBeNull()

      const anchors = Array.from(view.contentDOM.querySelectorAll('.wb-inline-html a'))
      const evilAnchor = anchors.find((a) => a.textContent === 'evil')
      expect(evilAnchor).toBeDefined()
      expect(evilAnchor?.getAttribute('href')).toBeNull()

      // Safe <a href> plain click prevents default navigation and does NOT call onOpenLink.
      const guideAnchor = anchors.find((a) => a.textContent === 'Guide')!
      expect(guideAnchor.getAttribute('href')).toBe('https://example.com/guide')
      const plainClick = new MouseEvent('click', { bubbles: true, cancelable: true })
      guideAnchor.dispatchEvent(plainClick)
      expect(plainClick.defaultPrevented).toBe(true)
      expect(opened).toEqual([])

      // Mod+hover toggles pointer class; Mod+mousedown calls onOpenLink and prevents default.
      guideAnchor.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 10, clientY: 10, metaKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(true)

      const cmdDown = new MouseEvent('mousedown', {
        button: 0,
        metaKey: true,
        clientX: 10,
        clientY: 10,
        bubbles: true,
        cancelable: true,
      })
      guideAnchor.dispatchEvent(cmdDown)
      expect(cmdDown.defaultPrevented).toBe(true)
      expect(opened).toEqual([{ rawDest: 'https://example.com/guide', source: 'autolink' }])

      // Subsequent browser `click` event for the same Mod+click must still
      // prevent default so WebKit does not also navigate the webview natively.
      const cmdClick = new MouseEvent('click', {
        metaKey: true,
        bubbles: true,
        cancelable: true,
      })
      guideAnchor.dispatchEvent(cmdClick)
      expect(cmdClick.defaultPrevented).toBe(true)
      expect(opened).toEqual([{ rawDest: 'https://example.com/guide', source: 'autolink' }])

      // Unclosed/cross-line HTML did not break subsequent bold or <mark>.
      expect(view.contentDOM.querySelector('.wb-strong')?.textContent).toBe('bold')
      expect(view.contentDOM.querySelector('.wb-inline-html mark')?.textContent).toBe('ok')
    } finally {
      view.destroy()
      host.remove()
    }
  })

  it('destroying a view while inline HTML renderer is loading does not throw', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView({
      state: EditorState.create({
        doc: 'x <kbd>K</kbd>',
        extensions: [
          docPathField,
          markdown({ extensions: sharedMarkdownExtensions }),
          hybridModeView(),
        ],
      }),
      parent: host,
    })
    expect(() => view.destroy()).not.toThrow()
    host.remove()
  })
})
