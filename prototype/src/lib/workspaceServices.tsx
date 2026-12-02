import { createContext, useContext, type ReactNode } from 'react'

export interface WorkspaceStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

export interface WorkspaceServices {
  storage: WorkspaceStorage
}

const browserStorage: WorkspaceStorage = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key),
}

export const defaultWorkspaceServices: WorkspaceServices = {
  storage: browserStorage,
}

const WorkspaceServicesContext = createContext<WorkspaceServices>(defaultWorkspaceServices)

export function WorkspaceServicesProvider({ children, services = defaultWorkspaceServices }: { children: ReactNode; services?: WorkspaceServices }) {
  return <WorkspaceServicesContext.Provider value={services}>{children}</WorkspaceServicesContext.Provider>
}

export function useWorkspaceServices() {
  return useContext(WorkspaceServicesContext)
}
