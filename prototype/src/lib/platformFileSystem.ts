export type FileHandleLike = {
  name?: string
  getFile?: () => Promise<File>
  createWritable: () => Promise<{
    write: (data: string | Blob) => Promise<void>
    close: () => Promise<void>
  }>
}

export type DirectoryHandleLike = {
  name?: string
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FileHandleLike>
}

export type DesktopMarkdownFile = { path: string; name: string; content: string; modifiedAt: number }
export type DesktopMarkdownOpenEvent = DesktopMarkdownFile & { id: number }

export type DesktopShell = {
  shell: 'electron'
  openMarkdown: () => Promise<DesktopMarkdownFile | null>
  openMarkdownPath?: (path: string) => Promise<DesktopMarkdownFile>
  consumeMarkdownOpens?: () => Promise<DesktopMarkdownOpenEvent[]>
  onOpenMarkdownFile?: (listener: (payload: DesktopMarkdownOpenEvent) => void) => () => void
  onMenuCommand?: (listener: (commandId: string) => void) => () => void
  getPathForFile?: (file: File) => string
  readMarkdown: (path: string) => Promise<{ path: string; name: string; content: string; modifiedAt: number }>
  writeMarkdown: (path: string, content: string) => Promise<{ path: string; name: string; modifiedAt: number }>
  saveMarkdownAs: (suggestedName: string, content: string) => Promise<{ path: string; name: string; modifiedAt: number } | null>
  chooseAssetsDirectory: () => Promise<{ path: string; name: string } | null>
  writeBinaryFile: (path: string, bytes: ArrayBuffer) => Promise<unknown>
  readBinaryFile: (path: string) => Promise<ArrayBuffer>
}

export function getDesktopShell(): DesktopShell | null {
  if (typeof window === 'undefined') return null
  return (window as Window & { desktopShell?: DesktopShell }).desktopShell ?? null
}

export function createDesktopFileHandle(path: string, name: string, desktop: DesktopShell): FileHandleLike {
  return {
    name,
    getFile: async () => {
      const result = await desktop.readMarkdown(path)
      return new File([result.content], result.name, { lastModified: result.modifiedAt })
    },
    createWritable: async () => ({
      write: async (data) => {
        if (typeof data !== 'string') throw new Error('desktop Markdown writer expects text')
        await desktop.writeMarkdown(path, data)
      },
      close: async () => {},
    }),
  }
}

export function createDesktopAssetsDirectory(path: string, name: string, desktop: DesktopShell): DirectoryHandleLike {
  return {
    name,
    getFileHandle: async (fileName) => ({
      name: fileName,
      getFile: async () => {
        const bytes = await desktop.readBinaryFile(`${path}/${fileName}`)
        return new File([bytes], fileName)
      },
      createWritable: async () => ({
        write: async (data) => {
          const bytes = data instanceof Blob ? await data.arrayBuffer() : new TextEncoder().encode(data).buffer as ArrayBuffer
          await desktop.writeBinaryFile(`${path}/${fileName}`, bytes)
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
