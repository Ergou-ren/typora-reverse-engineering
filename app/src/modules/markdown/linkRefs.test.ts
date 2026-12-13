// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import { sharedMarkdownExtensions } from './parserConfig'
import {
  LINK_DEFS_IDLE_MS,
  collectLinkDefinitions,
  linkDefinitionsField,
  linkDefinitionsPlugin,
  linkRefMapsEqual,
  normalizeLinkLabel,
  parseLinkOrImageNode,
} from './linkRefs'
import { hybridModeView } from './hybridView'
import { docPathField } from './docState'
import { fullyParsed } from './testSupport'

function stateFor(doc: string): EditorState {
  const s = EditorState.create({
    doc,
    extensions: [markdown({ extensions: sharedMarkdownExtensions }), linkDefinitionsField],
  })
  return fullyParsed(s)
}

describe('normalizeLinkLabel (CommonMark §4.7)', () => {
  it('folds case, trims, and collapses internal whitespace', () => {
    expect(normalizeLinkLabel('  My\t\n  Link  ')).toBe('my link')
    expect(normalizeLinkLabel('UPPER')).toBe('upper')
    expect(normalizeLinkLabel('Straße')).toBe('strasse')
    expect(normalizeLinkLabel('STRAẞE')).toBe('strasse')
    expect(normalizeLinkLabel('   ')).toBe('')
  })
})

describe('collectLinkDefinitions', () => {
  it('collects definitions before and after references, normalizing labels', () => {
    const doc = [
      'See [text][MY   ID] and ![alt][Pic].',
      '',
      '[my id]: https://example.com "Example"',
      '[PIC]: <assets/my image.png>',
    ].join('\n')
    const state = stateFor(doc)
    const defs = collectLinkDefinitions(syntaxTree(state), state.doc)
    expect(defs.get('my id')).toEqual({ rawDest: 'https://example.com', title: 'Example' })
    expect(defs.get('pic')).toEqual({ rawDest: '<assets/my image.png>', title: null })
  })

  it('first definition wins on duplicate labels (CommonMark §4.7)', () => {
    const doc = ['[a]: https://first.example', '[A]: https://second.example'].join('\n')
    const state = stateFor(doc)
    const defs = collectLinkDefinitions(syntaxTree(state), state.doc)
    expect(defs.get('a')).toEqual({ rawDest: 'https://first.example', title: null })
  })

  it('collects multi-line definitions and definitions inside blockquotes and lists', () => {
    const doc = [
      '[multi]:',
      '  https://multi.example',
      '  "Title"',
      '',
      '> [quoted]: https://quoted.example',
      '',
      '- [listed]: https://listed.example',
    ].join('\n')
    const state = stateFor(doc)
    const defs = collectLinkDefinitions(syntaxTree(state), state.doc)
    expect(defs.get('multi')).toEqual({ rawDest: 'https://multi.example', title: 'Title' })
    expect(defs.get('quoted')).toEqual({ rawDest: 'https://quoted.example', title: null })
    expect(defs.get('listed')).toEqual({ rawDest: 'https://listed.example', title: null })
  })

  it('ignores code blocks and footnote definitions', () => {
    const doc = [
      '```md',
      '[code]: https://not-a-def.example',
      '```',
      '',
      '    [indented]: https://not-a-def.example',
      '',
      '[^fn]: https://footnote.example',
      '',
      '[real]: https://real.example',
    ].join('\n')
    const state = stateFor(doc)
    const defs = collectLinkDefinitions(syntaxTree(state), state.doc)
    expect(defs.size).toBe(1)
    expect(defs.get('real')).toEqual({ rawDest: 'https://real.example', title: null })
  })
})

describe('parseLinkOrImageNode', () => {
  it('distinguishes inline, full ref, collapsed ref, and shortcut ref forms', () => {
    const doc = '[a](u) [b]() [c][id] [d][] [e] ![f](i.png) ![g][img] ![h][] ![k]'
    const state = stateFor(doc)
    const kinds: Array<{ name: string; kind: string; val: string | null }> = []
    syntaxTree(state).iterate({
      enter(node) {
        if (node.name === 'Link' || node.name === 'Image') {
          const parsed = parseLinkOrImageNode(node.node, state.doc)
          expect(parsed).not.toBeNull()
          kinds.push({
            name: node.name,
            kind: parsed!.kind,
            val: parsed!.kind === 'inline' ? parsed!.rawDest : parsed!.normalizedLabel,
          })
          return false
        }
      },
    })
    expect(kinds).toEqual([
      { name: 'Link', kind: 'inline', val: 'u' },
      { name: 'Link', kind: 'inline', val: null },
      { name: 'Link', kind: 'ref', val: 'id' },
      { name: 'Link', kind: 'ref', val: 'd' },
      { name: 'Link', kind: 'ref', val: 'e' },
      { name: 'Image', kind: 'inline', val: 'i.png' },
      { name: 'Image', kind: 'ref', val: 'img' },
      { name: 'Image', kind: 'ref', val: 'h' },
      { name: 'Image', kind: 'ref', val: 'k' },
    ])
  })
})

describe('linkRefMapsEqual', () => {
  it('compares maps by keys, rawDest, and title', () => {
    const a = new Map([['x', { rawDest: 'https://a.com', title: 't' }]])
    const b = new Map([['x', { rawDest: 'https://a.com', title: 't' }]])
    const c = new Map([['x', { rawDest: 'https://b.com', title: 't' }]])
    const d = new Map([['x', { rawDest: 'https://a.com', title: null }]])
    expect(linkRefMapsEqual(a, b)).toBe(true)
    expect(linkRefMapsEqual(a, c)).toBe(false)
    expect(linkRefMapsEqual(a, d)).toBe(false)
  })
})

describe('linkDefinitionsPlugin (debounced cache)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('populates initial definitions synchronously, defers edits until idle, and skips no-op dispatches', () => {
    vi.useFakeTimers()
    const host = document.createElement('div')
    document.body.appendChild(host)
    let updateCount = 0
    const view = new EditorView({
      state: EditorState.create({
        doc: 'See [site][s]\n\n[s]: https://init.example',
        extensions: [
          markdown({ extensions: sharedMarkdownExtensions }),
          linkDefinitionsPlugin,
          EditorView.updateListener.of(() => {
            updateCount++
          }),
        ],
      }),
      parent: host,
    })

    try {
      // Initial definitions are available immediately on creation.
      expect(view.state.field(linkDefinitionsField).get('s')).toEqual({
        rawDest: 'https://init.example',
        title: null,
      })

      // Typing a new definition does NOT update the cached field immediately.
      view.dispatch({
        changes: { from: view.state.doc.length, insert: '\n[next]: https://next.example' },
      })
      expect(view.state.field(linkDefinitionsField).has('next')).toBe(false)

      // Halfway through debounce: still cached old value.
      vi.advanceTimersByTime(LINK_DEFS_IDLE_MS - 50)
      expect(view.state.field(linkDefinitionsField).has('next')).toBe(false)

      // Once idle expires, the new definition appears.
      vi.advanceTimersByTime(60)
      expect(view.state.field(linkDefinitionsField).get('next')).toEqual({
        rawDest: 'https://next.example',
        title: null,
      })

      // Editing ordinary prose does not dispatch a redundant effect once idle.
      updateCount = 0
      view.dispatch({ changes: { from: 0, insert: 'Hello ' } })
      expect(updateCount).toBe(1)
      vi.advanceTimersByTime(LINK_DEFS_IDLE_MS + 50)
      expect(updateCount).toBe(1)

      // Deleting a definition removes it after debounce.
      const idx = view.state.doc.toString().indexOf('\n[next]:')
      view.dispatch({ changes: { from: idx, to: view.state.doc.length } })
      expect(view.state.field(linkDefinitionsField).has('next')).toBe(true)
      vi.advanceTimersByTime(LINK_DEFS_IDLE_MS + 10)
      expect(view.state.field(linkDefinitionsField).has('next')).toBe(false)
    } finally {
      view.destroy()
      host.remove()
    }
  })

  it('defers dispatch during IME composition and cleans up timers on destroy', () => {
    vi.useFakeTimers()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView({
      state: EditorState.create({
        doc: '[a][ref]',
        extensions: [markdown({ extensions: sharedMarkdownExtensions }), linkDefinitionsPlugin],
      }),
      parent: host,
    })

    try {
      const composingSpy = vi.spyOn(view, 'composing', 'get').mockReturnValue(true)
      view.dispatch({
        changes: { from: view.state.doc.length, insert: '\n\n[ref]: https://ime.example' },
      })
      vi.advanceTimersByTime(LINK_DEFS_IDLE_MS + 50)
      // Must NOT have dispatched while composing.
      expect(view.state.field(linkDefinitionsField).has('ref')).toBe(false)

      // Composition ends -> next debounce tick updates the cache.
      composingSpy.mockReturnValue(false)
      vi.advanceTimersByTime(LINK_DEFS_IDLE_MS + 50)
      expect(view.state.field(linkDefinitionsField).get('ref')?.rawDest).toBe('https://ime.example')

      // Schedule another edit and destroy before the timer fires — must not throw.
      view.dispatch({
        changes: { from: view.state.doc.length, insert: '\n[after]: https://after.example' },
      })
      view.destroy()
      expect(() => vi.advanceTimersByTime(LINK_DEFS_IDLE_MS * 2)).not.toThrow()
    } finally {
      host.remove()
    }
  })

  it('rebuilds hybrid decorations without error for ref links, ref images, and image-inside-ref-link', () => {
    vi.useFakeTimers()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const doc = [
      'intro',
      '',
      '[![alt][img]][site]',
      '',
      '[ref][later]',
      '',
      '[img]: https://example.com/a.png',
      '[site]: https://example.com',
    ].join('\n')
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [
          docPathField,
          markdown({ extensions: sharedMarkdownExtensions }),
          linkDefinitionsPlugin,
          hybridModeView(),
        ],
      }),
      parent: host,
    })

    try {
      // Initially `[ref][later]` is undefined -> plain text, no wb-link on it,
      // while definition lines get wb-link-def and image inside link renders without crashing.
      expect(view.contentDOM.querySelectorAll('.wb-link-def').length).toBe(2)
      expect(view.contentDOM.querySelectorAll('.wb-link-plain').length).toBeGreaterThanOrEqual(1)
      expect(view.contentDOM.querySelector('img.wb-image')).not.toBeNull()

      // Add definition for [later] and wait for debounce: plain link becomes wb-link.
      view.dispatch({
        changes: { from: view.state.doc.length, insert: '\n[LATER]: https://later.example' },
      })
      vi.advanceTimersByTime(LINK_DEFS_IDLE_MS + 20)
      expect(view.contentDOM.querySelectorAll('.wb-link-def').length).toBe(3)
      expect(view.contentDOM.querySelectorAll('.wb-link-plain').length).toBe(0)
    } finally {
      view.destroy()
      host.remove()
    }
  })
})
