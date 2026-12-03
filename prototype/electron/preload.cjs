const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('desktopShell', {
  platform: process.platform,
  shell: 'electron',
  openMarkdown: (context) => ipcRenderer.invoke('desktop:open-markdown', context),
  openMarkdownPath: (path, context) => ipcRenderer.invoke('desktop:open-markdown-path', path, context),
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
  readMarkdown: (path, context) => ipcRenderer.invoke('desktop:read-markdown', path, context),
  writeMarkdown: (path, content, context) => ipcRenderer.invoke('desktop:write-markdown', path, content, context),
  saveMarkdownAs: (suggestedName, content, context) => ipcRenderer.invoke('desktop:save-markdown-as', suggestedName, content, context),
  chooseAssetsDirectory: (context) => ipcRenderer.invoke('desktop:choose-assets-directory', context),
  writeBinaryFile: (path, bytes, context) => ipcRenderer.invoke('desktop:write-binary-file', path, bytes, context),
  readBinaryFile: (path, context) => ipcRenderer.invoke('desktop:read-binary-file', path, context),
  terminalStart: (options) => ipcRenderer.invoke('terminal:start', options),
  terminalWrite: (id, data) => ipcRenderer.invoke('terminal:write', id, data),
  terminalResize: (id, cols, rows) => ipcRenderer.invoke('terminal:resize', id, cols, rows),
  terminalKill: (id) => ipcRenderer.invoke('terminal:kill', id),
  onTerminalData: (id, listener) => {
    const channel = `terminal:data:${id}`
    const subscription = (_event, data) => listener(data)
    ipcRenderer.on(channel, subscription)
    return () => ipcRenderer.removeListener(channel, subscription)
  },
  onTerminalExit: (id, listener) => {
    const channel = `terminal:exit:${id}`
    const subscription = (_event, payload) => listener(payload)
    ipcRenderer.on(channel, subscription)
    return () => ipcRenderer.removeListener(channel, subscription)
  },
  workspaceStorageGet: (key) => ipcRenderer.invoke('workspace-storage-get', key),
  workspaceStorageSet: (key, value) => ipcRenderer.invoke('workspace-storage-set', key, value),
  workspaceStorageRemove: (key) => ipcRenderer.invoke('workspace-storage-remove', key),
})
