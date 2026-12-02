const { contextBridge } = require('electron')

contextBridge.exposeInMainWorld('desktopShell', {
  platform: process.platform,
  shell: 'electron',
})
