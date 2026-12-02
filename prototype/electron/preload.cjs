const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('desktopShell', {
  platform: process.platform,
  shell: 'electron',
  openMarkdown: () => ipcRenderer.invoke('desktop:open-markdown'),
  openMarkdownPath: (path) => ipcRenderer.invoke('desktop:open-markdown-path', path),
  consumeMarkdownOpens: () => ipcRenderer.invoke('desktop:consume-markdown-opens'),
  onOpenMarkdownFile: (listener) => {
    const subscription = (_event, payload) => listener(payload)
    ipcRenderer.on('desktop:markdown-opened', subscription)
    return () => ipcRenderer.removeListener('desktop:markdown-opened', subscription)
  },
  onMenuCommand: (listener) => {
    const subscription = (_event, commandId) => listener(commandId)
    ipcRenderer.on('desktop:menu-command', subscription)
    return () => ipcRenderer.removeListener('desktop:menu-command', subscription)
  },
  getPathForFile: (file) => webUtils.getPathForFile(file),
  readMarkdown: (path) => ipcRenderer.invoke('desktop:read-markdown', path),
  writeMarkdown: (path, content) => ipcRenderer.invoke('desktop:write-markdown', path, content),
  saveMarkdownAs: (suggestedName, content) => ipcRenderer.invoke('desktop:save-markdown-as', suggestedName, content),
  chooseAssetsDirectory: () => ipcRenderer.invoke('desktop:choose-assets-directory'),
  writeBinaryFile: (path, bytes) => ipcRenderer.invoke('desktop:write-binary-file', path, bytes),
  readBinaryFile: (path) => ipcRenderer.invoke('desktop:read-binary-file', path),
  workspaceStorageGet: (key) => ipcRenderer.invoke('workspace-storage-get', key),
  workspaceStorageSet: (key, value) => ipcRenderer.invoke('workspace-storage-set', key, value),
  workspaceStorageRemove: (key) => ipcRenderer.invoke('workspace-storage-remove', key),
})
