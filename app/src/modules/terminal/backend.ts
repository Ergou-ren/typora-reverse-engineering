// Terminal PTY backend adapter (ADR 0010 §2.3, Issue #161 / #162).
// Bridges `TerminalCard` to the strictly typed `Platform.terminal*` methods
// (business code never imports `@tauri-apps/*` directly) while keeping
// `TerminalCard` injectable with in-memory fakes for deterministic unit tests.
import type {
  Platform,
  SshTargetInput,
  TerminalColorScheme,
  TerminalOutputEvent as PlatformTerminalOutputEvent,
  TerminalSessionKind,
} from '../../platform/types'

export type TerminalOutputEvent =
  | { type: 'data'; data: Uint8Array | string }
  | { type: 'exit'; exitCode: number | null; signal?: string | null }

export interface TerminalSpawnOptions {
  cwd?: string
  cols: number
  rows: number
  colorScheme?: TerminalColorScheme
}

export interface SshTerminalSpawnOptions {
  target: SshTargetInput
  cols: number
  rows: number
  colorScheme?: TerminalColorScheme
}

export interface TerminalSessionInfo {
  sessionId: string
  sessionKind?: TerminalSessionKind
  sshTarget?: string
  title: string
  cwd: string
  shell: string
}

export interface TerminalAttachResult {
  buffer: Uint8Array | string
  exited: boolean
  exitCode: number | null
}

export interface TerminalForegroundStatus {
  hasForegroundProcess: boolean
  processName?: string | null
}

export type TerminalOutputListener = (event: TerminalOutputEvent) => void

export interface TerminalBackend {
  spawn(opts: TerminalSpawnOptions, onEvent: TerminalOutputListener): Promise<TerminalSessionInfo>
  spawnSsh?(
    opts: SshTerminalSpawnOptions,
    onEvent: TerminalOutputListener,
  ): Promise<TerminalSessionInfo>
  attach(sessionId: string, onEvent: TerminalOutputListener): Promise<TerminalAttachResult>
  write(sessionId: string, data: string): Promise<void>
  resize(sessionId: string, cols: number, rows: number): Promise<void>
  hasForegroundProcess(sessionId: string): Promise<TerminalForegroundStatus>
  kill(sessionId: string): Promise<void>
}

function adaptPlatformOutput(
  onEvent: TerminalOutputListener,
): (ev: PlatformTerminalOutputEvent) => void {
  return (ev) => {
    if (ev.kind === 'data') {
      onEvent({ type: 'data', data: ev.data })
      return
    }
    onEvent({ type: 'exit', exitCode: ev.exitCode })
  }
}

/**
 * Adapts the injected `Platform` (`tauriPlatform` or `browserPlatform`) into a
 * `TerminalBackend`, mapping `#161`'s `Channel` output & `attach` snapshot types.
 */
export function createPlatformTerminalBackend(platform: Platform): TerminalBackend {
  return {
    spawn: async (opts, onEvent) => {
      const info = await platform.terminalSpawn(
        {
          cwd: opts.cwd ?? null,
          cols: opts.cols,
          rows: opts.rows,
          colorScheme: opts.colorScheme ?? null,
        },
        adaptPlatformOutput(onEvent),
      )
      return {
        sessionId: info.sessionId,
        sessionKind: info.sessionKind,
        sshTarget: info.sshTarget,
        title: info.title,
        cwd: info.cwd,
        shell: info.shell,
      }
    },
    spawnSsh: async (opts, onEvent) => {
      const info = await platform.terminalSpawnSsh(
        {
          target: opts.target,
          cols: opts.cols,
          rows: opts.rows,
          colorScheme: opts.colorScheme ?? null,
        },
        adaptPlatformOutput(onEvent),
      )
      return {
        sessionId: info.sessionId,
        sessionKind: info.sessionKind,
        sshTarget: info.sshTarget,
        title: info.title,
        cwd: info.cwd,
        shell: info.shell,
      }
    },
    attach: async (sessionId, onEvent) => {
      const res = await platform.terminalAttach(sessionId, adaptPlatformOutput(onEvent))
      return {
        buffer: res.snapshot,
        exited: !res.running,
        exitCode: res.exitCode,
      }
    },
    write: (sessionId, data) => platform.terminalWrite(sessionId, data),
    resize: (sessionId, cols, rows) => platform.terminalResize(sessionId, cols, rows),
    hasForegroundProcess: async (sessionId) => {
      const info = await platform.terminalHasForegroundProcess(sessionId)
      return {
        hasForegroundProcess: info.hasForegroundProcess,
        processName: info.processName ?? null,
      }
    },
    kill: (sessionId) => platform.terminalKill(sessionId),
  }
}
