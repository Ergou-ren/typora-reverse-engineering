// Unit tests for CM6 Wikilink autocomplete (`[[` file & `#` heading completion,
// disambiguation insertion, and non-duplicating `]]` closing) (Issue #177).
// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { CompletionContext } from '@codemirror/autocomplete'
import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { sharedMarkdownExtensions } from './parserConfig'
import { docPathField } from './docState'
import {
  applyWikiLinkInsert,
  createWikiLinkCompletionSource,
  detectWikiLinkTrigger,
} from './wikilinkComplete'
import type { WorkspaceFile } from '../../shell/workspaceFiles'

const FILES: WorkspaceFile[] = [
  { path: '/ws/intro.md', relPath: 'intro.md', name: 'intro.md' },
  { path: '/ws/docs/intro.md', relPath: 'docs/intro.md', name: 'intro.md' },
  { path: '/ws/notes/系统架构.md', relPath: 'notes/系统架构.md', name: '系统架构.md' },
  { path: '/ws/notes/roadmap.md', relPath: 'notes/roadmap.md', name: 'roadmap.md' },
  { path: '/ws/assets/pic.png', relPath: 'assets/pic.png', name: 'pic.png' },
]

function makeState(doc: string, docPath: string | null = '/ws/notes/roadmap.md'): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      docPathField.init(() => docPath),
      markdown({ extensions: sharedMarkdownExtensions }),
    ],
  })
}

describe('detectWikiLinkTrigger', () => {
  it('detects file and heading triggers and ignores embeds, aliases, and closed links', () => {
    expect(detectWikiLinkTrigger('See [[ro', 0, 8)).toEqual({
      kind: 'file',
      from: 6,
      query: 'ro',
      targetBeforeHash: '',
    })
    expect(detectWikiLinkTrigger('See [[#Int', 0, 10)).toEqual({
      kind: 'heading',
      from: 7,
      query: 'Int',
      targetBeforeHash: '',
    })
    expect(detectWikiLinkTrigger('See [[roadmap#Sec', 0, 17)).toEqual({
      kind: 'heading',
      from: 14,
      query: 'Sec',
      targetBeforeHash: 'roadmap',
    })
    expect(detectWikiLinkTrigger('![[embed', 0, 8)).toBeNull()
    expect(detectWikiLinkTrigger('[[done]] ', 0, 9)).toBeNull()
    expect(detectWikiLinkTrigger('[[note|alias', 0, 12)).toBeNull()
  })
})

describe('createWikiLinkCompletionSource & applyWikiLinkInsert (Issue #177)', () => {
  it('lists Markdown files on [[, disambiguates duplicate names with shortest unique path, and skips non-Markdown', async () => {
    const source = createWikiLinkCompletionSource({
      getFiles: () => FILES,
      getWorkspaceRoot: () => '/ws',
      getOs: () => 'mac',
    })

    const state = makeState('Link to [[in]]')
    // Cursor right after `[[in` (before auto-closed `]]`)
    const ctx = new CompletionContext(state, 12, false)
    const res = await source(ctx)
    expect(res).not.toBeNull()
    expect(res!.from).toBe(10)
    expect(res!.options.map((o) => [o.label, o.detail])).toEqual([
      ['intro', 'intro.md'],
      ['intro', 'docs/intro.md'],
    ])

    // Applying the colliding `docs/intro.md` option inserts `docs/intro` and does NOT duplicate `]]`!
    const host = document.createElement('div')
    const view = new EditorView({ state, parent: host })
    const opt = res!.options[1]
    expect(typeof opt.apply).toBe('function')
    if (typeof opt.apply === 'function') {
      opt.apply(view, opt, res!.from, 12)
    }
    expect(view.state.doc.toString()).toBe('Link to [[docs/intro]]')
    expect(view.state.selection.main.head).toBe('Link to [[docs/intro]]'.length)
    view.destroy()
  })

  it('supports Chinese substring filtering and skips code/math blocks', async () => {
    const source = createWikiLinkCompletionSource({
      getFiles: () => FILES,
      getWorkspaceRoot: () => '/ws',
      getOs: () => 'mac',
    })

    const zhState = makeState('参考 [[架构')
    const zhRes = await source(new CompletionContext(zhState, zhState.doc.length, false))
    expect(zhRes?.options.map((o) => o.label)).toEqual(['系统架构'])

    const codeState = makeState('`[[ro`')
    expect(await source(new CompletionContext(codeState, 5, false))).toBeNull()
  })

  it('completes same-file [[# headings and cross-file [[note# headings via async provider', async () => {
    const loadHeadings = vi.fn(async () => [
      { title: 'Overview', level: 1 as const, line: 1, slug: 'overview' },
      { title: '安全边界', level: 2 as const, line: 5, slug: '安全边界' },
    ])
    const source = createWikiLinkCompletionSource({
      getFiles: () => FILES,
      getWorkspaceRoot: () => '/ws',
      getOs: () => 'mac',
      loadHeadings,
    })

    const selfState = makeState('# Intro\n\n## Details\n\nSee [[#de')
    const selfRes = await source(new CompletionContext(selfState, selfState.doc.length, false))
    expect(selfRes?.options.map((o) => o.label)).toEqual(['Details'])

    const crossState = makeState('See [[系统架构#安全')
    const crossRes = await source(new CompletionContext(crossState, crossState.doc.length, false))
    expect(loadHeadings).toHaveBeenCalledWith('/ws/notes/系统架构.md')
    expect(crossRes?.options.map((o) => o.label)).toEqual(['安全边界'])
  })

  it('applyWikiLinkInsert never creates duplicate ]]]] across 0, 1, or 2 trailing brackets', () => {
    for (const [initial, from, to, expected] of [
      ['[[ro', 2, 4, '[[roadmap]]'],
      ['[[ro]', 2, 4, '[[roadmap]]'],
      ['[[ro]]', 2, 4, '[[roadmap]]'],
    ] as const) {
      const view = new EditorView({ state: makeState(initial) })
      applyWikiLinkInsert(view, from, to, 'roadmap')
      expect(view.state.doc.toString()).toBe(expected)
      expect(view.state.selection.main.head).toBe(expected.length)
      view.destroy()
    }
  })
})
