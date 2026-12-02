const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopShell', {
  platform: process.platform,
  shell: 'electron',
  openMarkdown: () => ipcRenderer.invoke('desktop:open-markdown'),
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
