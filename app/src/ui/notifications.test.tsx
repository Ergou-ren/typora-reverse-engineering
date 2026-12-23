// @vitest-environment jsdom
// Unit tests for Issue #70: unified 4-level notifications (info/success/warning/error),
// screen-reader ARIA roles (status vs alert), error persistence until manual dismiss,
// unified in-app ConfirmDialog (macOS button order + dispatcher key interceptor),
// and external-change notice banner button order.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { initCommandsSync } from '../commands'
import { registerKeyInterceptor } from '../commands/dispatcher'
import { setLocale, resetLocaleForTests } from '../i18n'
import {
  clearNotifications,
  getUi,
  notify,
  openConfirmDialog,
  resolveConfirmDialog,
  setUi,
} from '../shell/uiStore'
import { WorkspaceController } from '../shell/workspaceController'
import type { Platform } from '../platform/types'
import type { CardManager } from '../shell/cardManager'
import { ToastStack } from './ToastStack'
import { ConfirmDialog } from './ConfirmDialog'
import { createConfirmDialogKeyInterceptor } from './confirmDialogKeys'

describe('unified 4-level notifications (Issue #70)', () => {
  let root: Root | null = null
  let host: HTMLDivElement

  beforeEach(() => {
    vi.useFakeTimers()
    resetLocaleForTests()
    setLocale('zh')
    clearNotifications()
    resolveConfirmDialog(false)
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    clearNotifications()
    resolveConfirmDialog(false)
    host.remove()
    vi.useRealTimers()
  })

  it('auto-dismisses info/success/warning with role="status" and persists error with role="alert" until closed', () => {
    act(() => {
      root = createRoot(host)
      root.render(<ToastStack />)
    })

    act(() => {
      notify('info', '普通提示')
      notify('success', '导出成功')
      notify('warning', '有 2 张图片未能粘贴')
      notify('error', '保存失败：磁盘已满')
    })

    const items = host.querySelectorAll<HTMLElement>('.wb-toast-item')
    expect(items).toHaveLength(4)

    expect(items[0].getAttribute('role')).toBe('status')
    expect(items[0].getAttribute('aria-live')).toBe('polite')
    expect(items[0].dataset.notifyLevel).toBe('info')

    expect(items[1].getAttribute('role')).toBe('status')
    expect(items[1].dataset.notifyLevel).toBe('success')

    expect(items[2].getAttribute('role')).toBe('status')
    expect(items[2].dataset.notifyLevel).toBe('warning')

    expect(items[3].getAttribute('role')).toBe('alert')
    expect(items[3].getAttribute('aria-live')).toBe('assertive')
    expect(items[3].dataset.notifyLevel).toBe('error')

    // After 3500ms: info & success dismiss; warning & error remain.
    act(() => {
      vi.advanceTimersByTime(3500)
    })
    expect(getUi().notifications.map((n) => n.level)).toEqual(['warning', 'error'])

    // After 5000ms total: warning dismisses; error still persists even after 60s.
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(getUi().notifications.map((n) => n.level)).toEqual(['error'])
    const remaining = host.querySelectorAll<HTMLElement>('.wb-toast-item')
    expect(remaining).toHaveLength(1)
    expect(remaining[0].getAttribute('role')).toBe('alert')

    // Clicking the close button dismisses the persistent error.
    const closeBtn = remaining[0].querySelector<HTMLButtonElement>('.wb-toast-close')
    expect(closeBtn).not.toBeNull()
    expect(closeBtn?.getAttribute('aria-label')).toBe('关闭提示')
    act(() => {
      closeBtn!.click()
    })
    expect(getUi().notifications).toHaveLength(0)
    expect(host.querySelector('.wb-toast-stack')).toBeNull()
  })

  it('caps visible stack at 4 and prefers evicting non-error items before errors', () => {
    notify('error', 'E1')
    notify('info', 'I1')
    notify('success', 'S1')
    notify('warning', 'W1')
    notify('info', 'I2')

    const msgs = getUi().notifications.map((n) => n.message)
    expect(msgs).toHaveLength(4)
    expect(msgs).toContain('E1')
    expect(msgs).not.toContain('I1')
    expect(msgs[msgs.length - 1]).toBe('I2')
  })
})

describe('unified in-app ConfirmDialog (Issue #70)', () => {
  let root: Root | null = null
  let host: HTMLDivElement

  beforeEach(() => {
    resetLocaleForTests()
    setLocale('zh')
    resolveConfirmDialog(false)
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    resolveConfirmDialog(false)
    host.remove()
  })

  it('renders accessible dialog in macOS button order (Cancel left, Confirm right) and resolves user choice', async () => {
    act(() => {
      root = createRoot(host)
      root.render(<ConfirmDialog />)
    })

    let resultPromise!: Promise<boolean>
    act(() => {
      resultPromise = openConfirmDialog({
        title: '确认覆盖？',
        message: '这将丢弃未保存修改。',
        confirmLabel: '确认覆盖',
        tone: 'danger',
      })
    })

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    expect(dialog?.dataset.dialogTone).toBe('danger')

    const buttons = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.wb-dialog-actions button'),
    )
    expect(buttons).toHaveLength(2)
    expect(buttons[0].dataset.dialogAction).toBe('cancel')
    expect(buttons[0].textContent).toBe('取消')
    expect(buttons[1].dataset.dialogAction).toBe('confirm')
    expect(buttons[1].textContent).toBe('确认覆盖')
    expect(buttons[1].classList.contains('wb-btn-danger')).toBe(true)

    // Danger dialogs default focus to Cancel to avoid accidental Enter confirmation.
    expect(document.activeElement).toBe(buttons[0])

    act(() => {
      buttons[1].click()
    })
    await expect(resultPromise).resolves.toBe(true)
    expect(host.querySelector('[role="dialog"]')).toBeNull()
  })

  it('handles Escape (cancel) and Enter (confirm) via command dispatcher interceptor', async () => {
    const uninstall = initCommandsSync(() => ({ editor: null, card: null }))
    const unregister = registerKeyInterceptor(createConfirmDialogKeyInterceptor())
    try {
      act(() => {
        root = createRoot(host)
        root.render(<ConfirmDialog />)
      })

      let p1!: Promise<boolean>
      act(() => {
        p1 = openConfirmDialog({
          title: '导出确认',
          message: '是否立即导出？',
          tone: 'default',
        })
      })
      const confirmBtn = host.querySelector<HTMLButtonElement>('[data-dialog-action="confirm"]')
      expect(document.activeElement).toBe(confirmBtn)

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      })
      await expect(p1).resolves.toBe(false)

      let p2!: Promise<boolean>
      act(() => {
        p2 = openConfirmDialog({
          title: '继续操作',
          message: '按回车确认。',
          tone: 'default',
        })
      })
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
      })
      await expect(p2).resolves.toBe(true)
    } finally {
      unregister()
      uninstall()
    }
  })

  it('asks for danger confirmation before noticeReload discards dirty edits', async () => {
    const readTextFile = vi.fn(async () => '# Disk version\n')
    const notifySpy = vi.fn()
    const load = vi.fn()
    const locate = vi.fn()
    const fakeCard = {
      kind: 'markdown' as const,
      path: () => '/tmp/doc.md',
      dirtyExact: () => true,
      load,
      locate,
      view: {
        state: {
          doc: {
            lines: 1,
            lineAt: () => ({ number: 1 }),
            line: () => ({ from: 0 }),
          },
          selection: { main: { head: 0 } },
        },
        dispatch: vi.fn(),
      },
    }
    const platform = {
      os: 'macos',
      listDir: vi.fn(async () => []),
      onFsChanged: vi.fn(() => () => {}),
      readTextFile,
    } as unknown as Platform
    const manager = {
      cards: [fakeCard],
      onChange: vi.fn(() => () => {}),
      onCardEvent: vi.fn(() => () => {}),
      byId: vi.fn(() => fakeCard),
      cardId: vi.fn(() => 'c1'),
    } as unknown as CardManager

    const ctrl = new WorkspaceController({
      platform,
      manager,
      notify: notifySpy,
      fileExtensions: () => ['md'],
    })

    try {
      act(() => {
        root = createRoot(host)
        root.render(<ConfirmDialog />)
        setUi({ notice: { kind: 'changed', cardId: 'c1' } })
      })

      // First attempt: user cancels -> file is NOT reloaded and notice remains.
      let cancelFlow!: Promise<void>
      act(() => {
        cancelFlow = ctrl.noticeReload()
      })
      expect(getUi().confirmDialog?.tone).toBe('danger')
      act(() => {
        host.querySelector<HTMLButtonElement>('[data-dialog-action="cancel"]')!.click()
      })
      await cancelFlow
      expect(readTextFile).not.toHaveBeenCalled()
      expect(getUi().notice?.cardId).toBe('c1')

      // Second attempt: user confirms -> file reloads and posts a success notification.
      let confirmFlow!: Promise<void>
      act(() => {
        confirmFlow = ctrl.noticeReload()
      })
      act(() => {
        host.querySelector<HTMLButtonElement>('[data-dialog-action="confirm"]')!.click()
      })
      await confirmFlow
      expect(readTextFile).toHaveBeenCalledWith('/tmp/doc.md')
      expect(load).toHaveBeenCalledWith('# Disk version\n', '/tmp/doc.md')
      expect(notifySpy).toHaveBeenCalledWith('success', '已从磁盘重新加载')
      expect(getUi().notice).toBeNull()
    } finally {
      setUi({ notice: null })
      ctrl.dispose()
    }
  })

  it('renders warningBanner callout in danger ConfirmDialog and focuses Cancel by default (ADR 0018, Issue #196)', async () => {
    act(() => {
      root = createRoot(host)
      root.render(<ConfirmDialog />)
    })

    let pending!: Promise<boolean>
    act(() => {
      pending = openConfirmDialog({
        title: '粘贴多行代码到远端 SSH「prod-web」？',
        warningBanner: '目标：远端 SSH — prod-web',
        message: '请核对目标主机',
        codePreview: 'cd /srv/app\nrm -rf tmp',
        confirmLabel: '粘贴到远端 SSH',
        tone: 'danger',
      })
    })

    const banner = host.querySelector<HTMLElement>('[data-dialog-warning-banner="true"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('目标：远端 SSH — prod-web')
    expect(host.querySelector('.wb-dialog-code-preview')?.textContent).toContain('cd /srv/app')
    const cancelBtn = host.querySelector<HTMLButtonElement>('[data-dialog-action="cancel"]')!
    expect(document.activeElement).toBe(cancelBtn)

    act(() => {
      cancelBtn.click()
    })
    expect(await pending).toBe(false)
  })
})
