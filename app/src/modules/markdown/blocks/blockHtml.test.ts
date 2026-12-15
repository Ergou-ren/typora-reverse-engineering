// @vitest-environment jsdom
// Unit + DOM integration tests for block HTML rendering (ADR 0013 §2.1–§2.2,
// ADR 0008, Issue #57): tag analysis, single & multi-block discovery,
// incremental scan-span contract, XSS sanitization, empty-after-sanitization
// fallback, <details> interactive toggle, <img width> local/remote resolution,
// <a href> Mod+click vs plain-click, reveal & arrow-key entry, and export parity.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { platform } from '../../../platform'
import { sharedMarkdownExtensions } from '../parserConfig'
import { fullyParsed } from '../testSupport'
import { docPathField, setDocPath } from '../docState'
import { markdownLinkExtension, type LinkHit } from '../links'
import { blockArrowKeys } from './arrowKeys'
import { blockField, blockHtmlReadyEffect, blockReplacedRanges, setScanRecorder } from './field'
import type { ScanSpan } from './scan'
import { analyzeHtmlBlockTags, loadBlockHtmlRenderer } from './blockHtmlMatch'
import { clearBlockHtmlCache, isVisiblyEmptyBlockHtml, renderBlockHtml } from './blockHtmlRender'
import './blockHtml'
import './blockMath'
import './table'

function mkState(doc: string, docPath: string | null = '/docs/note.md'): EditorState {
  let state = EditorState.create({
    doc,
    extensions: [docPathField, markdown({ extensions: sharedMarkdownExtensions }), blockField],
  })
  if (docPath !== null) {
    state = state.update({ effects: setDocPath.of(docPath) }).state
  }
  return fullyParsed(state)
}

function blocksOf(state: EditorState) {
  return state.field(blockField).blocks.map((b) => ({
    kind: b.kind,
    from: b.from,
    to: b.to,
    multiBlock: Boolean(b.data.multiBlock),
  }))
}

const scannedSpans: ScanSpan[] = []

beforeEach(async () => {
  scannedSpans.length = 0
  setScanRecorder((spans) => scannedSpans.push(...spans))
  clearBlockHtmlCache()
  await loadBlockHtmlRenderer()
})

describe('analyzeHtmlBlockTags', () => {
  it('identifies complete single-block HTML and void tags', () => {
    const details = analyzeHtmlBlockTags(
      '<details>\n<summary>Title</summary>\n<p>Body</p>\n</details>',
    )
    expect(details.leadingTag).toEqual({ name: 'details', isClose: false })
    expect(details.unclosed).toEqual([])
    expect(details.unmatchedCloses).toEqual([])

    const img = analyzeHtmlBlockTags('<img src="assets/red.png" width="200" alt="a>b">')
    expect(img.leadingTag).toEqual({ name: 'img', isClose: false })
    expect(img.unclosed).toEqual([])
    expect(img.unmatchedCloses).toEqual([])

    const hr = analyzeHtmlBlockTags('<hr>')
    expect(hr.leadingTag).toEqual({ name: 'hr', isClose: false })
    expect(hr.unclosed).toEqual([])
  })

  it('tracks unclosed openers and standalone closers across blank-line splits', () => {
    const opener = analyzeHtmlBlockTags('<details open>\n<summary>Click</summary>')
    expect(opener.leadingTag).toEqual({ name: 'details', isClose: false })
    expect(opener.unclosed).toEqual(['details'])

    const closer = analyzeHtmlBlockTags('</details>')
    expect(closer.leadingTag).toEqual({ name: 'details', isClose: true })
    expect(closer.unmatchedCloses).toEqual(['details'])
  })

  it('ignores comments, declarations, and closing tags inside <script> strings', () => {
    expect(analyzeHtmlBlockTags('<!-- comment -->').leadingTag).toBeNull()
    expect(analyzeHtmlBlockTags('<!DOCTYPE html>').leadingTag).toBeNull()
    expect(analyzeHtmlBlockTags('<?xml version="1.0"?>').leadingTag).toBeNull()

    const withScript = analyzeHtmlBlockTags('<div>\n<script>const s = "</div>"</script>\n</div>')
    expect(withScript.leadingTag).toEqual({ name: 'div', isClose: false })
    expect(withScript.unclosed).toEqual([])
    expect(withScript.unmatchedCloses).toEqual([])
  })

  it('handles HTML5 optional cell closes inside tables', () => {
    const tbl = analyzeHtmlBlockTags('<table>\n<tr><td>A<td>B\n</table>')
    expect(tbl.leadingTag).toEqual({ name: 'table', isClose: false })
    expect(tbl.unclosed).toEqual([])
  })
})

describe('block HTML discovery & multi-block container pairing', () => {
  it('discovers allowed ADR 0013 block HTML constructs', () => {
    const doc = [
      'intro',
      '',
      '<details>',
      '<summary>More</summary>',
      '<p>Body</p>',
      '</details>',
      '',
      '<img src="assets/red.png" width="200" alt="red">',
      '',
      '<div align="center">',
      '<p>Centered</p>',
      '</div>',
      '',
      '<table>',
      '<tr><th colspan="2">H</th></tr>',
      '<tr><td>1</td><td>2</td></tr>',
      '</table>',
      '',
      '<figure>',
      '<img src="assets/red.png" width="120">',
      '<figcaption>Cap</figcaption>',
      '</figure>',
      '',
      '<hr>',
      '',
      'tail',
      '',
    ].join('\n')
    const blocks = blocksOf(mkState(doc))
    expect(blocks).toHaveLength(6)
    expect(blocks.every((b) => b.kind === 'blockHtml' && !b.multiBlock)).toBe(true)
  })

  it('pairs split multi-block <details> and <div align> containers containing Markdown', () => {
    const doc = [
      'before',
      '',
      '<details>',
      '<summary>Click me</summary>',
      '',
      'Hello **Markdown** and `<code>`.',
      '',
      '- item 1',
      '- item 2',
      '',
      '</details>',
      '',
      '<div align="center">',
      '',
      '![img](assets/red.png)',
      '',
      '</div>',
      '',
      'after',
      '',
    ].join('\n')
    const state = mkState(doc)
    const blocks = blocksOf(state)
    expect(blocks).toHaveLength(2)
    expect(blocks[0].kind).toBe('blockHtml')
    expect(blocks[0].multiBlock).toBe(true)
    expect(state.doc.sliceString(blocks[0].from, blocks[0].to)).toMatch(
      /^<details>[\s\S]*<\/details>$/,
    )
    expect(blocks[1].kind).toBe('blockHtml')
    expect(blocks[1].multiBlock).toBe(true)
    expect(state.doc.sliceString(blocks[1].from, blocks[1].to)).toMatch(/^<div[\s\S]*<\/div>$/)
  })

  it('pairs nested multi-block <details> cleanly as one outermost block', () => {
    const doc = [
      '<details>',
      '<summary>Outer</summary>',
      '',
      '<details>',
      '<summary>Inner</summary>',
      '',
      'Nested body',
      '',
      '</details>',
      '',
      '</details>',
      '',
    ].join('\n')
    const state = mkState(doc)
    const blocks = blocksOf(state)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].multiBlock).toBe(true)
    expect(state.doc.sliceString(blocks[0].from, blocks[0].to)).toBe(doc.trimEnd())
  })

  it('does not confuse HTML tags inside fenced code blocks within multi-block <details>', () => {
    const doc = [
      '<details>',
      '<summary>Snippet</summary>',
      '',
      '```html',
      '</details>',
      '```',
      '',
      'Still inside details.',
      '',
      '</details>',
      '',
    ].join('\n')
    const state = mkState(doc)
    const blocks = blocksOf(state)
    expect(blocks).toHaveLength(1)
    expect(state.doc.sliceString(blocks[0].from, blocks[0].to)).toBe(doc.trimEnd())
  })

  it('ignores disallowed tags, comments, declarations, unclosed tags, and stray closers', () => {
    const doc = [
      '<script>alert(1)</script>',
      '',
      '<style>body{display:none}</style>',
      '',
      '<iframe src="https://evil.example"></iframe>',
      '',
      '<video src="a.mp4">',
      'fallback',
      '</video>',
      '',
      '<audio src="a.mp3">',
      '</audio>',
      '',
      '<svg onload="alert(1)">',
      '<rect/>',
      '</svg>',
      '',
      '<!-- HTML comment block -->',
      '',
      '<!DOCTYPE html>',
      '',
      '</div>',
      '',
      '<details>',
      '<summary>Unclosed</summary>',
      '',
      'Following paragraph stays intact.',
      '',
    ].join('\n')
    expect(blocksOf(mkState(doc))).toHaveLength(0)
  })

  it('caps sibling lookahead on unclosed openers so huge documents are never fully scanned', () => {
    const paras = Array.from({ length: 260 }, (_, i) => `para ${i}`).join('\n\n')
    const doc = `<details>\n<summary>Too far</summary>\n\n${paras}\n\n</details>\n`
    expect(blocksOf(mkState(doc))).toHaveLength(0)
  })
})

describe('incremental updates & scan-span contract (ADR 0008 §2.2)', () => {
  const MULTI_DOC = [
    'para before',
    '',
    '<details>',
    '<summary>Title</summary>',
    '',
    'middle body',
    '',
    '</details>',
    '',
    'para after',
    '',
  ].join('\n')

  it('editing inside a multi-block <details> body rescans only that container', () => {
    let state = mkState(MULTI_DOC)
    expect(blocksOf(state)).toHaveLength(1)
    scannedSpans.length = 0

    const bodyPos = state.doc.toString().indexOf('middle body') + 6
    state = fullyParsed(state.update({ changes: { from: bodyPos, insert: ' edited' } }).state)

    expect(scannedSpans.length).toBeGreaterThan(0)
    for (const s of scannedSpans) {
      expect(s.from).toBeGreaterThanOrEqual(MULTI_DOC.indexOf('<details>'))
      expect(s.to).toBeLessThan(state.doc.toString().indexOf('para after'))
    }
    const blocks = blocksOf(state)
    expect(blocks).toHaveLength(1)
    expect(state.doc.sliceString(blocks[0].from, blocks[0].to)).toContain('middle edited body')
  })

  it('editing an unrelated paragraph after the block does not rescan the HTML block', () => {
    let state = mkState(MULTI_DOC)
    const blockEnd = state.field(blockField).blocks[0].to
    scannedSpans.length = 0

    state = fullyParsed(state.update({ changes: { from: state.doc.length, insert: 'more' } }).state)
    for (const s of scannedSpans) {
      expect(s.from).toBeGreaterThan(blockEnd)
    }
    expect(blocksOf(state)).toHaveLength(1)
  })

  it('typing </details> pairs backward with an earlier unclosed <details> and deleting it unpairs', () => {
    const unclosed = 'intro\n\n<details>\n<summary>T</summary>\n\nbody\n\n'
    let state = mkState(unclosed)
    expect(blocksOf(state)).toHaveLength(0)

    state = fullyParsed(
      state.update({ changes: { from: state.doc.length, insert: '</details>\n' } }).state,
    )
    const paired = blocksOf(state)
    expect(paired).toHaveLength(1)
    expect(paired[0].multiBlock).toBe(true)

    const closeIdx = state.doc.toString().indexOf('</details>')
    state = fullyParsed(
      state.update({ changes: { from: closeIdx, to: closeIdx + '</details>'.length } }).state,
    )
    expect(blocksOf(state)).toHaveLength(0)
  })

  it('enclosing a BlockMath inside a newly closed <details> drops the inner block without overlap', () => {
    const unclosed = '<details>\n<summary>Math</summary>\n\n$$\nx^2\n$$\n\n'
    let state = mkState(unclosed)
    expect(blocksOf(state).map((b) => b.kind)).toEqual(['blockMath'])

    state = fullyParsed(
      state.update({ changes: { from: state.doc.length, insert: '</details>\n' } }).state,
    )
    expect(blocksOf(state).map((b) => b.kind)).toEqual(['blockHtml'])
  })
})

describe('renderBlockHtml sanitization & XSS defense (ADR 0013 §2.1–§2.2)', () => {
  const localImg = (p: string) => `wbimg://localhost/${encodeURIComponent(p)}`

  it('renders allowed block HTML, inner Markdown, and local/remote <img width>', () => {
    const multi = renderBlockHtml(
      '<details open>\n<summary>Info</summary>\n\nHello **world**!\n\n</details>',
      true,
      '/docs/note.md',
      localImg,
      null,
    )
    expect(multi).toContain('<details open="">')
    expect(multi).toContain('<summary>Info</summary>')
    expect(multi).toContain('<strong>world</strong>')

    const img = renderBlockHtml(
      '<img src="assets/my image.png" width="240" alt="pic">',
      false,
      '/docs/note.md',
      localImg,
      null,
    )
    expect(img).toContain('src="wbimg://localhost/%2Fdocs%2Fassets%2Fmy%20image.png"')
    expect(img).toContain('width="240"')
    expect(img).toContain('alt="pic"')

    const remote = renderBlockHtml(
      '<img src="https://example.com/a.png" width="50%">',
      false,
      null,
      localImg,
      null,
    )
    expect(remote).toContain('src="https://example.com/a.png"')
    expect(remote).toContain('width="50%"')
  })

  it('neutralizes XSS payloads, event handlers, dangerous styles, and disallowed attributes', () => {
    const attacks = [
      '<div><script>alert(1)</script><p>safe</p></div>',
      '<div><img src="https://example.com/a.png" onerror="alert(1)" onload="alert(2)"></div>',
      '<div><a href="javascript:alert(1)">js1</a></div>',
      '<div><a href="  JaVa\t\nScRiPt:alert(1)">js2</a></div>',
      '<div><a href="java&#x73;cript:alert(1)">js3</a></div>',
      '<div><a href="java\u007fscript:alert(1)">js4</a></div>',
      '<div><a href="file:///etc/passwd">file</a></div>',
      '<div id="x" class="wb-topbar" data-x="1" onclick="alert(1)" style="color: #a65a2e; position: fixed; z-index: 9999; po\\73 ition: fixed; background-color: url(https://evil/x.png)">text</div>',
      '<div><svg onload="alert(1)"><rect/></svg><style>body{display:none}</style><p>keep</p></div>',
    ]
    for (const input of attacks) {
      const out = renderBlockHtml(input, false, '/docs/note.md', localImg, null)
      expect(out).not.toMatch(/<script|<svg|<style/i)
      expect(out).not.toMatch(/\bon[a-z]+\s*=/i)
      expect(out).not.toMatch(/javascript:|file:/i)
      expect(out).not.toMatch(/position\s*:|z-index|url\s*\(/i)
      expect(out).not.toMatch(/\b(?:id|class|data-x)\s*=/i)
    }
  })

  it('returns empty string when filtered output is visibly empty or image src is stripped', () => {
    expect(isVisiblyEmptyBlockHtml('')).toBe(true)
    expect(isVisiblyEmptyBlockHtml('<div>\n  \n</div>')).toBe(true)
    expect(isVisiblyEmptyBlockHtml('<img width="200">')).toBe(true)
    expect(isVisiblyEmptyBlockHtml('<hr>')).toBe(false)
    expect(isVisiblyEmptyBlockHtml('<img src="https://example.com/a.png" width="200">')).toBe(false)

    // Script-only div sanitizes to empty div -> returns '' so editor keeps raw source.
    expect(
      renderBlockHtml(
        '<div><script>alert(1)</script></div>',
        false,
        '/docs/note.md',
        localImg,
        null,
      ),
    ).toBe('')
    // Plain http: and smuggled wbimg: images strip src -> visibly empty -> returns ''.
    expect(
      renderBlockHtml(
        '<img src="http://evil.example/a.png" width="200">',
        false,
        '/docs/note.md',
        localImg,
        null,
      ),
    ).toBe('')
    expect(
      renderBlockHtml(
        '<img src="wbimg://localhost/%2Fetc%2Fpasswd" width="200">',
        false,
        '/docs/note.md',
        localImg,
        null,
      ),
    ).toBe('')
    // Relative image in untitled doc cannot resolve -> returns ''.
    expect(
      renderBlockHtml('<img src="assets/red.png" width="200">', false, null, localImg, null),
    ).toBe('')

    // Regression: attribute values containing `>` or `src=` must not fool
    // emptiness detection when `src` or `<script>` is stripped.
    expect(
      renderBlockHtml(
        '<img src="http://blocked.example/a.png" alt="copy src=foo" width="200">',
        false,
        '/docs/note.md',
        localImg,
        null,
      ),
    ).toBe('')
    expect(
      renderBlockHtml(
        '<div title="a>b"><script>alert(1)</script></div>',
        false,
        '/docs/note.md',
        localImg,
        null,
      ),
    ).toBe('')
    expect(
      renderBlockHtml(
        '<img src="http://blocked.example/a.png" alt="a>b">',
        false,
        '/docs/note.md',
        localImg,
        null,
      ),
    ).toBe('')
    // Valid <img> whose alt contains `>` must still render (not treated as empty).
    const validGtImg = renderBlockHtml(
      '<img alt="a>b" src="https://example.com/a.png">',
      false,
      '/docs/note.md',
      localImg,
      null,
    )
    expect(validGtImg).toContain('src="https://example.com/a.png"')
  })
})

describe('DOM interaction: <details> toggle, reveal, links, empty fallback, and arrow keys', () => {
  function mountView(
    doc: string,
    docPath: string | null = '/docs/note.md',
    onOpenLink?: (h: LinkHit) => void,
  ) {
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    const state = EditorState.create({
      doc,
      extensions: [
        docPathField,
        markdown({ extensions: sharedMarkdownExtensions }),
        blockField,
        blockArrowKeys(),
        ...(onOpenLink ? [markdownLinkExtension({ onOpenLink, os: 'mac' })] : []),
      ],
    })
    const view = new EditorView({ state, parent })
    if (docPath !== null) {
      view.dispatch({ effects: setDocPath.of(docPath) })
    }
    // Ensure syntax tree is fully parsed and decorations reflect loaded renderer.
    const parsed = fullyParsed(view.state)
    if (parsed !== view.state) {
      view.dispatch({ effects: blockHtmlReadyEffect.of(undefined) })
    }
    return {
      view,
      parent,
      cleanup: () => {
        view.destroy()
        parent.remove()
      },
    }
  }

  it('clicking <summary> does not reveal <details>, while clicking body reveals raw source', () => {
    const doc =
      'top\n\n<details>\n<summary>Toggle me</summary>\n<p>Body text</p>\n</details>\n\nbottom\n'
    const { view, cleanup } = mountView(doc)
    try {
      const widget = view.dom.querySelector('.wb-blockhtml')
      expect(widget).not.toBeNull()
      const summary = widget!.querySelector('summary')!
      const bodyP = widget!.querySelector('p')!
      expect(summary.textContent).toBe('Toggle me')

      // Click <summary>: must NOT move caret into block or reveal raw source.
      summary.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }),
      )
      expect(view.state.selection.main.head).toBe(0)
      expect(blockReplacedRanges(view.state)).toHaveLength(1)

      // Click body <p>: reveals raw source by placing caret inside the block.
      bodyP.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }),
      )
      expect(blockReplacedRanges(view.state)).toHaveLength(0)
      const block = view.state.field(blockField).blocks[0]
      expect(view.state.selection.main.head).toBeGreaterThanOrEqual(block.from)
      expect(view.state.selection.main.head).toBeLessThanOrEqual(block.to)
    } finally {
      cleanup()
    }
  })

  it('renders <img width="200"> with width attribute and reveals on click', () => {
    const doc = 'top\n\n<img src="https://example.com/pic.png" width="200" alt="demo">\n\nbottom\n'
    const { view, cleanup } = mountView(doc)
    try {
      const img = view.dom.querySelector('.wb-blockhtml img') as HTMLImageElement | null
      expect(img).not.toBeNull()
      expect(img!.getAttribute('width')).toBe('200')
      expect(img!.getAttribute('src')).toBe('https://example.com/pic.png')

      // Single-line HTMLBlock click must land ON the line (not line.to + 1!).
      img!.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }),
      )
      expect(blockReplacedRanges(view.state)).toHaveLength(0)
      const block = view.state.field(blockField).blocks[0]
      expect(view.state.selection.main.head).toBe(block.from)
    } finally {
      cleanup()
    }
  })

  it('Mod+click on <a href> opens link via links.ts without revealing; plain click reveals without navigating', () => {
    const opened: LinkHit[] = []
    const doc = 'top\n\n<div><a href="https://example.com/doc">Docs</a></div>\n\nbottom\n'
    const { view, cleanup } = mountView(doc, '/docs/note.md', (hit) => opened.push(hit))
    try {
      const anchor = view.dom.querySelector('.wb-blockhtml a[href]') as HTMLAnchorElement | null
      expect(anchor).not.toBeNull()

      // Cmd+mousedown opens via links.ts and keeps block rendered.
      const modDown = new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        metaKey: true,
      })
      anchor!.dispatchEvent(modDown)
      expect(opened).toEqual([{ rawDest: 'https://example.com/doc', source: 'autolink' }])
      expect(blockReplacedRanges(view.state)).toHaveLength(1)

      // Follow-up click event has default prevented (no native WebKit navigation).
      const clickEvt = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })
      anchor!.dispatchEvent(clickEvt)
      expect(clickEvt.defaultPrevented).toBe(true)

      // Plain click does not open link, reveals raw source.
      anchor!.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }),
      )
      expect(opened).toHaveLength(1)
      expect(blockReplacedRanges(view.state)).toHaveLength(0)
    } finally {
      cleanup()
    }
  })

  it('restores native raw source lines when sanitized block HTML is empty, and re-renders once docPath is set', async () => {
    const spy = vi
      .spyOn(platform, 'localImageUrl')
      .mockImplementation((p) => `wbimg://localhost/${encodeURIComponent(p)}`)
    const doc =
      'top\n\n<div><script>alert(1)</script></div>\n\n<img src="assets/red.png" width="160">\n'
    const { view, cleanup } = mountView(doc, null)
    try {
      // Wait for the setTimeout rebuild triggered by empty-render fallback.
      await new Promise((r) => setTimeout(r, 20))
      // Both blocks rendered empty (script-only div + unresolved relative img in untitled doc).
      expect(blockReplacedRanges(view.state)).toHaveLength(0)
      expect(view.dom.querySelector('.wb-blockhtml')).toBeNull()

      // Saving the document sets docPath -> relative <img> now resolves and renders!
      view.dispatch({ effects: setDocPath.of('/docs/note.md') })
      await new Promise((r) => setTimeout(r, 20))
      // Script-only div stays raw; local <img> is now replaced & rendered!
      expect(blockReplacedRanges(view.state)).toHaveLength(1)
      const img = view.dom.querySelector('.wb-blockhtml img')
      expect(img).not.toBeNull()
      expect(img!.getAttribute('width')).toBe('160')
      expect(img!.getAttribute('src')).toBe('wbimg://localhost/%2Fdocs%2Fassets%2Fred.png')
    } finally {
      spy.mockRestore()
      cleanup()
    }
  })

  it('shows a live preview widget when revealed and updates after editing', async () => {
    const doc = 'top\n\n<div align="center">Hello</div>\n\nbottom\n'
    const { view, cleanup } = mountView(doc)
    try {
      const block = view.state.field(blockField).blocks[0]
      // Reveal by placing caret inside the block.
      view.dispatch({ selection: { anchor: block.from + 20 } })
      expect(blockReplacedRanges(view.state)).toHaveLength(0)
      const preview = view.dom.querySelector('.wb-blockhtml-preview')
      expect(preview).not.toBeNull()
      expect(preview!.textContent).toContain('Hello')

      // Edit inside revealed block -> debounced preview updates without crashing.
      const insertPos = doc.indexOf('Hello') + 5
      view.dispatch({ changes: { from: insertPos, insert: ' World' } })
      await new Promise((r) => setTimeout(r, 200))
      const updated = view.dom.querySelector('.wb-blockhtml-preview')
      expect(updated).not.toBeNull()
      expect(updated!.textContent).toContain('Hello World')
    } finally {
      cleanup()
    }
  })

  it('select-all does not reveal block HTML; moving caret inside reveals it', () => {
    const doc = 'top\n\n<table><tr><td>A</td></tr></table>\n\nbottom\n'
    const { view, cleanup } = mountView(doc)
    try {
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
      expect(blockReplacedRanges(view.state)).toHaveLength(1)

      const block = view.state.field(blockField).blocks[0]
      view.dispatch({ selection: { anchor: block.from } })
      expect(blockReplacedRanges(view.state)).toHaveLength(0)
    } finally {
      cleanup()
    }
  })

  it('restores native raw source for an empty-after-sanitization block even after edits above shifted its offset before mount', async () => {
    // 1. Create state with an empty-after-sanitization block (widget captures initial lineFrom).
    let state = mkState('top\n\n<div><script>alert(1)</script></div>\n\nbottom\n')
    expect(blockReplacedRanges(state)).toHaveLength(1)
    // 2. Insert text above the block BEFORE mounting EditorView: RangeSet.map
    //    shifts the existing BlockHtmlWidget without recreating it, so its
    //    captured `this.lineFrom` is now stale while the real offset moved.
    const prefix = 'shifted header line '.repeat(10)
    state = fullyParsed(state.update({ changes: { from: 0, insert: prefix } }).state)
    const shiftedBlock = state.field(blockField).blocks[0]
    expect(shiftedBlock.lineFrom).toBeGreaterThan(prefix.length)

    // 3. Mount EditorView so toDOM runs for the first time at the shifted offset.
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    const view = new EditorView({ state, parent })
    try {
      await new Promise((r) => setTimeout(r, 25))
      // Live posAtDOM resolves the real shifted range -> replacement cleared!
      expect(blockReplacedRanges(view.state)).toHaveLength(0)
      expect(view.dom.querySelector('.wb-blockhtml')).toBeNull()
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it('isolates lastGoodPreview cache per EditorView so split cards at identical offsets never leak previews', () => {
    const docA = 'top\n\n<div>Alpha card</div>\n\nbottom\n'
    const docB = 'top\n\n<div>Beta card</div>\n\nbottom\n'
    const a = mountView(docA)
    const b = mountView(docB)
    try {
      // View A rendered at offset 5 -> populates View A's preview cache with "Alpha card".
      expect(a.view.dom.querySelector('.wb-blockhtml')?.textContent).toContain('Alpha card')

      // Reveal View B at the exact same offset 5 and type an uncached edit
      // before View B has cached anything for the edited source.
      clearBlockHtmlCache()
      const blockB = b.view.state.field(blockField).blocks[0]
      b.view.dispatch({ selection: { anchor: blockB.from + 6 } })
      b.view.dispatch({ changes: { from: docB.indexOf('Beta') + 4, insert: 'X' } })

      const previewB = b.view.dom.querySelector('.wb-blockhtml-preview')
      // View B must NEVER show View A's "Alpha card" content.
      expect(previewB?.textContent ?? '').not.toContain('Alpha card')
    } finally {
      a.cleanup()
      b.cleanup()
    }
  })
})
