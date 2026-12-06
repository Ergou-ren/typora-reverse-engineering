import { describe, it, expect, beforeEach } from 'vitest'
import { buildMenuSpec } from './menu'
import { registerCommand } from './commands/registry'
import { setLocale, resetLocaleForTests } from './i18n'

beforeEach(() => {
  resetLocaleForTests()
  registerCommand({
    id: 'file.save',
    title: 'Save',
    titleKey: 'cmd.file.save',
    scope: 'global',
    run: () => true,
  })
})

function findItem(title: string) {
  const spec = buildMenuSpec()
  for (const sub of spec.submenus) {
    for (const item of sub.items) {
      if (item.kind === 'command' && item.title === title) return item
    }
  }
  return null
}

describe('buildMenuSpec locales', () => {
  it('submenu + command titles are Chinese in zh', () => {
    setLocale('zh')
    const spec = buildMenuSpec()
    const titles = spec.submenus.map((s) => s.title)
    expect(titles).toContain('文件')
    expect(titles).toContain('编辑')
    expect(titles).toContain('表格')
    expect(findItem('保存')).not.toBeNull()
  })

  it('submenu + command titles are English in en', () => {
    setLocale('en')
    const spec = buildMenuSpec()
    const titles = spec.submenus.map((s) => s.title)
    expect(titles).toContain('File')
    expect(titles).toContain('Edit')
    expect(findItem('Save')).not.toBeNull()
  })

  it('predefined items carry localized titles', () => {
    setLocale('zh')
    const spec = buildMenuSpec()
    const edit = spec.submenus.find((s) => s.title === '编辑')
    const copy = edit?.items.find((i) => i.kind === 'predefined' && i.name === 'copy')
    expect(copy && 'title' in copy ? copy.title : null).toBe('拷贝')
  })
})
