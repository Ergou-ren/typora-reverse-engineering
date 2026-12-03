export type FileHandleLike = {
  name?: string
  path?: string
  getFile?: () => Promise<File>
  createWritable: () => Promise<{
    write: (data: string | Blob) => Promise<void>
    close: () => Promise<void>
  }>
}

export type DirectoryHandleLike = {
  name?: string
  path?: string
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FileHandleLike>
}

export type DesktopMarkdownFile = { path: string; name: string; content: string; modifiedAt: number }
export type DesktopMarkdownOpenEvent = DesktopMarkdownFile & { id: number }

export type DesktopFileContext = { moduleId?: string }

export type DesktopTerminalSession = { id: string; cwd: string; label: string }
export type DesktopTerminalStartOptions =
  | { type?: 'local-shell' }
  | { type: 'ssh'; host: string; username?: string; port?: number; identityFile?: string }

export type DesktopShell = {
  shell: 'electron'
  openMarkdown: (context?: DesktopFileContext) => Promise<DesktopMarkdownFile | null>
  openMarkdownPath?: (path: string, context?: DesktopFileContext) => Promise<DesktopMarkdownFile>
  consumeMarkdownOpens?: () => Promise<DesktopMarkdownOpenEvent[]>
  onOpenMarkdownFile?: (listener: (payload: DesktopMarkdownOpenEvent) => void) => () => void
  onMenuCommand?: (listener: (commandId: string) => void) => () => void
  getPathForFile?: (file: File) => string
  readMarkdown: (path: string, context?: DesktopFileContext) => Promise<{ path: string; name: string; content: string; modifiedAt: number }>
  writeMarkdown: (path: string, content: string, context?: DesktopFileContext) => Promise<{ path: string; name: string; modifiedAt: number }>
  saveMarkdownAs: (suggestedName: string, content: string, context?: DesktopFileContext) => Promise<{ path: string; name: string; modifiedAt: number } | null>
  chooseAssetsDirectory: (context?: DesktopFileContext) => Promise<{ path: string; name: string } | null>
  writeBinaryFile: (path: string, bytes: ArrayBuffer, context?: DesktopFileContext) => Promise<unknown>
  readBinaryFile: (path: string, context?: DesktopFileContext) => Promise<ArrayBuffer>
  terminalStart?: (options?: DesktopTerminalStartOptions) => Promise<DesktopTerminalSession>
  terminalWrite?: (id: string, data: string) => Promise<boolean>
  terminalResize?: (id: string, cols: number, rows: number) => Promise<boolean>
  terminalKill?: (id: string) => Promise<boolean>
  onTerminalData?: (id: string, listener: (data: string) => void) => () => void
  onTerminalExit?: (id: string, listener: (payload: { id: string; code: number | null }) => void) => () => void
}

export function getDesktopShell(): DesktopShell | null {
  if (typeof window === 'undefined') return null
  return (window as Window & { desktopShell?: DesktopShell }).desktopShell ?? null
}

export function createDesktopFileHandle(path: string, name: string, desktop: DesktopShell, moduleId = 'workspace'): FileHandleLike {
  return {
    name,
    path,
    getFile: async () => {
      const result = await desktop.readMarkdown(path, { moduleId })
      return new File([result.content], result.name, { lastModified: result.modifiedAt })
    },
    createWritable: async () => ({
      write: async (data) => {
        if (typeof data !== 'string') throw new Error('desktop Markdown writer expects text')
        await desktop.writeMarkdown(path, data, { moduleId })
      },
      close: async () => {},
    }),
  }
}

export function createDesktopAssetsDirectory(path: string, name: string, desktop: DesktopShell, moduleId = 'workspace'): DirectoryHandleLike {
  return {
    name,
    path,
    getFileHandle: async (fileName) => ({
      name: fileName,
      getFile: async () => {
        const bytes = await desktop.readBinaryFile(`${path}/${fileName}`, { moduleId })
        return new File([bytes], fileName)
      },
      createWritable: async () => ({
        write: async (data) => {
          const bytes = data instanceof Blob ? await data.arrayBuffer() : new TextEncoder().encode(data).buffer as ArrayBuffer
          await desktop.writeBinaryFile(`${path}/${fileName}`, bytes, { moduleId })
        },
        close: async () => {},
      }),
    }),
  }
}

export function downloadText(name: string, text: string) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}
