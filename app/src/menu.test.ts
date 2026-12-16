// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { buildMenuSpec, menuAcceleratorKeyForCommand, syncFocusModeMenuChecked } from './menu'
import { setUi } from './shell/uiStore'
import { registerCommand } from './commands/registry'
import {
  initCommandsSync,
  normalizeKey,
  registerModule,
  toAccelerator,
  type BindingTable,
} from './commands'
import { platform } from './platform'
import { markdownCommands } from './modules/markdown/commands'
import { setLocale, resetLocaleForTests } from './i18n'

beforeEach(() => {
  resetLocaleForTests()
  setUi({ focusMode: false })
  registerCommand({
    id: 'file.save',
    title: 'Save',
    titleKey: 'cmd.file.save',
    scope: 'global',
    run: () => true,
  })
})

afterEach(() => {
  setUi({ focusMode: false })
})

function findItemByTitle(title: string) {
  const spec = buildMenuSpec()
  for (const sub of spec.submenus) {
    for (const item of sub.items) {
      if (item.kind === 'command' && item.title === title) return item
    }
  }
  return null
}

function findItemById(spec: ReturnType<typeof buildMenuSpec>, id: string) {
  for (const sub of spec.submenus) {
    for (const item of sub.items) {
      if (item.kind === 'command' && item.id === id) return item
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
    expect(findItemByTitle('保存')).not.toBeNull()
  })

  it('submenu + command titles are English in en', () => {
    setLocale('en')
    const spec = buildMenuSpec()
    const titles = spec.submenus.map((s) => s.title)
    expect(titles).toContain('File')
    expect(titles).toContain('Edit')
    expect(findItemByTitle('Save')).not.toBeNull()
  })

  it('predefined items carry localized titles', () => {
    setLocale('zh')
    const spec = buildMenuSpec()
    const edit = spec.submenus.find((s) => s.title === '编辑')
    const copy = edit?.items.find((i) => i.kind === 'predefined' && i.name === 'copy')
    expect(copy && 'title' in copy ? copy.title : null).toBe('拷贝')
  })
})

describe('scope-aware menu accelerators', () => {
  const table: BindingTable = [
    { key: 'Meta-s', command: 'file.save', scope: 'global', source: 'core' },
    { key: 'Shift-Meta-s', command: 'file.saveAs', scope: 'global', source: 'core' },
    { key: 'Meta-z', command: 'editor.undo', scope: 'module:markdown', source: 'module' },
    { key: 'Shift-Meta-s', command: 'pdf.annotationSave', scope: 'card:pdf', source: 'user' },
  ]

  it('keeps global accelerators in global and markdown scopes, suppresses when overridden by card:pdf', () => {
    expect(menuAcceleratorKeyForCommand(table, 'file.saveAs', ['global'])).toBe('Shift-Meta-s')
    expect(
      menuAcceleratorKeyForCommand(table, 'file.saveAs', [
        'card:markdown',
        'module:markdown',
        'global',
      ]),
    ).toBe('Shift-Meta-s')
    expect(
      menuAcceleratorKeyForCommand(table, 'file.saveAs', ['card:pdf', 'module:pdf', 'global']),
    ).toBeNull()

    // Non-conflicting global binding stays active in every scope.
    expect(menuAcceleratorKeyForCommand(table, 'file.save', ['global'])).toBe('Meta-s')
    expect(
      menuAcceleratorKeyForCommand(table, 'file.save', [
        'card:markdown',
        'module:markdown',
        'global',
      ]),
    ).toBe('Meta-s')
    expect(
      menuAcceleratorKeyForCommand(table, 'file.save', ['card:pdf', 'module:pdf', 'global']),
    ).toBe('Meta-s')

    // Scoped menu command keeps accelerator in its active scope and drops it outside.
    expect(
      menuAcceleratorKeyForCommand(table, 'editor.undo', [
        'card:markdown',
        'module:markdown',
        'global',
      ]),
    ).toBe('Meta-z')
    expect(
      menuAcceleratorKeyForCommand(table, 'editor.undo', ['card:pdf', 'module:pdf', 'global']),
    ).toBeNull()

    // Unbound command yields null.
    expect(menuAcceleratorKeyForCommand(table, 'file.unknown', ['global'])).toBeNull()
  })

  it('omits file.saveAs accelerator in buildMenuSpec under PDF scopes when overridden, keeps it in Markdown and global', () => {
    registerCommand({
      id: 'file.saveAs',
      title: 'Save As…',
      titleKey: 'cmd.file.saveAs',
      scope: 'global',
      run: () => true,
    })
    registerModule(
      [
        {
          id: 'pdf.annotationSave',
          title: 'PDF: Save Annotation',
          scope: 'card:pdf',
          run: () => true,
        },
      ],
      [{ key: 'Mod-Shift-s', command: 'pdf.annotationSave', scope: 'card:pdf' }],
    )
    const uninstall = initCommandsSync(() => ({ editor: null, card: null }))
    try {
      const saveAcc = toAccelerator(normalizeKey('Mod-s', platform.os))
      const saveAsAcc = toAccelerator(normalizeKey('Mod-Shift-s', platform.os))
      expect(saveAcc).not.toBeNull()
      expect(saveAsAcc).not.toBeNull()

      const pdfSpec = buildMenuSpec(['card:pdf', 'module:pdf', 'global'])
      expect(findItemById(pdfSpec, 'file.saveAs')?.accelerator).toBeNull()
      expect(findItemById(pdfSpec, 'file.save')?.accelerator).toBe(saveAcc)

      const mdSpec = buildMenuSpec(['card:markdown', 'module:markdown', 'global'])
      expect(findItemById(mdSpec, 'file.saveAs')?.accelerator).toBe(saveAsAcc)
      expect(findItemById(mdSpec, 'file.save')?.accelerator).toBe(saveAcc)

      const globalSpec = buildMenuSpec(['global'])
      expect(findItemById(globalSpec, 'file.saveAs')?.accelerator).toBe(saveAsAcc)
    } finally {
      uninstall()
    }
  })
})

describe('format menu (ADR 0012 §2.2)', () => {
  it('lists 高亮 / 上标 / 下标 with their default accelerators', () => {
    const md = markdownCommands({ getMode: () => 'hybrid', onToggleMode: () => {} })
    registerModule(md.commands, md.bindings)
    const uninstall = initCommandsSync(() => ({ editor: null, card: null }))
    try {
      setLocale('zh')
      const spec = buildMenuSpec(['card:markdown', 'module:markdown', 'global'])
      const format = spec.submenus.find((s) => s.title === '格式')
      expect(format).toBeDefined()
      expect(format?.items.map((i) => (i.kind === 'command' ? i.id : i.kind))).toEqual([
        'editor.toggleHighlight',
        'editor.toggleSuperscript',
        'editor.toggleSubscript',
      ])
      expect(findItemByTitle('高亮')).not.toBeNull()
      expect(findItemByTitle('上标')).not.toBeNull()
      expect(findItemByTitle('下标')).not.toBeNull()
      for (const id of [
        'editor.toggleHighlight',
        'editor.toggleSuperscript',
        'editor.toggleSubscript',
      ]) {
        expect(findItemById(spec, id)?.accelerator).not.toBeNull()
      }

      setLocale('en')
      expect(findItemByTitle('Highlight')).not.toBeNull()
      expect(findItemByTitle('Superscript')).not.toBeNull()
      expect(findItemByTitle('Subscript')).not.toBeNull()
    } finally {
      uninstall()
    }
  })

  it('places app.checkForUpdates in the app submenu without a hardcoded accelerator (ADR 0014)', () => {
    registerCommand({
      id: 'app.checkForUpdates',
      title: 'Check for Updates…',
      titleKey: 'cmd.app.checkForUpdates',
      scope: 'global',
      run: () => true,
    })
    setLocale('zh')
    const zhSpec = buildMenuSpec(['global'])
    const zhItem = findItemById(zhSpec, 'app.checkForUpdates')
    expect(zhItem?.title).toBe('检查更新…')
    expect(zhItem?.accelerator).toBeNull()

    setLocale('en')
    const enSpec = buildMenuSpec(['global'])
    const enItem = findItemById(enSpec, 'app.checkForUpdates')
    expect(enItem?.title).toBe('Check for Updates…')
    expect(enItem?.accelerator).toBeNull()
  })
})

describe('focus mode menu checkmark state (Issue #63)', () => {
  it('reflects uiStore.focusMode in buildMenuSpec checked flag and omits checked on regular items', () => {
    setUi({ focusMode: false })
    const offSpec = buildMenuSpec(['global'])
    expect(findItemById(offSpec, 'view.focusMode')?.checked).toBe(false)
    expect(findItemById(offSpec, 'view.toggleSidebar')?.checked).toBeUndefined()

    setUi({ focusMode: true })
    const onSpec = buildMenuSpec(['global'])
    expect(findItemById(onSpec, 'view.focusMode')?.checked).toBe(true)
    expect(findItemById(onSpec, 'view.toggleSidebar')?.checked).toBeUndefined()
  })

  it('syncFocusModeMenuChecked updates only when focusMode changes and stops on unsubscribe', () => {
    setUi({ focusMode: false, sidebarOpen: true, toast: null })
    const setMenuItemChecked = vi.fn(async () => {})
    const unsub = syncFocusModeMenuChecked({ setMenuItemChecked })
    try {
      // Unrelated UI updates must not touch the native menu.
      setUi({ toast: 'hello' })
      setUi({ sidebarOpen: false })
      setUi({ treeVersion: 1 })
      expect(setMenuItemChecked).not.toHaveBeenCalled()

      // Entering and exiting focus mode syncs exact boolean state.
      setUi({ focusMode: true })
      expect(setMenuItemChecked).toHaveBeenCalledTimes(1)
      expect(setMenuItemChecked).toHaveBeenNthCalledWith(1, 'view.focusMode', true)

      // Unrelated updates while in focus mode stay silent.
      setUi({ toast: 'still in focus mode' })
      expect(setMenuItemChecked).toHaveBeenCalledTimes(1)

      setUi({ focusMode: false })
      expect(setMenuItemChecked).toHaveBeenCalledTimes(2)
      expect(setMenuItemChecked).toHaveBeenNthCalledWith(2, 'view.focusMode', false)
    } finally {
      unsub()
    }

    // No further calls after unsubscribe.
    setUi({ focusMode: true })
    expect(setMenuItemChecked).toHaveBeenCalledTimes(2)
  })
})
