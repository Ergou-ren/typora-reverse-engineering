import { EditorState } from '@codemirror/state'
import { describe, it, expect, afterEach } from 'vitest'
import { overrideLocale, resetLocaleForTests } from './index'
import { welcomeDocument } from './welcome'

describe('first launch document', () => {
  afterEach(resetLocaleForTests)
  it.each([
    ['zh', '欢迎使用 Pica', '新建 Markdown 文档', '打开文件夹', '实时预览', '源码', '分屏'],
    ['en', 'Welcome to Pica', 'new Markdown document', 'Open Folder', 'Hybrid', 'Source', 'Split'],
  ])('opens editable %s instructions only once', (lang, ...terms) => {
    overrideLocale(lang)
    const text = welcomeDocument()
    for (const term of [...terms, '- [ ]', '- [x]', '**']) expect(text).toContain(term)
    expect(text).not.toMatch(/skeleton/i)
    const doc = EditorState.create({ doc: text }).update({ changes: { from: 0, insert: '笔记' } })
      .state.doc
    overrideLocale(lang === 'en' ? 'zh' : 'en')
    expect(welcomeDocument()).not.toBe(text)
    expect(doc.toString()).toBe('笔记' + text)
  })
})
