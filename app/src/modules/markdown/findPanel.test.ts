// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { EditorView } from '@codemirror/view'
import { search } from '@codemirror/search'
import { createSearchPanel, findCommands, markdownFindCapability } from './find'

const views: EditorView[] = []
function editor() {
  const view = new EditorView({
    parent: document.body,
    doc: '缓存和段落',
    extensions: [search({ createPanel: createSearchPanel })],
  })
  views.push(view)
  return view
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
})

function type(input: HTMLInputElement, text: string) {
  input.focus()
  input.value = text
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function tab(from: HTMLElement, to: HTMLElement, shiftKey = false) {
  from.focus()
  from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true }))
  expect(document.activeElement).toBe(to)
}

it('keeps both modes, values and Tab order local when editing two documents', () => {
  const a = editor()
  const b = editor()
  const replace = findCommands().commands.find((c) => c.id === 'find.replace')!
  replace.run({ editor: a, card: null })
  const [findA, replaceA] = a.dom.querySelectorAll<HTMLInputElement>('.wb-search-input')
  type(findA, '段落')
  type(replaceA, '小节')
  markdownFindCapability(b).open()
  const [findB, replaceB] = b.dom.querySelectorAll<HTMLInputElement>('.wb-search-input')
  type(findB, '缓存')

  a.focus()
  a.dispatch({ selection: { anchor: 2 } })
  b.dispatch({ changes: { from: 0, insert: '新' } })
  expect(replaceA.parentElement!.style.display).not.toBe('none')
  expect(replaceB.parentElement!.style.display).toBe('none')
  expect([findA.value, replaceA.value, findB.value]).toEqual(['段落', '小节', '缓存'])
  const [one, all] = a.dom.querySelectorAll<HTMLButtonElement>('.wb-search-action')
  tab(findA, replaceA)
  tab(replaceA, one)
  tab(one, all)
  tab(all, findA)
  tab(findA, all, true)
  tab(findB, findB)
  tab(findB, findB, true)

  b.focus()
  replace.run({ editor: b, card: null })
  expect(document.activeElement).toBe(findB)
  expect(replaceB.parentElement!.style.display).not.toBe('none')
  type(replaceB, '缓存区')
  markdownFindCapability(a).open()
  expect(document.activeElement).toBe(findA)
  expect(replaceA.parentElement!.style.display).toBe('none')
  tab(findA, findA)
  tab(findB, replaceB)
  replace.run({ editor: a, card: null })
  expect(replaceA.value).toBe('小节')
  expect(replaceB.value).toBe('缓存区')
  all.click()
  expect(a.state.doc.toString()).toBe('缓存和小节')
  expect(b.state.doc.toString()).toBe('新缓存和段落')
})
