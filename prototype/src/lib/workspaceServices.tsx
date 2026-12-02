import { createContext, useContext, type ReactNode } from 'react'
import type { WorkspaceCommandId } from './workspaceModules'

export interface WorkspaceStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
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

export interface WorkspaceServices {
  storage: WorkspaceStorage
  commands: WorkspaceCommandService
}

const browserStorage: WorkspaceStorage = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key),
}

export const defaultWorkspaceServices: WorkspaceServices = {
  storage: browserStorage,
  commands: createWorkspaceCommandService(),
}

const WorkspaceServicesContext = createContext<WorkspaceServices>(defaultWorkspaceServices)

export function WorkspaceServicesProvider({ children, services = defaultWorkspaceServices }: { children: ReactNode; services?: WorkspaceServices }) {
  return <WorkspaceServicesContext.Provider value={services}>{children}</WorkspaceServicesContext.Provider>
}

export function useWorkspaceServices() {
  return useContext(WorkspaceServicesContext)
}
