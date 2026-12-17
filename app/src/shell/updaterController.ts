// Coordinates OTA update checking, downloading, unsaved-document protection,
// and installation/restart (ADR 0014). Purely depends on injected Platform +
// callbacks so all state transitions are testable without Tauri.
import type { Key } from '../i18n'
import type { Platform, UpdateInfo } from '../platform/types'
import type { NotifyFn } from './uiStore'
import { getUpdaterState, setUpdaterState, type UpdaterState } from './updaterStore'

export const STARTUP_CHECK_DELAY_MS = 3000

export interface UpdaterControllerDeps {
  platform: Pick<
    Platform,
    'kind' | 'updaterCheck' | 'updaterDownload' | 'updaterInstallAndRestart' | 'onUpdaterProgress'
  >
  /** Prompts for unsaved changes and flushes recovery/session state; returns
   * false if the user cancelled so no forced restart happens. */
  prepareForRestart: () => Promise<boolean>
  notify: NotifyFn
  t: (key: Key, vars?: Record<string, string | number>) => string
}

/** Extracts a concise single-line summary from release notes for tooltips/toasts. */
export function summarizeReleaseNotes(body: string | null, maxLen = 80): string | null {
  if (!body) return null
  const first = body
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#+\s*/, '')
        .replace(/^[-*]\s+/, '')
        .trim(),
    )
    .find((line) => line.length > 0)
  if (!first) return null
  return first.length > maxLen ? `${first.slice(0, maxLen - 1)}…` : first
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function infoFromState(s: UpdaterState): UpdateInfo | null {
  return 'info' in s ? s.info : null
}

export class UpdaterController {
  private startupTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(private readonly deps: UpdaterControllerDeps) {}

  scheduleStartupCheck(delayMs = STARTUP_CHECK_DELAY_MS): void {
    if (this.disposed || this.deps.platform.kind !== 'tauri') return
    if (this.startupTimer) clearTimeout(this.startupTimer)
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      if (this.disposed) return
      void this.checkForUpdates({ manual: false })
    }, delayMs)
  }

  dispose(): void {
    this.disposed = true
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
  }

  async checkForUpdates(opts: { manual?: boolean } = {}): Promise<UpdateInfo | null> {
    const manual = Boolean(opts.manual)
    const prev = getUpdaterState()
    if (
      prev.status === 'checking' ||
      prev.status === 'downloading' ||
      prev.status === 'installing'
    ) {
      return infoFromState(prev)
    }

    if (manual) {
      setUpdaterState({ status: 'checking', manual: true })
    }

    try {
      const info = await this.deps.platform.updaterCheck()
      if (this.disposed) return null
      if (info) {
        // Keep ready state if the exact same version was already downloaded
        // and the user merely deferred restarting.
        if (prev.status === 'ready' && prev.info.version === info.version) {
          setUpdaterState(prev)
        } else {
          setUpdaterState({ status: 'available', info })
        }
        if (manual) {
          const summary = summarizeReleaseNotes(info.body)
          this.deps.notify(
            'info',
            summary
              ? this.deps.t('updater.availableWithNotes', {
                  version: info.version,
                  notes: summary,
                })
              : this.deps.t('updater.available', { version: info.version }),
            5000,
          )
        }
        return info
      }

      setUpdaterState({ status: 'idle' })
      if (manual) {
        this.deps.notify('success', this.deps.t('updater.upToDate'), 4000)
      }
      return null
    } catch (err) {
      if (this.disposed) return null
      const message = errorMessage(err)
      if (manual) {
        setUpdaterState({
          status: 'error',
          info: infoFromState(prev),
          phase: 'check',
          message,
        })
        this.deps.notify('error', this.deps.t('updater.checkFailed', { error: message }))
      } else {
        // Background checks must fail silently so offline/transient errors
        // never disturb writing (ADR 0014 §2.4).
        setUpdaterState(prev)
      }
      return null
    }
  }

  async triggerButtonAction(): Promise<void> {
    const current = getUpdaterState()
    if (
      current.status === 'checking' ||
      current.status === 'downloading' ||
      current.status === 'installing' ||
      current.status === 'idle'
    ) {
      return
    }
    if (current.status === 'error' && !current.info) {
      await this.checkForUpdates({ manual: true })
      return
    }
    if (current.status === 'ready') {
      await this.confirmAndInstall(current.info)
      return
    }
    if (current.info) {
      await this.downloadAndInstall(current.info)
    }
  }

  private async downloadAndInstall(info: UpdateInfo): Promise<void> {
    setUpdaterState({
      status: 'downloading',
      info,
      downloaded: 0,
      total: null,
      percent: null,
    })

    const unsubscribe = this.deps.platform.onUpdaterProgress((progress) => {
      if (this.disposed) return
      const live = getUpdaterState()
      if (live.status !== 'downloading') return
      setUpdaterState({
        status: 'downloading',
        info: live.info,
        downloaded: progress.downloaded,
        total: progress.total,
        percent: progress.percent,
      })
    })

    try {
      await this.deps.platform.updaterDownload()
    } catch (err) {
      if (this.disposed) return
      const message = errorMessage(err)
      setUpdaterState({
        status: 'error',
        info,
        phase: 'download',
        message,
      })
      this.deps.notify('error', this.deps.t('updater.downloadFailed', { error: message }))
      return
    } finally {
      unsubscribe()
    }

    if (this.disposed) return
    setUpdaterState({ status: 'ready', info })
    await this.confirmAndInstall(info)
  }

  private async confirmAndInstall(info: UpdateInfo): Promise<void> {
    let proceed = false
    try {
      proceed = await this.deps.prepareForRestart()
    } catch (err) {
      if (this.disposed) return
      const message = errorMessage(err)
      setUpdaterState({
        status: 'error',
        info,
        phase: 'install',
        message,
      })
      this.deps.notify('error', this.deps.t('updater.installFailed', { error: message }))
      return
    }

    if (this.disposed) return
    if (!proceed) {
      // User cancelled on an unsaved document: keep `ready` so the next click
      // restarts without re-downloading.
      setUpdaterState({ status: 'ready', info })
      this.deps.notify(
        'info',
        this.deps.t('updater.restartDeferred', { version: info.version }),
        4000,
      )
      return
    }

    setUpdaterState({ status: 'installing', info })
    try {
      await this.deps.platform.updaterInstallAndRestart()
    } catch (err) {
      if (this.disposed) return
      const message = errorMessage(err)
      setUpdaterState({
        status: 'error',
        info,
        phase: 'install',
        message,
      })
      this.deps.notify('error', this.deps.t('updater.installFailed', { error: message }))
    }
  }
}
