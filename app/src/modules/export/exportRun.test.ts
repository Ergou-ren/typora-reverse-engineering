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

it('exports linkable ATX and Setext headings even when only other documents link to them', async () => {
  setWorkspaceFilesForTest(
    ['A.md', 'B.md'].map((name) => ({ name, path: '/ws/' + name, relPath: name })),
  )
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
