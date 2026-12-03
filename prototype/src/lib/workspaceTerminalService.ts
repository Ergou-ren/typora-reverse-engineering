import { getDesktopShell, type DesktopTerminalSession, type DesktopTerminalStartOptions } from './platformFileSystem'

export interface WorkspaceTerminalService {
  isAvailable: () => boolean
  start: (options?: DesktopTerminalStartOptions) => Promise<DesktopTerminalSession>
  write: (id: string, data: string) => Promise<boolean>
  resize: (id: string, cols: number, rows: number) => Promise<boolean>
  kill: (id: string) => Promise<boolean>
  onData: (id: string, listener: (data: string) => void) => () => void
  onExit: (id: string, listener: (payload: { id: string; code: number | null }) => void) => () => void
}

function unavailable(): never {
  throw new Error('terminal service requires the Electron desktop shell')
}

export function createWorkspaceTerminalService(): WorkspaceTerminalService {
  return {
    isAvailable: () => Boolean(getDesktopShell()?.terminalStart),
    start: async (options) => {
      const desktop = getDesktopShell()
      if (!desktop?.terminalStart) unavailable()
      return desktop.terminalStart(options)
    },
    write: async (id, data) => {
      const desktop = getDesktopShell()
      if (!desktop?.terminalWrite) unavailable()
      return desktop.terminalWrite(id, data)
    },
    resize: async (id, cols, rows) => {
      const desktop = getDesktopShell()
      if (!desktop?.terminalResize) unavailable()
      return desktop.terminalResize(id, cols, rows)
    },
    kill: async (id) => {
      const desktop = getDesktopShell()
      if (!desktop?.terminalKill) unavailable()
      return desktop.terminalKill(id)
    },
    onData: (id, listener) => getDesktopShell()?.onTerminalData?.(id, listener) ?? (() => {}),
    onExit: (id, listener) => getDesktopShell()?.onTerminalExit?.(id, listener) ?? (() => {}),
  }
}
