const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')


const grantedFiles = new Set()
const grantedDirectories = new Set()

function normalizePath(filePath) {
  return path.resolve(String(filePath))
}

function grantFile(filePath) {
  grantedFiles.add(normalizePath(filePath))
}

function grantDirectory(directoryPath) {
  grantedDirectories.add(normalizePath(directoryPath))
}

function isPathInside(filePath, directoryPath) {
  const relative = path.relative(directoryPath, filePath)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function assertFileAccess(filePath) {
  const normalized = normalizePath(filePath)
  if (!grantedFiles.has(normalized)) throw new Error(`file access not granted: ${normalized}`)
  return normalized
}

function assertDirectoryFileAccess(filePath) {
  const normalized = normalizePath(filePath)
  for (const directory of grantedDirectories) {
    if (isPathInside(normalized, directory)) return normalized
  }
  throw new Error(`directory file access not granted: ${normalized}`)
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    title: 'Typora Clone Prototype',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  if (process.env.VITE_DEV_SERVER_URL) window.loadURL(process.env.VITE_DEV_SERVER_URL)
  else window.loadFile(path.join(__dirname, '../dist/index.html'))
}

async function readTextResult(filePath) {
  const [content, stat] = await Promise.all([fs.readFile(filePath, 'utf8'), fs.stat(filePath)])
  return { path: filePath, name: path.basename(filePath), content, modifiedAt: stat.mtimeMs }
}


const workspaceStoragePath = () => path.join(app.getPath('userData'), 'workspace-storage.json')

async function readWorkspaceStorage() {
  try {
    const parsed = JSON.parse(await fs.readFile(workspaceStoragePath(), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

async function writeWorkspaceStorage(value) {
  await fs.mkdir(path.dirname(workspaceStoragePath()), { recursive: true })
  await fs.writeFile(workspaceStoragePath(), JSON.stringify(value, null, 2), 'utf8')
}

ipcMain.handle('workspace-storage-get', async (_event, key) => {
  const storage = await readWorkspaceStorage()
  return typeof storage[key] === 'string' ? storage[key] : null
})

ipcMain.handle('workspace-storage-set', async (_event, key, value) => {
  const storage = await readWorkspaceStorage()
  storage[key] = String(value)
  await writeWorkspaceStorage(storage)
})

ipcMain.handle('workspace-storage-remove', async (_event, key) => {
  const storage = await readWorkspaceStorage()
  delete storage[key]
  await writeWorkspaceStorage(storage)
})

ipcMain.handle('desktop:open-markdown', async (event) => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    properties: ['openFile'],
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }],
  })
  if (result.canceled || !result.filePaths[0]) return null
  grantFile(result.filePaths[0])
  return readTextResult(result.filePaths[0])
})

ipcMain.handle('desktop:read-markdown', async (_event, filePath) => readTextResult(assertFileAccess(filePath)))

ipcMain.handle('desktop:write-markdown', async (_event, filePath, content) => {
  const normalized = assertFileAccess(filePath)
  await fs.writeFile(normalized, content, 'utf8')
  const stat = await fs.stat(normalized)
  return { path: normalized, name: path.basename(normalized), modifiedAt: stat.mtimeMs }
})

ipcMain.handle('desktop:save-markdown-as', async (event, suggestedName, content) => {
  const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    defaultPath: suggestedName,
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  })
  if (result.canceled || !result.filePath) return null
  const normalized = normalizePath(result.filePath)
  grantFile(normalized)
  await fs.writeFile(normalized, content, 'utf8')
  const stat = await fs.stat(normalized)
  return { path: normalized, name: path.basename(normalized), modifiedAt: stat.mtimeMs }
})

ipcMain.handle('desktop:choose-assets-directory', async (event) => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory', 'createDirectory'] })
  if (result.canceled || !result.filePaths[0]) return null
  const normalized = normalizePath(result.filePaths[0])
  grantDirectory(normalized)
  return { path: normalized, name: path.basename(normalized) }
})

ipcMain.handle('desktop:write-binary-file', async (_event, filePath, bytes) => {
  const normalized = assertDirectoryFileAccess(filePath)
  await fs.mkdir(path.dirname(normalized), { recursive: true })
  await fs.writeFile(normalized, Buffer.from(bytes))
  return { path: normalized, name: path.basename(normalized) }
})

ipcMain.handle('desktop:read-binary-file', async (_event, filePath) => {
  const bytes = await fs.readFile(assertDirectoryFileAccess(filePath))
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
})

app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
