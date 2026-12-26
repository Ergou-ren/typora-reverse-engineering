// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import PreferencesApp from './PreferencesApp'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const read = (path: string) =>
  readFileSync(resolve(__dirname, '../..', path), 'utf8').replace(/\r\n/g, '\n')

it('presents the locked elkjs source, unabridged license and Mermaid notices offline', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () => root.render(createElement(PreferencesApp)))
  const text = container.querySelector('.prefs-notices pre')?.textContent
  act(() => root.unmount())
  expect(text).toBeDefined()
  expect(text).toBe(read('THIRD_PARTY_NOTICES.txt'))
  const { packages } = JSON.parse(read('package-lock.json'))
  const elk = packages['node_modules/elkjs']
  expect(text).toContain(`elkjs ${elk.version}`)
  expect(text).toContain(elk.resolved)
  expect(text).toContain(`https://github.com/kieler/elkjs/archive/refs/tags/${elk.version}.tar.gz`)
  expect(text).toContain(read('node_modules/elkjs/LICENSE.md'))
  expect(text).toContain(read('node_modules/mermaid/LICENSE'))
  expect(text).toContain(read('node_modules/mermaid/THIRD_PARTY_NOTICES'))
})
