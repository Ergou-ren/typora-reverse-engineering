// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { sharedMarkdownExtensions } from './parserConfig'
import {
  decodeCommonMarkLinkDest,
  isLinkModifier,
  linkDestAtPos,
  markdownLinkExtension,
  parseMarkdownLinkTarget,
  type LinkHit,
} from './links'
import { createMarkdownEditor, toggleMode } from './editor'
import { LINK_DEFS_IDLE_MS, linkDefinitionsField } from './linkRefs'
import { MarkdownCard } from './card'
import { formatPdfExcerpt } from '../pdf/excerpt'
import { installDispatcher } from '../../commands/dispatcher'
import { browserPlatform } from '../../platform/browser'
import type { CardContext } from '../../shell/types'

function stateFor(doc: string, withLinkDefs = true): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: sharedMarkdownExtensions }),
      ...(withLinkDefs ? [linkDefinitionsField] : []),
    ],
  })
}

describe('parseMarkdownLinkTarget', () => {
  it('resolves .pdf links with and without #page=N relative to the current Markdown file', async () => {
    expect(
      await parseMarkdownLinkTarget('../papers/论文名.pdf#page=12', '/ws/notes/reading.md'),
    ).toEqual({
      kind: 'pdf',
      path: '/ws/papers/论文名.pdf',
      page: 12,
    })
    expect(
      await parseMarkdownLinkTarget('<sub dir/my paper (1).pdf#page=3>', '/ws/index.md'),
    ).toEqual({
      kind: 'pdf',
      path: '/ws/sub dir/my paper (1).pdf',
      page: 3,
    })
    expect(await parseMarkdownLinkTarget('paper.pdf', '/ws/notes/a.md')).toEqual({
      kind: 'pdf',
      path: '/ws/notes/paper.pdf',
    })
    // Invalid page fragment (0 or non-numeric) omits page rather than failing.
    expect(await parseMarkdownLinkTarget('paper.pdf#page=0', '/ws/notes/a.md')).toEqual({
      kind: 'pdf',
      path: '/ws/notes/paper.pdf',
    })
    // Moving the whole folder keeps relative links resolving cleanly.
    expect(
      await parseMarkdownLinkTarget(
        '../papers/论文名.pdf#page=12',
        '/moved/project/notes/reading.md',
      ),
    ).toEqual({
      kind: 'pdf',
      path: '/moved/project/papers/论文名.pdf',
      page: 12,
    })
  })

  it('preserves literal backslashes on POSIX and resolves Windows drive/UNC paths on Windows', async () => {
    // POSIX: backslash is a literal filename character, never a path separator.
    // (In inline Markdown, `\\` unescapes to a single literal `\`.)
    expect(await parseMarkdownLinkTarget('a\\\\b.pdf#page=2', '/tmp/doc.md', 'mac')).toEqual({
      kind: 'pdf',
      path: '/tmp/a\\b.pdf',
      page: 2,
    })
    expect(await parseMarkdownLinkTarget('/tmp/a\\\\b.pdf#page=3', null, 'linux')).toEqual({
      kind: 'pdf',
      path: '/tmp/a\\b.pdf',
      page: 3,
    })

    // Windows: relative link from backslash docPath
    expect(
      await parseMarkdownLinkTarget(
        '../papers/paper.pdf#page=12',
        'C:\\Users\\Alice\\notes\\reading.md',
        'windows',
      ),
    ).toEqual({
      kind: 'pdf',
      path: 'C:/Users/Alice/papers/paper.pdf',
      page: 12,
    })
    // Windows: relative link from root of drive
    expect(await parseMarkdownLinkTarget('sub/note.md', 'C:\\index.md', 'windows')).toEqual({
      kind: 'markdown',
      path: 'C:/sub/note.md',
    })
    // Windows canonical document paths may use verbatim `\\?\` prefixes.
    expect(
      await parseMarkdownLinkTarget(
        '../papers/paper.pdf#page=12',
        '\\\\?\\C:\\Users\\Alice\\notes\\reading.md',
        'windows',
      ),
    ).toEqual({
      kind: 'pdf',
      path: 'C:/Users/Alice/papers/paper.pdf',
      page: 12,
    })
    // Windows: drive-letter destination is absolute (even across drives or from untitled docs)
    expect(
      await parseMarkdownLinkTarget(
        'D:/Archive/paper.pdf#page=5',
        'C:\\Users\\Alice\\notes\\reading.md',
        'windows',
      ),
    ).toEqual({
      kind: 'pdf',
      path: 'D:/Archive/paper.pdf',
      page: 5,
    })
    expect(await parseMarkdownLinkTarget('C:\\Docs\\manual.pdf#page=2', null, 'windows')).toEqual({
      kind: 'pdf',
      path: 'C:/Docs/manual.pdf',
      page: 2,
    })
    // Windows UNC paths: `//server/share/` is the root, so `..` never pops the share name.
    expect(
      await parseMarkdownLinkTarget('//server/share/refs/paper.pdf#page=4', null, 'windows'),
    ).toEqual({
      kind: 'pdf',
      path: '//server/share/refs/paper.pdf',
      page: 4,
    })
    expect(
      await parseMarkdownLinkTarget(
        '\\\\\\\\server\\share\\refs\\paper.pdf#page=4',
        null,
        'windows',
      ),
    ).toEqual({
      kind: 'pdf',
      path: '//server/share/refs/paper.pdf',
      page: 4,
    })
    expect(
      await parseMarkdownLinkTarget('//server/share/../x.pdf#page=2', null, 'windows'),
    ).toEqual({
      kind: 'pdf',
      path: '//server/share/x.pdf',
      page: 2,
    })
    expect(
      await parseMarkdownLinkTarget('../../x.pdf#page=1', '//server/share/dir/doc.md', 'windows'),
    ).toEqual({
      kind: 'pdf',
      path: '//server/share/x.pdf',
      page: 1,
    })
  })

  it('decodes CommonMark backslash escapes and HTML entities before parsing (matching export)', async () => {
    expect(await decodeCommonMarkLinkDest('https://example.com/?a=1&amp;b=2')).toBe(
      'https://example.com/?a=1&b=2',
    )
    expect(await decodeCommonMarkLinkDest('../refs/paper\\(1\\).pdf#page=3')).toBe(
      '../refs/paper(1).pdf#page=3',
    )
    // Backslash-escaped `&` is not re-decoded as an HTML entity (CommonMark §2.4).
    expect(await decodeCommonMarkLinkDest('../refs/a\\&amp;b.pdf')).toBe('../refs/a&amp;b.pdf')
    // Strict entity decoding: unknown names such as `&notit;` remain literal (never `¬it;`).
    expect(await decodeCommonMarkLinkDest('https://example.com/?a=1&notit;b=2')).toBe(
      'https://example.com/?a=1&notit;b=2',
    )
    expect(await decodeCommonMarkLinkDest('../refs/a&unknownentity;b.pdf')).toBe(
      '../refs/a&unknownentity;b.pdf',
    )
    // Valid named and numeric references still decode strictly.
    expect(await decodeCommonMarkLinkDest('&amp;&copy;&eacute;&#38;&#x73;')).toBe('&©é&s')

    // External URL with `&amp;` opens the decoded URL, while `&notit;` stays literal.
    expect(
      await parseMarkdownLinkTarget('https://example.com/?a=1&amp;b=2&copy=3', '/ws/a.md'),
    ).toEqual({
      kind: 'external',
      url: 'https://example.com/?a=1&b=2&copy=3',
    })
    expect(await parseMarkdownLinkTarget('https://example.com/?a=1&notit;b=2', '/ws/a.md')).toEqual(
      {
        kind: 'external',
        url: 'https://example.com/?a=1&notit;b=2',
      },
    )
    expect(await parseMarkdownLinkTarget('../refs/a&notit;b.pdf#page=2', '/ws/notes/a.md')).toEqual(
      {
        kind: 'pdf',
        path: '/ws/refs/a&notit;b.pdf',
        page: 2,
      },
    )

    // Autolinks and bare GFM URLs do NOT decode entities or backslash escapes (CommonMark §6.5).
    expect(
      await parseMarkdownLinkTarget('https://example.com/?a=1&amp;b=2', '/ws/a.md', {
        source: 'autolink',
      }),
    ).toEqual({
      kind: 'external',
      url: 'https://example.com/?a=1&amp;b=2',
    })
    expect(
      await parseMarkdownLinkTarget('<https://example.com/?q=\\(1\\)&amp;x=2>', '/ws/a.md', {
        source: 'autolink',
      }),
    ).toEqual({
      kind: 'external',
      url: 'https://example.com/?q=%5C(1%5C)&amp;x=2',
    })

    // Literal backslashes in http/https URLs are percent-encoded as `%5C` rather than
    // turned into `/` path separators by WHATWG `new URL`, preserving inline vs autolink rules.
    expect(await parseMarkdownLinkTarget('https://example.com/foo\\bar', '/ws/a.md')).toEqual({
      kind: 'external',
      url: 'https://example.com/foo%5Cbar',
    })
    expect(await parseMarkdownLinkTarget('https://example.com/foo\\\\bar', '/ws/a.md')).toEqual({
      kind: 'external',
      url: 'https://example.com/foo%5Cbar',
    })
    expect(
      await parseMarkdownLinkTarget('<https://example.com/\\[\\>', '/ws/a.md', {
        source: 'autolink',
      }),
    ).toEqual({
      kind: 'external',
      url: 'https://example.com/%5C[%5C',
    })

    // Local PDF with escaped parens and named/numeric entities resolves to the same path as export.
    expect(
      await parseMarkdownLinkTarget('../refs/paper\\(1\\).pdf#page=3', '/ws/notes/a.md'),
    ).toEqual({
      kind: 'pdf',
      path: '/ws/refs/paper(1).pdf',
      page: 3,
    })
    expect(
      await parseMarkdownLinkTarget('../refs/R&amp;D-caf&eacute;.pdf#page=5', '/ws/notes/a.md'),
    ).toEqual({
      kind: 'pdf',
      path: '/ws/refs/R&D-café.pdf',
      page: 5,
    })
    expect(await parseMarkdownLinkTarget('./a&#38;b.md', '/ws/notes/doc.md')).toEqual({
      kind: 'markdown',
      path: '/ws/notes/a&b.md',
    })

    // Entity-obfuscated disallowed schemes are decoded before scheme validation and blocked.
    expect(await parseMarkdownLinkTarget('java&#x73;cript:alert(1)', '/ws/a.md')).toEqual({
      kind: 'blocked',
      reason: 'disallowed-scheme',
      scheme: 'javascript',
    })
    expect(await parseMarkdownLinkTarget('file&#58;///etc/passwd', '/ws/a.md')).toEqual({
      kind: 'blocked',
      reason: 'disallowed-scheme',
      scheme: 'file',
    })
  })

  it('resolves .md and .markdown links relative to the current document', async () => {
    expect(await parseMarkdownLinkTarget('./sibling.md', '/ws/notes/a.md')).toEqual({
      kind: 'markdown',
      path: '/ws/notes/sibling.md',
    })
    expect(await parseMarkdownLinkTarget('../README.markdown', '/ws/notes/a.md')).toEqual({
      kind: 'markdown',
      path: '/ws/README.markdown',
    })
    expect(await parseMarkdownLinkTarget('/abs/note.md', null)).toEqual({
      kind: 'markdown',
      path: '/abs/note.md',
    })
    expect(await parseMarkdownLinkTarget('relative.md', null)).toEqual({
      kind: 'unresolved',
      reason: 'untitled',
    })
  })

  it('allows http/https external links and blocks javascript:, file:, data:, mailto:, ftp:', async () => {
    expect(await parseMarkdownLinkTarget('https://example.com/a?b=1#h', '/ws/a.md')).toEqual({
      kind: 'external',
      url: 'https://example.com/a?b=1#h',
    })
    expect(await parseMarkdownLinkTarget('http://example.com', null)).toEqual({
      kind: 'external',
      url: 'http://example.com/',
    })

    for (const [raw, scheme] of [
      ['javascript:alert(1)', 'javascript'],
      ['JAVASCRIPT:void(0)', 'javascript'],
      ['file:///etc/passwd', 'file'],
      ['data:text/html,<script>1</script>', 'data'],
      ['mailto:user@example.com', 'mailto'],
      ['ftp://example.com/a.pdf', 'ftp'],
      ['wbfile://localhost/%2Ftmp%2Fa.pdf', 'wbfile'],
    ] as const) {
      expect(await parseMarkdownLinkTarget(raw, '/ws/a.md')).toEqual({
        kind: 'blocked',
        reason: 'disallowed-scheme',
        scheme,
      })
    }
  })

  it('resolves local .epub links with #spine, #cfi, both, or no fragment across macOS and Windows/UNC', async () => {
    const cfi = 'epubcfi(/6/6!/4/4,/1:0,/1:12)'
    const encodedCfi = 'epubcfi%28%2F6%2F6!%2F4%2F4%2C%2F1%3A0%2C%2F1%3A12%29'

    expect(
      await parseMarkdownLinkTarget(
        `../books/guide.epub#spine=2&cfi=${encodedCfi}`,
        '/ws/notes/a.md',
      ),
    ).toEqual({
      kind: 'epub',
      path: '/ws/books/guide.epub',
      spineIndex: 2,
      cfi,
    })

    expect(await parseMarkdownLinkTarget('./book.epub#spine=0', '/ws/notes/a.md')).toEqual({
      kind: 'epub',
      path: '/ws/notes/book.epub',
      spineIndex: 0,
    })

    // #cfi alone derives 0-based spineIndex from /6/<2*(spineIndex+1)>!
    expect(
      await parseMarkdownLinkTarget(`./book.epub#cfi=${encodedCfi}`, '/ws/notes/a.md'),
    ).toEqual({
      kind: 'epub',
      path: '/ws/notes/book.epub',
      spineIndex: 2,
      cfi,
    })

    // Bare .epub opens at default/persisted reading position
    expect(await parseMarkdownLinkTarget('./book.epub', '/ws/notes/a.md')).toEqual({
      kind: 'epub',
      path: '/ws/notes/book.epub',
    })

    // Special filename with spaces, CJK, parens, #, and %
    expect(
      await parseMarkdownLinkTarget(
        `<../书库/笔记 (2026) %231 50%25.epub#spine=3&cfi=${encodedCfi}>`,
        '/ws/notes/a.md',
      ),
    ).toEqual({
      kind: 'epub',
      path: '/ws/书库/笔记 (2026) #1 50%.epub',
      spineIndex: 3,
      cfi,
    })

    // Windows drive and UNC paths
    expect(
      await parseMarkdownLinkTarget(
        `<../Books/My Book (1).epub#spine=1&cfi=${encodedCfi}>`,
        'C:\\Users\\Alice\\Notes\\a.md',
        'windows',
      ),
    ).toEqual({
      kind: 'epub',
      path: 'C:/Users/Alice/Books/My Book (1).epub',
      spineIndex: 1,
      cfi,
    })

    expect(
      await parseMarkdownLinkTarget(
        `../Books/guide.epub#spine=2`,
        '\\\\server\\share\\Notes\\a.md',
        'windows',
      ),
    ).toEqual({
      kind: 'epub',
      path: '//server/share/Books/guide.epub',
      spineIndex: 2,
    })
  })
})

describe('linkDestAtPos', () => {
  it('extracts destinations from inline links, angle-bracket links, and autolinks, excluding images and code', () => {
    const doc = [
      'See [Paper, p. 12](../refs/paper.pdf#page=12) end.',
      'And [Space](<my paper (1).pdf#page=2>) ok.',
      'Auto <https://example.com/x> and https://example.org/y here.',
      'Image ![alt](pic.png) and `[code](a.md)`.',
    ].join('\n')
    const state = stateFor(doc)

    // Inside inline link label and inside URL both resolve to the destination with source 'inline'.
    expect(linkDestAtPos(state, doc.indexOf('Paper'))).toEqual({
      rawDest: '../refs/paper.pdf#page=12',
      source: 'inline',
    })
    expect(linkDestAtPos(state, doc.indexOf('../refs/paper.pdf'))).toEqual({
      rawDest: '../refs/paper.pdf#page=12',
      source: 'inline',
    })
    // Plain text outside the link returns null.
    expect(linkDestAtPos(state, doc.indexOf('See'))).toBeNull()
    expect(linkDestAtPos(state, doc.indexOf('end.'))).toBeNull()

    // Angle-bracketed inline link destination.
    expect(linkDestAtPos(state, doc.indexOf('Space'))).toEqual({
      rawDest: '<my paper (1).pdf#page=2>',
      source: 'inline',
    })

    // Autolink & bare GFM URL preserve source 'autolink'.
    expect(linkDestAtPos(state, doc.indexOf('https://example.com/x'))).toEqual({
      rawDest: 'https://example.com/x',
      source: 'autolink',
    })
    expect(linkDestAtPos(state, doc.indexOf('https://example.org/y'))).toEqual({
      rawDest: 'https://example.org/y',
      source: 'autolink',
    })

    // Images and inline code are never treated as links.
    expect(linkDestAtPos(state, doc.indexOf('pic.png'))).toBeNull()
    expect(linkDestAtPos(state, doc.indexOf('a.md'))).toBeNull()
  })

  it('resolves full, collapsed, and shortcut reference links (including after-ref and case-insensitive defs)', () => {
    const doc = [
      'Open [Paper][MY  REF] or [Col][] or [Short] or [**Bold**][my ref].',
      'Missing [Nope][missing] and [Lonely] and ![Pic][img].',
      '',
      '[my ref]: ../refs/paper.pdf#page=7',
      '[COL]: https://example.com/collapsed',
      '[short]: ./sibling.md',
      '[img]: assets/red.png',
      '[evil]: javascript:alert(1)',
      '[angle]: <../refs/my paper.pdf#page=2>',
      '',
      'Bad [Click][evil] and [Ang][angle].',
    ].join('\n')
    const state = stateFor(doc)

    expect(linkDestAtPos(state, doc.indexOf('Paper'))).toEqual({
      rawDest: '../refs/paper.pdf#page=7',
      source: 'inline',
    })
    expect(linkDestAtPos(state, doc.indexOf('Col'))).toEqual({
      rawDest: 'https://example.com/collapsed',
      source: 'inline',
    })
    expect(linkDestAtPos(state, doc.indexOf('Short'))).toEqual({
      rawDest: './sibling.md',
      source: 'inline',
    })
    expect(linkDestAtPos(state, doc.indexOf('Bold'))).toEqual({
      rawDest: '../refs/paper.pdf#page=7',
      source: 'inline',
    })
    // Undefined references and reference images return null.
    expect(linkDestAtPos(state, doc.indexOf('Nope'))).toBeNull()
    expect(linkDestAtPos(state, doc.indexOf('Lonely'))).toBeNull()
    expect(linkDestAtPos(state, doc.indexOf('Pic'))).toBeNull()
    // Disallowed scheme still extracts rawDest so parseMarkdownLinkTarget blocks it.
    expect(linkDestAtPos(state, doc.indexOf('Click'))).toEqual({
      rawDest: 'javascript:alert(1)',
      source: 'inline',
    })
    // Angle-bracketed definition URL resolves cleanly, both via reference and on the def URL itself.
    expect(linkDestAtPos(state, doc.indexOf('Ang'))).toEqual({
      rawDest: '<../refs/my paper.pdf#page=2>',
      source: 'inline',
    })
    expect(linkDestAtPos(state, doc.indexOf('my paper.pdf'))).toEqual({
      rawDest: '<../refs/my paper.pdf#page=2>',
      source: 'inline',
    })
  })

  it('returns null for reference links without walking the tree when linkDefinitionsField is not installed', () => {
    const doc =
      'Inline [ok](https://example.com) and ref [Paper][ref].\n\n[ref]: https://ref.example'
    const state = stateFor(doc, false)
    expect(linkDestAtPos(state, doc.indexOf('ok'))).toEqual({
      rawDest: 'https://example.com',
      source: 'inline',
    })
    expect(linkDestAtPos(state, doc.indexOf('Paper'))).toBeNull()
  })
})

describe('markdownLinkExtension interaction (hybrid and source mode)', () => {
  it('matches platform Mod semantics in isLinkModifier (macOS: meta only; Windows/Linux: ctrl only)', () => {
    expect(isLinkModifier({ metaKey: true, ctrlKey: false, altKey: false }, 'mac')).toBe(true)
    expect(isLinkModifier({ metaKey: false, ctrlKey: true, altKey: false }, 'mac')).toBe(false)
    expect(isLinkModifier({ metaKey: true, ctrlKey: true, altKey: false }, 'mac')).toBe(false)
    expect(isLinkModifier({ metaKey: true, ctrlKey: false, altKey: true }, 'mac')).toBe(false)

    for (const os of ['windows', 'linux'] as const) {
      expect(isLinkModifier({ metaKey: false, ctrlKey: true, altKey: false }, os)).toBe(true)
      expect(isLinkModifier({ metaKey: true, ctrlKey: false, altKey: false }, os)).toBe(false)
      expect(isLinkModifier({ metaKey: true, ctrlKey: true, altKey: false }, os)).toBe(false)
      expect(isLinkModifier({ metaKey: false, ctrlKey: true, altKey: true }, os)).toBe(false)
    }
  })

  it('opens links on Mod+mousedown without plain clicks opening, and toggles pointer hover class', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const opened: LinkHit[] = []
    const doc = 'Read [paper.pdf, p. 5](../refs/paper.pdf#page=5) now.'
    const linkPos = doc.indexOf('paper.pdf')
    const plainPos = doc.indexOf('Read')

    const view = createMarkdownEditor({
      parent: host,
      doc,
      initialMode: 'hybrid',
      initialTable: [],
      onDocChanged: () => {},
      onOpenLink: (hit) => opened.push(hit),
      os: 'mac',
    })

    // Mock posAtCoords / posAndSideAtCoords in JSDOM: x < 100 -> plain text, x >= 100 -> inside link.
    vi.spyOn(view, 'posAtCoords').mockImplementation((coords) =>
      coords.x >= 100 ? linkPos : plainPos,
    )
    vi.spyOn(
      view as unknown as {
        posAndSideAtCoords: (coords: { x: number; y: number }) => { pos: number; assoc: -1 | 1 }
      },
      'posAndSideAtCoords',
    ).mockImplementation((coords) => ({ pos: coords.x >= 100 ? linkPos : plainPos, assoc: 1 }))

    try {
      // Plain click on link places the cursor without opening the link.
      const plainEv = new MouseEvent('mousedown', {
        button: 0,
        clientX: 150,
        clientY: 10,
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(plainEv)
      expect(opened).toEqual([])
      // Plain click fell through to CM6's own cursor selection handler.
      expect(view.state.selection.main.head).not.toBe(plainPos)

      // Cmd+click on macOS in hybrid mode opens link and prevents default (no extra multi-cursor).
      view.dispatch({ selection: { anchor: plainPos } })
      const cmdEv = new MouseEvent('mousedown', {
        button: 0,
        metaKey: true,
        clientX: 150,
        clientY: 10,
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(cmdEv)
      expect(opened).toEqual([{ rawDest: '../refs/paper.pdf#page=5', source: 'inline' }])
      expect(cmdEv.defaultPrevented).toBe(true)
      expect(view.state.selection.ranges).toHaveLength(1)
      expect(view.state.selection.main.head).toBe(plainPos)

      // Switch to source mode: on macOS, Ctrl+click is secondary-click and must NOT open the link,
      // while Cmd+click opens it.
      toggleMode(view, 'hybrid')
      view.dispatch({ selection: { anchor: plainPos } })
      const ctrlEv = new MouseEvent('mousedown', {
        button: 0,
        ctrlKey: true,
        clientX: 150,
        clientY: 10,
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(ctrlEv)
      expect(opened).toHaveLength(1)

      view.dispatch({ selection: { anchor: plainPos } })
      const sourceCmdEv = new MouseEvent('mousedown', {
        button: 0,
        metaKey: true,
        clientX: 150,
        clientY: 10,
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(sourceCmdEv)
      expect(opened).toEqual([
        { rawDest: '../refs/paper.pdf#page=5', source: 'inline' },
        { rawDest: '../refs/paper.pdf#page=5', source: 'inline' },
      ])
      expect(sourceCmdEv.defaultPrevented).toBe(true)

      // Hovering a link on macOS: Meta activates pointer class, Control does not.
      view.dom.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 150, clientY: 10, ctrlKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)

      view.dom.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 150, clientY: 10, metaKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(true)

      view.dom.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', metaKey: false }))
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)

      view.dom.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 20, clientY: 10, metaKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)
    } finally {
      view.destroy()
      host.remove()
    }
  })

  it('works standalone when composed directly via markdownLinkExtension', () => {
    const opened: LinkHit[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const doc = '[site](https://example.com)'
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [
          markdown({ extensions: sharedMarkdownExtensions }),
          markdownLinkExtension({ onOpenLink: (hit) => opened.push(hit) }),
        ],
      }),
      parent: host,
    })
    vi.spyOn(view, 'posAtCoords').mockReturnValue(2)
    try {
      view.contentDOM.dispatchEvent(
        new MouseEvent('mousedown', {
          button: 0,
          metaKey: true,
          clientX: 10,
          clientY: 10,
          bubbles: true,
          cancelable: true,
        }),
      )
      expect(opened).toEqual([{ rawDest: 'https://example.com', source: 'inline' }])
    } finally {
      view.destroy()
      host.remove()
    }
  })

  it('MarkdownCard routes Cmd+click for external, local .pdf#page=N, .md, untitled, and blocks disallowed schemes', async () => {
    const externalOpened: string[] = []
    const localOpened: Array<{ path: string; page?: number }> = []
    const statuses: string[] = []

    const ctx: CardContext = {
      platform: {
        ...browserPlatform,
        os: 'mac',
        openExternalUrl: async (url) => {
          externalOpened.push(url)
        },
      },
      notify: (_level, msg) => statuses.push(msg),
      openLink: async (target) => {
        localOpened.push(target)
      },
    }

    const doc = [
      '[pdf](../refs/paper.pdf#page=12)',
      '[md](./sibling.md)',
      '[web](https://example.com/guide)',
      '[inline-ent](https://example.com/?a=1&amp;b=2&notit;c=3)',
      '[inline-bs](https://example.com/foo\\bar)',
      '<https://example.com/\\[\\>',
      '<https://example.com/?auto=1&amp;b=2&q=\\(1\\)>',
      'https://example.org/?bare=1&amp;b=2',
      '[js](javascript:alert(1))',
      '[file](file:///etc/passwd)',
    ].join('\n')

    const card = new MarkdownCard(ctx, { path: '/ws/notes/doc.md', text: doc })
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)

    const clickAt = (needle: string) => {
      const pos = doc.indexOf(needle)
      const spy = vi.spyOn(card.view, 'posAtCoords').mockReturnValue(pos)
      try {
        card.view.contentDOM.dispatchEvent(
          new MouseEvent('mousedown', {
            button: 0,
            metaKey: true,
            clientX: 10,
            clientY: 10,
            bubbles: true,
            cancelable: true,
          }),
        )
      } finally {
        spy.mockRestore()
      }
    }

    try {
      clickAt('pdf')
      await vi.waitFor(() => expect(localOpened).toHaveLength(1))
      clickAt('md')
      await vi.waitFor(() => expect(localOpened).toHaveLength(2))
      clickAt('web')
      await vi.waitFor(() => expect(externalOpened).toHaveLength(1))
      clickAt('inline-ent')
      await vi.waitFor(() => expect(externalOpened).toHaveLength(2))
      clickAt('inline-bs')
      await vi.waitFor(() => expect(externalOpened).toHaveLength(3))
      clickAt('https://example.com/\\[\\')
      await vi.waitFor(() => expect(externalOpened).toHaveLength(4))
      clickAt('https://example.com/?auto=1')
      await vi.waitFor(() => expect(externalOpened).toHaveLength(5))
      clickAt('https://example.org/?bare=1')
      await vi.waitFor(() => expect(externalOpened).toHaveLength(6))
      clickAt('js')
      clickAt('file')
      await Promise.resolve()

      expect(localOpened).toEqual([
        { path: '/ws/refs/paper.pdf', page: 12 },
        { path: '/ws/notes/sibling.md' },
      ])
      expect(externalOpened).toEqual([
        'https://example.com/guide',
        // Inline link decodes valid `&amp;` strictly while preserving unknown `&notit;`.
        'https://example.com/?a=1&b=2&notit;c=3',
        // Inline link keeps literal `\` percent-encoded instead of turning it into `/`.
        'https://example.com/foo%5Cbar',
        // Angle-bracket autolink keeps both literal backslashes without unescaping `\[`.
        'https://example.com/%5C[%5C',
        // Angle-bracket autolink keeps `&amp;` and `\` literal (percent-encoded `%5C`).
        'https://example.com/?auto=1&amp;b=2&q=%5C(1%5C)',
        // GFM bare URL keeps `&amp;` literal.
        'https://example.org/?bare=1&amp;b=2',
      ])
    } finally {
      card.dispose()
      host.remove()
    }

    // Untitled document cannot resolve a relative link and notifies the user instead.
    const untitled = new MarkdownCard(ctx, { path: null, text: '[rel](paper.pdf#page=2)' })
    const host2 = document.createElement('div')
    document.body.appendChild(host2)
    untitled.mount(host2)
    vi.spyOn(untitled.view, 'posAtCoords').mockReturnValue(2)
    try {
      untitled.view.contentDOM.dispatchEvent(
        new MouseEvent('mousedown', {
          button: 0,
          metaKey: true,
          clientX: 10,
          clientY: 10,
          bubbles: true,
          cancelable: true,
        }),
      )
      await vi.waitFor(() => {
        expect(statuses).toHaveLength(1)
      })
      expect(localOpened).toHaveLength(2)
    } finally {
      untitled.dispose()
      host2.remove()
    }
  })

  it('round-trips PDF excerpts whose filenames contain literal %, # and control characters through MarkdownCard Cmd+click', async () => {
    const localOpened: Array<{ path: string; page?: number }> = []
    const ctx: CardContext = {
      platform: {
        ...browserPlatform,
        os: 'mac',
      },
      notify: () => {},
      openLink: async (target) => {
        localOpened.push(target)
      },
    }

    const cases = [
      {
        pdfPath: '/ws/refs/100% pass #1 (50%20draft).pdf',
        page: 12,
        mdPath: '/ws/notes/reading.md',
      },
      {
        pdfPath: '/ws/refs/weird\tctrl\x07#2%v.pdf',
        page: 4,
        mdPath: '/ws/notes/reading.md',
      },
    ]

    for (const [idx, tc] of cases.entries()) {
      const { markdown: excerptMd } = formatPdfExcerpt({
        text: 'Quote text',
        pdfPath: tc.pdfPath,
        page: tc.page,
        targetMarkdownPath: tc.mdPath,
        linkLabel: (file, page) => `${file}, p. ${page}`,
      })
      const card = new MarkdownCard(ctx, { path: tc.mdPath, text: excerptMd })
      const host = document.createElement('div')
      document.body.appendChild(host)
      card.mount(host)

      // Click inside the link label on line 3 (`> —— [label](dest)`).
      const linkLabelPos = excerptMd.indexOf('—— [') + 4
      const spy = vi.spyOn(card.view, 'posAtCoords').mockReturnValue(linkLabelPos)
      try {
        card.view.contentDOM.dispatchEvent(
          new MouseEvent('mousedown', {
            button: 0,
            metaKey: true,
            clientX: 10,
            clientY: 10,
            bubbles: true,
            cancelable: true,
          }),
        )
        await vi.waitFor(() => {
          expect(localOpened).toHaveLength(idx + 1)
        })
      } finally {
        spy.mockRestore()
        card.dispose()
        host.remove()
      }
    }

    expect(localOpened).toEqual([
      { path: '/ws/refs/100% pass #1 (50%20draft).pdf', page: 12 },
      { path: '/ws/refs/weird\tctrl\x07#2%v.pdf', page: 4 },
    ])
  })

  it('tracks modifier keydown/keyup and window blur even when the editor is not focused, and cleans up on destroy', () => {
    const host = document.createElement('div')
    const externalBtn = document.createElement('button')
    document.body.append(host, externalBtn)

    const uninstallDispatcher = installDispatcher({
      getTable: () => [],
      getActiveScopes: () => ['global'],
      getContext: () => ({ editor: null, card: null }),
    })

    const doc = 'See [paper.pdf, p. 3](paper.pdf#page=3) here.'
    const linkPos = doc.indexOf('paper.pdf')
    const view = createMarkdownEditor({
      parent: host,
      doc,
      initialMode: 'hybrid',
      initialTable: [],
      onDocChanged: () => {},
      onOpenLink: () => {},
      os: 'mac',
    })
    vi.spyOn(view, 'posAtCoords').mockReturnValue(linkPos)

    try {
      // Focus sits outside the editor (e.g. on a sibling PDF card or toolbar button).
      externalBtn.focus()
      expect(view.hasFocus).toBe(false)

      // Move pointer over link without modifier -> not hovering with modifier.
      view.dom.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 50, clientY: 10, metaKey: false, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)

      // Control on macOS must NOT activate pointer hover.
      externalBtn.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)

      // Press Meta while external element has focus -> window dispatcher notifies plugin -> pointer activates.
      externalBtn.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Meta', metaKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(true)

      // Release Meta on window -> pointer clears.
      externalBtn.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Meta', metaKey: false, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)

      // Activate again with Meta, then blur window -> pointer clears.
      externalBtn.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Meta', metaKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(true)
      window.dispatchEvent(new Event('blur'))
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)

      // Destroy removes window listeners cleanly.
      view.destroy()
      externalBtn.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Meta', metaKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)
    } finally {
      uninstallDispatcher()
      host.remove()
      externalBtn.remove()
    }
  })

  it('MarkdownCard enforces OS-aware Mod modifier for click and hover across mac, windows, and linux', async () => {
    const cases = [
      {
        os: 'mac' as const,
        good: { key: 'Meta', metaKey: true, ctrlKey: false },
        bad: { key: 'Control', metaKey: false, ctrlKey: true },
      },
      {
        os: 'windows' as const,
        good: { key: 'Control', metaKey: false, ctrlKey: true },
        bad: { key: 'Meta', metaKey: true, ctrlKey: false },
      },
      {
        os: 'linux' as const,
        good: { key: 'Control', metaKey: false, ctrlKey: true },
        bad: { key: 'Meta', metaKey: true, ctrlKey: false },
      },
    ]

    for (const tc of cases) {
      const opened: string[] = []
      const ctx: CardContext = {
        platform: {
          ...browserPlatform,
          os: tc.os,
          openExternalUrl: async (url) => {
            opened.push(url)
          },
        },
        notify: () => {},
      }
      const doc = 'Visit [Example](https://example.com/guide) now.'
      const linkPos = doc.indexOf('Example')
      const card = new MarkdownCard(ctx, { path: '/ws/doc.md', text: doc })
      const host = document.createElement('div')
      document.body.appendChild(host)
      card.mount(host)
      vi.spyOn(card.view, 'posAtCoords').mockReturnValue(linkPos)
      vi.spyOn(
        card.view as unknown as {
          posAndSideAtCoords: (coords: { x: number; y: number }) => { pos: number; assoc: -1 | 1 }
        },
        'posAndSideAtCoords',
      ).mockReturnValue({ pos: linkPos, assoc: 1 })

      try {
        // Wrong modifier must neither show hover pointer nor open on click.
        card.view.dom.dispatchEvent(
          new MouseEvent('mousemove', {
            clientX: 40,
            clientY: 10,
            metaKey: tc.bad.metaKey,
            ctrlKey: tc.bad.ctrlKey,
            bubbles: true,
          }),
        )
        expect(card.view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)

        card.view.dom.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: tc.bad.key,
            metaKey: tc.bad.metaKey,
            ctrlKey: tc.bad.ctrlKey,
            bubbles: true,
          }),
        )
        expect(card.view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)

        const badClick = new MouseEvent('mousedown', {
          button: 0,
          metaKey: tc.bad.metaKey,
          ctrlKey: tc.bad.ctrlKey,
          clientX: 40,
          clientY: 10,
          bubbles: true,
          cancelable: true,
        })
        card.view.contentDOM.dispatchEvent(badClick)
        await Promise.resolve()
        expect(opened).toEqual([])

        // Correct platform Mod activates hover pointer and opens on click.
        card.view.dom.dispatchEvent(
          new MouseEvent('mousemove', {
            clientX: 40,
            clientY: 10,
            metaKey: tc.good.metaKey,
            ctrlKey: tc.good.ctrlKey,
            bubbles: true,
          }),
        )
        expect(card.view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(true)

        window.dispatchEvent(
          new KeyboardEvent('keyup', {
            key: tc.good.key,
            metaKey: false,
            ctrlKey: false,
            bubbles: true,
          }),
        )
        expect(card.view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)

        card.view.dom.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: tc.good.key,
            metaKey: tc.good.metaKey,
            ctrlKey: tc.good.ctrlKey,
            bubbles: true,
          }),
        )
        expect(card.view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(true)

        const goodClick = new MouseEvent('mousedown', {
          button: 0,
          metaKey: tc.good.metaKey,
          ctrlKey: tc.good.ctrlKey,
          clientX: 40,
          clientY: 10,
          bubbles: true,
          cancelable: true,
        })
        card.view.contentDOM.dispatchEvent(goodClick)
        expect(goodClick.defaultPrevented).toBe(true)
        await vi.waitFor(() => expect(opened).toEqual(['https://example.com/guide']))
      } finally {
        card.dispose()
        host.remove()
      }
    }
  })

  it('MarkdownCard resolves relative and drive-letter links with Windows semantics when platform.os is windows', async () => {
    const localOpened: Array<{ path: string; page?: number }> = []
    const ctx: CardContext = {
      platform: {
        ...browserPlatform,
        os: 'windows',
      },
      notify: () => {},
      openLink: async (target) => {
        localOpened.push(target)
      },
    }

    const doc = [
      '[rel](../papers/paper.pdf#page=12)',
      '[drive](D:/Archive/manual.pdf#page=5)',
      '[backslash](C:\\Docs\\guide.md)',
    ].join('\n')

    const card = new MarkdownCard(ctx, {
      path: 'C:\\Users\\Alice\\notes\\reading.md',
      text: doc,
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)

    const clickAt = (needle: string) => {
      const pos = doc.indexOf(needle)
      const spy = vi.spyOn(card.view, 'posAtCoords').mockReturnValue(pos)
      try {
        card.view.contentDOM.dispatchEvent(
          new MouseEvent('mousedown', {
            button: 0,
            ctrlKey: true,
            clientX: 10,
            clientY: 10,
            bubbles: true,
            cancelable: true,
          }),
        )
      } finally {
        spy.mockRestore()
      }
    }

    try {
      clickAt('rel')
      await vi.waitFor(() => expect(localOpened).toHaveLength(1))
      clickAt('drive')
      await vi.waitFor(() => expect(localOpened).toHaveLength(2))
      clickAt('backslash')
      await vi.waitFor(() => expect(localOpened).toHaveLength(3))

      expect(localOpened).toEqual([
        { path: 'C:/Users/Alice/papers/paper.pdf', page: 12 },
        { path: 'D:/Archive/manual.pdf', page: 5 },
        { path: 'C:/Docs/guide.md' },
      ])
    } finally {
      card.dispose()
      host.remove()
    }
  })

  it('Cmd+click opens reference link definition in hybrid and source mode, ignores undefined refs, and refreshes after debounce', () => {
    vi.useFakeTimers()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const opened: LinkHit[] = []
    const doc = [
      'Read [Guide][MY  REF] and [Later][late] now.',
      '',
      '[my ref]: https://example.com/ref-guide',
    ].join('\n')
    const refPos = doc.indexOf('Guide')
    const laterPos = doc.indexOf('Later')

    const view = createMarkdownEditor({
      parent: host,
      doc,
      initialMode: 'hybrid',
      initialTable: [],
      onDocChanged: () => {},
      onOpenLink: (hit) => opened.push(hit),
      os: 'mac',
    })

    let mockPos = refPos
    vi.spyOn(view, 'posAtCoords').mockImplementation(() => mockPos)
    vi.spyOn(
      view as unknown as {
        posAndSideAtCoords: (coords: { x: number; y: number }) => { pos: number; assoc: -1 | 1 }
      },
      'posAndSideAtCoords',
    ).mockImplementation(() => ({ pos: mockPos, assoc: 1 }))
    const origGetClientRects = Range.prototype.getClientRects
    if (!origGetClientRects) {
      Range.prototype.getClientRects = () => [] as unknown as DOMRectList
    }

    try {
      // Hovering defined ref link with Cmd enables pointer cursor.
      view.dom.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 50, clientY: 10, metaKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(true)

      // Cmd+click on defined ref link in hybrid mode opens its definition URL.
      const ev1 = new MouseEvent('mousedown', {
        button: 0,
        metaKey: true,
        clientX: 50,
        clientY: 10,
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(ev1)
      expect(ev1.defaultPrevented).toBe(true)
      expect(opened).toEqual([{ rawDest: 'https://example.com/ref-guide', source: 'inline' }])

      // Undefined ref link does not activate hover or open on Cmd+click.
      mockPos = laterPos
      view.dom.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 50, clientY: 10, metaKey: true, bubbles: true }),
      )
      expect(view.contentDOM.classList.contains('wb-link-hover-mod')).toBe(false)
      const ev2 = new MouseEvent('mousedown', {
        button: 0,
        metaKey: true,
        clientX: 50,
        clientY: 10,
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(ev2)
      expect(opened).toHaveLength(1)

      // Works in source mode too.
      toggleMode(view, 'hybrid')
      mockPos = refPos
      const ev3 = new MouseEvent('mousedown', {
        button: 0,
        metaKey: true,
        clientX: 50,
        clientY: 10,
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(ev3)
      expect(ev3.defaultPrevented).toBe(true)
      expect(opened).toHaveLength(2)

      // Add definition for [late]: before debounce expires it still does not open;
      // after debounce expires Cmd+click opens it.
      view.dispatch({
        changes: { from: view.state.doc.length, insert: '\n[LATE]: ../refs/late.pdf#page=4' },
      })
      mockPos = laterPos
      view.contentDOM.dispatchEvent(
        new MouseEvent('mousedown', {
          button: 0,
          metaKey: true,
          clientX: 50,
          clientY: 10,
          bubbles: true,
          cancelable: true,
        }),
      )
      expect(opened).toHaveLength(2)

      vi.advanceTimersByTime(LINK_DEFS_IDLE_MS + 20)
      view.contentDOM.dispatchEvent(
        new MouseEvent('mousedown', {
          button: 0,
          metaKey: true,
          clientX: 50,
          clientY: 10,
          bubbles: true,
          cancelable: true,
        }),
      )
      expect(opened).toEqual([
        { rawDest: 'https://example.com/ref-guide', source: 'inline' },
        { rawDest: 'https://example.com/ref-guide', source: 'inline' },
        { rawDest: '../refs/late.pdf#page=4', source: 'inline' },
      ])
    } finally {
      if (!origGetClientRects) {
        delete (Range.prototype as { getClientRects?: unknown }).getClientRects
      }
      view.destroy()
      host.remove()
      vi.useRealTimers()
    }
  })

  it('MarkdownCard enforces links.ts protocol checks on reference link definitions', async () => {
    const externalOpened: string[] = []
    const localOpened: Array<{ path: string; page?: number }> = []
    const errors: string[] = []
    const ctx: CardContext = {
      platform: {
        ...browserPlatform,
        os: 'mac',
        openExternalUrl: async (url) => {
          externalOpened.push(url)
        },
      },
      notify: (level, msg) => {
        if (level === 'error') errors.push(msg)
      },
      openLink: async (target) => {
        localOpened.push(target)
      },
    }

    const doc = [
      '[Safe][ext] and [Paper][pdf] and [Bad][js]',
      '',
      '[EXT]: https://example.com/safe',
      '[pdf]: ../refs/doc.pdf#page=3',
      '[js]: javascript:alert(1)',
    ].join('\n')

    const card = new MarkdownCard(ctx, { path: '/ws/notes/a.md', text: doc })
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)

    const cmdClick = (needle: string) => {
      const pos = doc.indexOf(needle)
      const spy = vi.spyOn(card.view, 'posAtCoords').mockReturnValue(pos)
      const sideSpy = vi
        .spyOn(
          card.view as unknown as {
            posAndSideAtCoords: (coords: { x: number; y: number }) => { pos: number; assoc: -1 | 1 }
          },
          'posAndSideAtCoords',
        )
        .mockReturnValue({ pos, assoc: 1 })
      try {
        card.view.contentDOM.dispatchEvent(
          new MouseEvent('mousedown', {
            button: 0,
            metaKey: true,
            clientX: 10,
            clientY: 10,
            bubbles: true,
            cancelable: true,
          }),
        )
      } finally {
        spy.mockRestore()
        sideSpy.mockRestore()
      }
    }

    try {
      cmdClick('Safe')
      await vi.waitFor(() => expect(externalOpened).toEqual(['https://example.com/safe']))
      cmdClick('Paper')
      await vi.waitFor(() => expect(localOpened).toEqual([{ path: '/ws/refs/doc.pdf', page: 3 }]))
      // Disallowed scheme (`javascript:`) is silently blocked — never opens external or local.
      cmdClick('Bad')
      await new Promise((r) => setTimeout(r, 20))
      expect(externalOpened).toEqual(['https://example.com/safe'])
      expect(localOpened).toEqual([{ path: '/ws/refs/doc.pdf', page: 3 }])
      expect(errors).toEqual([])
    } finally {
      card.dispose()
      host.remove()
    }
  })

  it('parses .md#heading and #heading targets and detects WikiLink nodes in linkDestAtPos (Issue #177)', async () => {
    const mdHeading = await parseMarkdownLinkTarget('guide.md#Getting%20Started', '/ws/index.md')
    expect(mdHeading).toEqual({
      kind: 'markdown',
      path: '/ws/guide.md',
      heading: 'Getting Started',
    })

    const selfHeading = await parseMarkdownLinkTarget('#section-two', '/ws/index.md')
    expect(selfHeading).toEqual({ kind: 'self-heading', heading: 'section-two' })

    const state = EditorState.create({
      doc: 'See [[guide#Intro|G]] and `[[ignored]]`',
      extensions: [markdown({ extensions: sharedMarkdownExtensions })],
    })
    expect(linkDestAtPos(state, 6)).toEqual({ rawDest: '[[guide#Intro|G]]', source: 'wikilink' })
    expect(linkDestAtPos(state, 30)).toBeNull()
  })

  it('routes Cmd+click on WikiLink: jumps heading, confirms missing note creation, and blocks traversal (Issue #177)', async () => {
    const { setWorkspaceFilesForTest } = await import('../../shell/workspaceFiles')
    const { setUi } = await import('../../shell/uiStore')
    setWorkspaceFilesForTest([{ path: '/ws/guide.md', relPath: 'guide.md', name: 'guide.md' }])
    setUi({ workspaceRoot: '/ws' })

    const opened: { path: string; heading?: string }[] = []
    const created: { path: string; displayName: string; initialTitle: string }[] = []
    const notices: { level: string; msg: string }[] = []

    const host = document.createElement('div')
    document.body.appendChild(host)
    const doc = [
      '# Top',
      '',
      'See [[guide#Arch]] and [[#Target Heading]] and [[Missing Note]] and [[../escape]].',
      '',
      '## Target Heading',
    ].join('\n')
    const card = new MarkdownCard(
      {
        platform: {
          os: 'mac',
          openExternalUrl: vi.fn(async () => {}),
          readTextFile: vi.fn(async () => ''),
          writeTextFile: vi.fn(async () => {}),
          isPathGranted: vi.fn(async () => true),
          saveFileDialog: vi.fn(async () => null),
          localImageUrl: () => null,
          importImage: vi.fn(async () => {
            throw new Error('unused')
          }),
          writeRecovery: vi.fn(async () => {}),
          deleteRecovery: vi.fn(async () => {}),
          listRecovery: vi.fn(async () => []),
          readRecovery: vi.fn(async () => ''),
          exportPdf: vi.fn(async () => {}),
        } as unknown as import('../../platform/types').Platform,
        notify: (level, msg) => notices.push({ level, msg }),
        openLink: async (target) => {
          opened.push({ path: target.path, heading: target.heading })
        },
        createAndOpenLink: async (target) => {
          created.push({
            path: target.path,
            displayName: target.displayName,
            initialTitle: target.initialTitle,
          })
          return true
        },
      },
      { path: '/ws/index.md', text: doc, initialMode: 'hybrid' },
    )
    card.mount(host)

    const cmdClick = (substr: string) => {
      const pos = doc.indexOf(substr) + 2
      const spy = vi.spyOn(card.view, 'posAtCoords').mockReturnValue(pos)
      try {
        card.view.contentDOM.dispatchEvent(
          new MouseEvent('mousedown', {
            button: 0,
            metaKey: true,
            clientX: 10,
            clientY: 10,
            bubbles: true,
            cancelable: true,
          }),
        )
      } finally {
        spy.mockRestore()
      }
    }

    try {
      cmdClick('[[guide#Arch]]')
      await vi.waitFor(() => expect(opened).toEqual([{ path: '/ws/guide.md', heading: 'Arch' }]))

      cmdClick('[[#Target Heading]]')
      await vi.waitFor(() => {
        const lineNum = card.view.state.doc.lineAt(card.view.state.selection.main.head).number
        expect(lineNum).toBe(5)
      })

      cmdClick('[[Missing Note]]')
      await vi.waitFor(() =>
        expect(created).toEqual([
          {
            path: '/ws/Missing Note.md',
            displayName: 'Missing Note.md',
            initialTitle: 'Missing Note',
          },
        ]),
      )

      cmdClick('[[../escape]]')
      await vi.waitFor(() => expect(notices.some((n) => n.level === 'error')).toBe(true))
      expect(created).toHaveLength(1)
    } finally {
      setWorkspaceFilesForTest([])
      setUi({ workspaceRoot: null })
      card.dispose()
      host.remove()
    }
  })
})
