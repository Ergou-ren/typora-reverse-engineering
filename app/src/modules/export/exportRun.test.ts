// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { afterEach, expect, it, vi } from 'vitest'
import { platform } from '../../platform'
import { setWorkspaceFilesForTest } from '../../shell/workspaceFiles'
import { exportToHtml } from './exportRun'

afterEach(() => {
  setWorkspaceFilesForTest([])
  vi.restoreAllMocks()
})

function workspace(names = ['A.md', 'B.md']) {
  setWorkspaceFilesForTest(names.map((name) => ({ name, path: '/ws/' + name, relPath: name })))
  vi.spyOn(platform, 'saveExportDialog').mockImplementation(async (name) => '/ws/' + name)
  const write = vi.spyOn(platform, 'writeTextFile').mockResolvedValue()
  async function exportDoc(name: string, doc: string) {
    const view = new EditorView({ doc })
    try {
      const outcome = await exportToHtml(view, '/ws/' + name + '.md', 'html')
      expect(outcome.ok).toBe(true)
      const [path, html] = write.mock.lastCall!
      expect(path).toBe('/ws/' + name + '.html')
      return new DOMParser().parseFromString(html, 'text/html')
    } finally {
      view.destroy()
    }
  }

  return exportDoc
}

it('exports linkable ATX and Setext headings even when only other documents link to them', async () => {
  const exportDoc = workspace()
  const a = await exportDoc('A', '[[B#部署|查看部署]] [[B#Quick Start]] [[Missing|未发布]]')
  expect(a.querySelector('.wb-wikilink-unresolved')?.textContent).toBe('未发布')
  const links = [...a.querySelectorAll('a.wb-wikilink')]
  expect(links).toHaveLength(2)
  for (const self of ['', '[[#部署]] [[#Quick Start]]']) {
    const b = await exportDoc('B', '# 手册\n\n## 部署\n\nQuick Start\n---\n\n## 部署\n\n' + self)
    const local = [...b.querySelectorAll('a.wb-wikilink')]
    expect(local).toHaveLength(self ? 2 : 0)
    for (const [index, link] of [...links, ...local].entries()) {
      const [file, fragment] = link.getAttribute('href')!.split('#')
      expect(file).toBe(index < 2 ? 'B.html' : '')
      const id = decodeURIComponent(fragment)
      expect(b.querySelectorAll(`[id="${id}"]`)).toHaveLength(1)
      expect(b.getElementById(id)?.textContent).toBe(index % 2 ? 'Quick Start' : '部署')
    }
    expect(b.title).toBe('手册')
  }
})

it('keeps sanitized heading targets distinct from DOM names, footnotes and other titles', async () => {
  const exportDoc = workspace()
  const headings = ['Title', 'Images', 'Links', 'Quick Start', 'fn-1', 'fnref-1', 'C#', 'C++']
  const links = (file: string) => headings.map((title) => `[[${file}#${title}]]`).join(' ')
  const a = await exportDoc('A', links('B'))
  const b = await exportDoc(
    'B',
    [
      ...headings.map((title) => (title === 'Quick Start' ? 'Quick\nStart\n---' : '## ' + title)),
      links(''),
      '正文[^1]',
      '[^1]: 脚注',
      '<script>bad()</script>',
    ].join('\n\n'),
  )
  expect(b.querySelector('script')).toBeNull()
  const ids = [...b.querySelectorAll('[id]')].map((el) => el.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(b.getElementById('fn-1')?.tagName).toBe('LI')
  expect(b.getElementById('fnref-1')?.tagName).toBe('A')
  for (const source of [a, b]) {
    const anchors = source.querySelectorAll<HTMLAnchorElement>('a.wb-wikilink')
    expect(anchors).toHaveLength(headings.length)
    expect(
      [...anchors].map((link) => {
        const target = b.getElementById(decodeURIComponent(link.hash.slice(1)))
        return target?.textContent?.replace(/\s+/g, ' ')
      }),
    ).toEqual(headings)
  }
})

it('escapes literal file path characters before appending an encoded heading fragment', async () => {
  const exportDoc = workspace(['A.md', 'B%20&amp;.md'])
  const a = await exportDoc('A', '[[B%20&amp;#部署]]')
  const url = new URL(
    a.querySelector('a.wb-wikilink')!.getAttribute('href')!,
    'https://example.org/',
  )
  expect(decodeURIComponent(url.pathname)).toBe('/B%20&amp;.html')
  expect(decodeURIComponent(url.hash.slice(1))).toBe('部署')
})

it('preserves plain Markdown fragment links alongside local and cross-page wiki links', async () => {
  const exportDoc = workspace()
  const a = await exportDoc('A', '[[B#Install]]')
  const b = await exportDoc('B', '[Install](#install) [[#Install]]\n\n## Install')
  expect(a.querySelector('a')?.getAttribute('href')).toBe('B.html#install')
  expect([...b.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
    '#install',
    '#install',
  ])
  expect(b.getElementById('install')?.textContent).toBe('Install')
})
