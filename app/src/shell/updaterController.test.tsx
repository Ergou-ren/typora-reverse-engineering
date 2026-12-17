// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { t, setLocale, resetLocaleForTests } from '../i18n'
import type { UpdateInfo, UpdateProgressEvent } from '../platform/types'
import { Sidebar } from './Sidebar'
import { getUpdaterState, resetUpdaterState, setUpdaterState } from './updaterStore'
import {
  UpdaterController,
  summarizeReleaseNotes,
  type UpdaterControllerDeps,
} from './updaterController'
import { registerShellCommands } from './shellCommands'
import { getCommand } from '../commands/registry'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'

const SAMPLE_UPDATE: UpdateInfo = {
  currentVersion: '0.1.0',
  version: '0.5.0',
  body: '## Highlights\n- Faster inline HTML\n- OTA auto-updater',
  date: '2026-12-14T08:00:00Z',
}

function makeDeps(overrides: Partial<UpdaterControllerDeps['platform']> = {}) {
  let progressCb: ((p: UpdateProgressEvent) => void) | null = null
  const toasts: string[] = []
  let proceedRestart = true
  const prepareForRestart = vi.fn(async () => proceedRestart)
  const platform: UpdaterControllerDeps['platform'] = {
    kind: 'tauri',
    updaterCheck: vi.fn(async () => null),
    updaterDownload: vi.fn(async () => {}),
    updaterInstallAndRestart: vi.fn(async () => {}),
    onUpdaterProgress: vi.fn((cb) => {
      progressCb = cb
      return () => {
        progressCb = null
      }
    }),
    ...overrides,
  }
  const controller = new UpdaterController({
    platform,
    prepareForRestart,
    notify: (_level, msg) => toasts.push(msg),
    t,
  })
  return {
    controller,
    platform,
    prepareForRestart,
    toasts,
    setProceedRestart: (val: boolean) => {
      proceedRestart = val
    },
    emitProgress: (p: UpdateProgressEvent) => progressCb?.(p),
  }
}

beforeEach(() => {
  resetUpdaterState()
  resetLocaleForTests()
  setLocale('zh')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('summarizeReleaseNotes', () => {
  it('strips markdown heading/bullet prefixes and truncates long lines', () => {
    expect(summarizeReleaseNotes(null)).toBeNull()
    expect(summarizeReleaseNotes('  \n\n  ')).toBeNull()
    expect(summarizeReleaseNotes('## Highlights\n- detail')).toBe('Highlights')
    expect(summarizeReleaseNotes('- Fixed crash')).toBe('Fixed crash')
    expect(summarizeReleaseNotes('a'.repeat(100), 10)).toBe(`${'a'.repeat(9)}…`)
  })
})

describe('UpdaterController', () => {
  it('delays startup background check, detects updates silently, and ignores network errors', async () => {
    vi.useFakeTimers()
    const { controller, platform, toasts } = makeDeps({
      updaterCheck: vi.fn(async () => SAMPLE_UPDATE),
    })

    controller.scheduleStartupCheck(3000)
    expect(platform.updaterCheck).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2999)
    expect(platform.updaterCheck).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(platform.updaterCheck).toHaveBeenCalledTimes(1)
    expect(getUpdaterState()).toEqual({ status: 'available', info: SAMPLE_UPDATE })
    expect(toasts).toEqual([])
    controller.dispose()

    // Background failure must stay silent (no error state, no toast).
    resetUpdaterState()
    const failing = makeDeps({
      updaterCheck: vi.fn(async () => {
        throw new Error('offline')
      }),
    })
    await failing.controller.checkForUpdates({ manual: false })
    expect(getUpdaterState()).toEqual({ status: 'idle' })
    expect(failing.toasts).toEqual([])
  })

  it('skips scheduled startup checks in browser fallback mode', async () => {
    vi.useFakeTimers()
    const { controller, platform } = makeDeps({ kind: 'browser' })
    controller.scheduleStartupCheck(100)
    await vi.advanceTimersByTimeAsync(500)
    expect(platform.updaterCheck).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('shows clear feedback on manual check (up to date, available, and check error + retry)', async () => {
    const upToDate = makeDeps({ updaterCheck: vi.fn(async () => null) })
    await upToDate.controller.checkForUpdates({ manual: true })
    expect(getUpdaterState()).toEqual({ status: 'idle' })
    expect(upToDate.toasts).toEqual(['当前已是最新版本'])

    const found = makeDeps({ updaterCheck: vi.fn(async () => SAMPLE_UPDATE) })
    await found.controller.checkForUpdates({ manual: true })
    expect(getUpdaterState()).toEqual({ status: 'available', info: SAMPLE_UPDATE })
    expect(found.toasts[0]).toContain('0.5.0')
    expect(found.toasts[0]).toContain('Highlights')

    resetUpdaterState()
    let failCount = 0
    const checkErr = makeDeps({
      updaterCheck: vi.fn(async () => {
        if (failCount++ === 0) throw new Error('network timeout')
        return SAMPLE_UPDATE
      }),
    })
    await checkErr.controller.checkForUpdates({ manual: true })
    expect(getUpdaterState()).toEqual({
      status: 'error',
      info: null,
      phase: 'check',
      message: 'network timeout',
    })
    expect(checkErr.toasts[0]).toContain('network timeout')

    // Clicking retry button when check failed re-runs manual check.
    await checkErr.controller.triggerButtonAction()
    expect(getUpdaterState()).toEqual({ status: 'available', info: SAMPLE_UPDATE })
  })

  it('tracks download progress, protects unsaved docs before restart, and reuses downloaded bytes', async () => {
    let resolveDownload!: () => void
    const downloadPromise = new Promise<void>((r) => {
      resolveDownload = r
    })
    const { controller, platform, prepareForRestart, toasts, setProceedRestart, emitProgress } =
      makeDeps({
        updaterCheck: vi.fn(async () => SAMPLE_UPDATE),
        updaterDownload: vi.fn(() => downloadPromise),
      })

    await controller.checkForUpdates({ manual: false })
    expect(getUpdaterState().status).toBe('available')

    // Cancel restart when user has unsaved documents.
    setProceedRestart(false)
    const run = controller.triggerButtonAction()
    expect(getUpdaterState()).toEqual({
      status: 'downloading',
      info: SAMPLE_UPDATE,
      downloaded: 0,
      total: null,
      percent: null,
    })

    emitProgress({ downloaded: 512, total: 1024, percent: 50 })
    expect(getUpdaterState()).toEqual({
      status: 'downloading',
      info: SAMPLE_UPDATE,
      downloaded: 512,
      total: 1024,
      percent: 50,
    })

    resolveDownload()
    await run

    expect(prepareForRestart).toHaveBeenCalledTimes(1)
    expect(platform.updaterInstallAndRestart).not.toHaveBeenCalled()
    expect(getUpdaterState()).toEqual({ status: 'ready', info: SAMPLE_UPDATE })
    expect(toasts.some((m) => m.includes('0.5.0'))).toBe(true)

    // Next click goes straight to install+restart without downloading again.
    setProceedRestart(true)
    await controller.triggerButtonAction()
    expect(platform.updaterDownload).toHaveBeenCalledTimes(1)
    expect(prepareForRestart).toHaveBeenCalledTimes(2)
    expect(platform.updaterInstallAndRestart).toHaveBeenCalledTimes(1)
    expect(getUpdaterState()).toEqual({ status: 'installing', info: SAMPLE_UPDATE })
  })

  it('handles signature/download failure without installing and retries on next click', async () => {
    let attempt = 0
    const { controller, platform, prepareForRestart, toasts } = makeDeps({
      updaterCheck: vi.fn(async () => SAMPLE_UPDATE),
      updaterDownload: vi.fn(async () => {
        if (attempt++ === 0) throw new Error('invalid signature')
      }),
    })

    await controller.checkForUpdates({ manual: false })
    await controller.triggerButtonAction()

    expect(getUpdaterState()).toEqual({
      status: 'error',
      info: SAMPLE_UPDATE,
      phase: 'download',
      message: 'invalid signature',
    })
    expect(prepareForRestart).not.toHaveBeenCalled()
    expect(platform.updaterInstallAndRestart).not.toHaveBeenCalled()
    expect(toasts[0]).toContain('invalid signature')

    // Clicking retry button retries download and finishes install.
    await controller.triggerButtonAction()
    expect(platform.updaterDownload).toHaveBeenCalledTimes(2)
    expect(prepareForRestart).toHaveBeenCalledTimes(1)
    expect(platform.updaterInstallAndRestart).toHaveBeenCalledTimes(1)
  })
})

describe('Sidebar bottom-left update button', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    container.remove()
  })

  function renderSidebar(onUpdateAction = vi.fn()) {
    const fakeController = {} as WorkspaceController
    const fakeManager = {
      onChange: () => () => {},
      onCardEvent: () => () => {},
      focused: null,
      cards: [],
      openUntitled: vi.fn(),
    } as unknown as CardManager
    root = createRoot(container)
    act(() => {
      root!.render(
        <Sidebar
          controller={fakeController}
          manager={fakeManager}
          onUpdateAction={onUpdateAction}
        />,
      )
    })
    return { onUpdateAction }
  }

  it('hides the button when idle/checking and shows download, progress, and retry states', () => {
    const { onUpdateAction } = renderSidebar()
    expect(container.querySelector('.wb-update-btn')).toBeNull()

    act(() => setUpdaterState({ status: 'checking', manual: true }))
    expect(container.querySelector('.wb-update-btn')).toBeNull()

    act(() => setUpdaterState({ status: 'available', info: SAMPLE_UPDATE }))
    const availBtn = container.querySelector<HTMLButtonElement>('.wb-update-btn')
    expect(availBtn).not.toBeNull()
    expect(availBtn!.classList.contains('wb-update-available')).toBe(true)
    expect(availBtn!.title).toContain('0.5.0')
    expect(availBtn!.disabled).toBe(false)
    expect(container.querySelector('.wb-update-badge')).not.toBeNull()

    act(() => availBtn!.click())
    expect(onUpdateAction).toHaveBeenCalledTimes(1)

    act(() =>
      setUpdaterState({
        status: 'downloading',
        info: SAMPLE_UPDATE,
        downloaded: 40,
        total: 100,
        percent: 40,
      }),
    )
    const dlBtn = container.querySelector<HTMLButtonElement>('.wb-update-btn')
    expect(dlBtn!.disabled).toBe(true)
    expect(container.querySelector('.wb-update-pct')?.textContent).toBe('40%')

    act(() =>
      setUpdaterState({
        status: 'error',
        info: SAMPLE_UPDATE,
        phase: 'download',
        message: 'checksum failed',
      }),
    )
    const retryBtn = container.querySelector<HTMLButtonElement>('.wb-update-btn')
    expect(retryBtn!.classList.contains('wb-update-error')).toBe(true)
    expect(retryBtn!.disabled).toBe(false)
    expect(retryBtn!.title).toContain('checksum failed')

    act(() => retryBtn!.click())
    expect(onUpdateAction).toHaveBeenCalledTimes(2)
  })
})

describe('app.checkForUpdates command registration', () => {
  it('registers as a global palette command invoking the injected hook', () => {
    const checkForUpdates = vi.fn()
    registerShellCommands({
      manager: () => ({ focused: null }) as unknown as CardManager,
      notify: () => {},
      checkForUpdates,
    })
    const cmd = getCommand('app.checkForUpdates')
    expect(cmd).toBeDefined()
    expect(cmd?.scope).toBe('global')
    expect(cmd?.palette).toBe(true)
    cmd?.run({ editor: null, card: null })
    expect(checkForUpdates).toHaveBeenCalledTimes(1)
  })
})
