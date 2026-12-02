import { createContext, useContext, type ReactNode } from 'react'
import type { WorkspaceCommandId } from './workspaceModules'
import { createWorkspaceFileService, type WorkspaceFileService } from './workspaceFileService'

export interface WorkspaceStorage {
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
  removeItem: (key: string) => Promise<void>
}

export type WorkspaceCommandHandler = (payload?: unknown) => void | Promise<void>

export interface WorkspaceCommandService {
  register: (id: WorkspaceCommandId, handler: WorkspaceCommandHandler) => () => void
  execute: (id: WorkspaceCommandId, payload?: unknown) => Promise<boolean>
}

export function createWorkspaceCommandService(): WorkspaceCommandService {
  const handlers = new Map<string, WorkspaceCommandHandler>()
  return {
    register: (id, handler) => {
      handlers.set(id, handler)
      return () => {
        if (handlers.get(id) === handler) handlers.delete(id)
      }
    },
    execute: async (id, payload) => {
      const handler = handlers.get(id)
      if (!handler) return false
      await handler(payload)
      return true
    },
  }
}

type DesktopStorageBridge = {
  workspaceStorageGet: (key: string) => Promise<string | null>
  workspaceStorageSet: (key: string, value: string) => Promise<void>
  workspaceStorageRemove: (key: string) => Promise<void>
}

function createWorkspaceStorage(): WorkspaceStorage {
  if (typeof window === 'undefined') {
    const memory = new Map<string, string>()
    return {
      getItem: async (key) => memory.get(key) ?? null,
      setItem: async (key, value) => { memory.set(key, value) },
      removeItem: async (key) => { memory.delete(key) },
    }
  }
  const desktop = (window as Window & { desktopShell?: DesktopStorageBridge }).desktopShell
  if (desktop?.workspaceStorageGet && desktop.workspaceStorageSet && desktop.workspaceStorageRemove) {
    return {
      getItem: (key) => desktop.workspaceStorageGet(key),
      setItem: (key, value) => desktop.workspaceStorageSet(key, value),
      removeItem: (key) => desktop.workspaceStorageRemove(key),
    }
  }
  return {
    getItem: async (key) => window.localStorage.getItem(key),
    setItem: async (key, value) => window.localStorage.setItem(key, value),
    removeItem: async (key) => window.localStorage.removeItem(key),
  }
}

export interface WorkspaceServices {
  storage: WorkspaceStorage
  commands: WorkspaceCommandService
  files: WorkspaceFileService
}

export const defaultWorkspaceServices: WorkspaceServices = {
  storage: createWorkspaceStorage(),
  commands: createWorkspaceCommandService(),
  files: createWorkspaceFileService(),
}

const WorkspaceServicesContext = createContext<WorkspaceServices>(defaultWorkspaceServices)

export function WorkspaceServicesProvider({ children, services = defaultWorkspaceServices }: { children: ReactNode; services?: WorkspaceServices }) {
  return <WorkspaceServicesContext.Provider value={services}>{children}</WorkspaceServicesContext.Provider>
}

export function useWorkspaceServices() {
  return useContext(WorkspaceServicesContext)
}
