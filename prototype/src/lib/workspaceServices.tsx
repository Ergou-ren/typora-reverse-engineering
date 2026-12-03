import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { WorkspaceCommandId, WorkspaceModuleId, WorkspaceModuleRuntimeContract } from './workspaceModules'
import { createWorkspaceFileService, type WorkspaceFileService } from './workspaceFileService'
import { createWorkspaceTerminalService, type WorkspaceTerminalService } from './workspaceTerminalService'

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
  terminal: WorkspaceTerminalService
}

export const defaultWorkspaceServices: WorkspaceServices = {
  storage: createWorkspaceStorage(),
  commands: createWorkspaceCommandService(),
  files: createWorkspaceFileService(),
  terminal: createWorkspaceTerminalService(),
}


function assertModuleCommand(moduleId: WorkspaceModuleId, id: WorkspaceCommandId) {
  if (!id.startsWith(`${moduleId}.`)) throw new Error(`command ${id} is outside module namespace ${moduleId}`)
}

export function scopeWorkspaceServices(
  services: WorkspaceServices,
  moduleId: WorkspaceModuleId,
  contract: WorkspaceModuleRuntimeContract,
): WorkspaceServices {
  const scoped: Partial<WorkspaceServices> = {}

  if (contract.requiredServices.includes('storage')) {
    const prefix = `workspace.module.${moduleId}.`
    scoped.storage = {
      getItem: async (key) => await services.storage.getItem(`${prefix}${key}`) ?? await services.storage.getItem(key),
      setItem: (key, value) => services.storage.setItem(`${prefix}${key}`, value),
      removeItem: async (key) => {
        await services.storage.removeItem(`${prefix}${key}`)
        await services.storage.removeItem(key)
      },
    }
  }

  if (contract.requiredServices.includes('commands')) {
    scoped.commands = {
      register: (id, handler) => {
        assertModuleCommand(moduleId, id)
        return services.commands.register(id, handler)
      },
      execute: async (id, payload) => {
        assertModuleCommand(moduleId, id)
        return services.commands.execute(id, payload)
      },
    }
  }

  if (contract.requiredServices.includes('terminal')) {
    scoped.terminal = services.terminal
  }

  if (contract.requiredServices.includes('files')) {
    const context = { moduleId }
    scoped.files = {
      openMarkdown: () => services.files.openMarkdown(context),
      writeMarkdown: (handle, content) => services.files.writeMarkdown(handle, content, context),
      saveMarkdownAs: (suggestedName, content) => services.files.saveMarkdownAs(suggestedName, content, context),
      chooseAssetsDirectory: () => services.files.chooseAssetsDirectory(context),
      openDroppedMarkdown: (file) => services.files.openDroppedMarkdown(file, context),
      subscribeOpenMarkdownFile: (listener) => services.files.subscribeOpenMarkdownFile(listener, context),
    }
  }

  return Object.freeze(scoped as WorkspaceServices)
}

const WorkspaceServicesContext = createContext<WorkspaceServices>(defaultWorkspaceServices)

export function WorkspaceServicesProvider({ children, services = defaultWorkspaceServices }: { children: ReactNode; services?: WorkspaceServices }) {
  return <WorkspaceServicesContext.Provider value={services}>{children}</WorkspaceServicesContext.Provider>
}


export function WorkspaceModuleServicesProvider({ moduleId, contract, children }: {
  moduleId: WorkspaceModuleId
  contract: WorkspaceModuleRuntimeContract
  children: ReactNode
}) {
  const services = useWorkspaceServices()
  const scopedServices = useMemo(() => scopeWorkspaceServices(services, moduleId, contract), [services, moduleId, contract])
  return <WorkspaceServicesContext.Provider value={scopedServices}>{children}</WorkspaceServicesContext.Provider>
}

export function useWorkspaceServices() {
  return useContext(WorkspaceServicesContext)
}
