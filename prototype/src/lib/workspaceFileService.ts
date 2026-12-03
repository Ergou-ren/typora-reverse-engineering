import {
  createDesktopAssetsDirectory,
  createDesktopFileHandle,
  getDesktopShell,
  type DirectoryHandleLike,
  type FileHandleLike,
} from './platformFileSystem'

export type OpenMarkdownResult =
  | { kind: 'opened'; name: string; content: string; modifiedAt: number | null; handle: FileHandleLike | null }
  | { kind: 'cancelled' }
  | { kind: 'fallback' }

export type SaveMarkdownAsResult =
  | { kind: 'saved'; name: string; modifiedAt: number | null; handle: FileHandleLike }
  | { kind: 'cancelled' }
  | { kind: 'download' }

export type ChooseAssetsDirectoryResult =
  | { kind: 'selected'; name: string; directory: DirectoryHandleLike }
  | { kind: 'cancelled' }
  | { kind: 'unsupported' }

export type WorkspaceFileContext = { moduleId?: string }

export interface WorkspaceFileService {
  openMarkdown: (context?: WorkspaceFileContext) => Promise<OpenMarkdownResult>
  writeMarkdown: (handle: FileHandleLike, content: string, context?: WorkspaceFileContext) => Promise<{ name: string; modifiedAt: number | null }>
  saveMarkdownAs: (suggestedName: string, content: string, context?: WorkspaceFileContext) => Promise<SaveMarkdownAsResult>
  chooseAssetsDirectory: (context?: WorkspaceFileContext) => Promise<ChooseAssetsDirectoryResult>
  openDroppedMarkdown: (file: File, context?: WorkspaceFileContext) => Promise<OpenMarkdownResult>
  subscribeOpenMarkdownFile: (listener: (result: Extract<OpenMarkdownResult, { kind: 'opened' }>) => void, context?: WorkspaceFileContext) => () => void
}

type BrowserFilePickerWindow = Window & {
  showOpenFilePicker?: (options: unknown) => Promise<Array<FileHandleLike & { getFile: () => Promise<File> }>>
  showSaveFilePicker?: (options: unknown) => Promise<FileHandleLike>
  showDirectoryPicker?: (options?: unknown) => Promise<DirectoryHandleLike>
}

function markdownOpenPickerOptions() {
  return {
    types: [
      {
        description: 'Markdown',
        accept: { 'text/markdown': ['.md', '.markdown', '.txt'] },
      },
    ],
    multiple: false,
  }
}

function markdownSavePickerOptions(suggestedName: string) {
  return {
    suggestedName,
    types: [
      {
        description: 'Markdown',
        accept: { 'text/markdown': ['.md'] },
      },
    ],
  }
}

async function writeBrowserHandle(handle: FileHandleLike, content: string) {
  const writable = await handle.createWritable()
  await writable.write(content)
  await writable.close()
}

export function createWorkspaceFileService(): WorkspaceFileService {
  return {
    openMarkdown: async (context) => {
      const desktop = getDesktopShell()
      if (desktop) {
        const result = await desktop.openMarkdown(context)
        if (!result) return { kind: 'cancelled' }
        return {
          kind: 'opened',
          name: result.name,
          content: result.content,
          modifiedAt: result.modifiedAt,
          handle: createDesktopFileHandle(result.path, result.name, desktop, context?.moduleId),
        }
      }

      const pickerWindow = window as BrowserFilePickerWindow
      if (!pickerWindow.showOpenFilePicker) return { kind: 'fallback' }
      try {
        const [handle] = await pickerWindow.showOpenFilePicker(markdownOpenPickerOptions())
        const file = await handle.getFile()
        return {
          kind: 'opened',
          name: file.name,
          content: await file.text(),
          modifiedAt: file.lastModified,
          handle,
        }
      } catch (error) {
        if ((error as DOMException).name === 'AbortError') return { kind: 'cancelled' }
        throw error
      }
    },

    writeMarkdown: async (handle, content) => {
      await writeBrowserHandle(handle, content)
      let modifiedAt: number | null = null
      if (handle.getFile) modifiedAt = (await handle.getFile()).lastModified
      return { name: handle.name ?? 'untitled.md', modifiedAt }
    },

    saveMarkdownAs: async (suggestedName, content, context) => {
      const desktop = getDesktopShell()
      if (desktop) {
        const saved = await desktop.saveMarkdownAs(suggestedName, content, context)
        if (!saved) return { kind: 'cancelled' }
        return {
          kind: 'saved',
          name: saved.name,
          modifiedAt: saved.modifiedAt,
          handle: createDesktopFileHandle(saved.path, saved.name, desktop, context?.moduleId),
        }
      }

      const pickerWindow = window as BrowserFilePickerWindow
      if (!pickerWindow.showSaveFilePicker) return { kind: 'download' }
      try {
        const handle = await pickerWindow.showSaveFilePicker(markdownSavePickerOptions(suggestedName))
        await writeBrowserHandle(handle, content)
        let modifiedAt: number | null = null
        if (handle.getFile) modifiedAt = (await handle.getFile()).lastModified
        return { kind: 'saved', name: handle.name ?? suggestedName, modifiedAt, handle }
      } catch (error) {
        if ((error as DOMException).name === 'AbortError') return { kind: 'cancelled' }
        throw error
      }
    },

    chooseAssetsDirectory: async (context) => {
      const desktop = getDesktopShell()
      if (desktop) {
        const selected = await desktop.chooseAssetsDirectory(context)
        if (!selected) return { kind: 'cancelled' }
        return {
          kind: 'selected',
          name: selected.name,
          directory: createDesktopAssetsDirectory(selected.path, selected.name, desktop, context?.moduleId),
        }
      }

      const pickerWindow = window as BrowserFilePickerWindow
      if (!pickerWindow.showDirectoryPicker) return { kind: 'unsupported' }
      try {
        const directory = await pickerWindow.showDirectoryPicker({ mode: 'readwrite' })
        return { kind: 'selected', name: directory.name ?? 'assets', directory }
      } catch (error) {
        if ((error as DOMException).name === 'AbortError') return { kind: 'cancelled' }
        throw error
      }
    },

    openDroppedMarkdown: async (file, context) => {
      const desktop = getDesktopShell()
      if (desktop?.getPathForFile && desktop.openMarkdownPath) {
        const filePath = desktop.getPathForFile(file)
        if (filePath) {
          const result = await desktop.openMarkdownPath(filePath, context)
          return {
            kind: 'opened',
            name: result.name,
            content: result.content,
            modifiedAt: result.modifiedAt,
            handle: createDesktopFileHandle(result.path, result.name, desktop, context?.moduleId),
          }
        }
      }

      return {
        kind: 'opened',
        name: file.name,
        content: await file.text(),
        modifiedAt: file.lastModified,
        handle: null,
      }
    },

    subscribeOpenMarkdownFile: (listener, context) => {
      const desktop = getDesktopShell()
      if (!desktop?.onOpenMarkdownFile || !desktop.consumeMarkdownOpens) return () => {}

      const delivered = new Set<number>()
      const notify = (payload: { id: number; path: string; name: string; content: string; modifiedAt: number }) => {
        if (delivered.has(payload.id)) return
        delivered.add(payload.id)
        listener({
          kind: 'opened',
          name: payload.name,
          content: payload.content,
          modifiedAt: payload.modifiedAt,
          handle: createDesktopFileHandle(payload.path, payload.name, desktop, context?.moduleId),
        })
      }

      const unsubscribe = desktop.onOpenMarkdownFile(notify)
      void desktop.consumeMarkdownOpens().then((payloads) => payloads.forEach(notify)).catch(() => {})
      return unsubscribe
    },
  }
}
