const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const fsSync = require('node:fs')
const pty = require('node-pty')

const grantedFiles = new Map()
const grantedDirectories = new Map()
const pendingMarkdownOpens = new Map()
const terminalSessions = new Map()
const terminalOwnerCleanup = new Set()
let nextMarkdownOpenId = 1
let mainWindow = null
let lastMarkdownDirectory = null

const markdownExtensions = new Set(['.md', '.markdown', '.txt'])

function resolvePath(filePath) {
  return path.resolve(String(filePath))
}

async function canonicalizePath(filePath) {
  const resolved = resolvePath(filePath)
  try {
    return await fs.realpath(resolved)
  } catch {
    try {
      const parent = await fs.realpath(path.dirname(resolved))
      return path.join(parent, path.basename(resolved))
    } catch {
      return resolved
    }
  }
}

function normalizeModuleId(context) {
  const moduleId = typeof context === 'string' ? context : context?.moduleId
  const normalized = moduleId ? String(moduleId) : 'workspace'
  if (!/^[a-z][a-z0-9-]*$/.test(normalized)) throw new Error(`invalid module id for file grant: ${normalized}`)
  return normalized
}

function grantsFor(grantMap, moduleId) {
  let grants = grantMap.get(moduleId)
  if (!grants) {
    grants = new Set()
    grantMap.set(moduleId, grants)
  }
  return grants
}

async function grantFile(filePath, context) {
  const moduleId = normalizeModuleId(context)
  grantsFor(grantedFiles, moduleId).add(await canonicalizePath(filePath))
}

async function grantDirectory(directoryPath, context) {
  const moduleId = normalizeModuleId(context)
  grantsFor(grantedDirectories, moduleId).add(await canonicalizePath(directoryPath))
}

async function grantMarkdownAssetsDirectory(filePath, context) {
  const normalized = await canonicalizePath(filePath)
  await grantDirectory(path.join(path.dirname(normalized), 'assets'), context)
}

function isPathInside(filePath, directoryPath) {
  const relative = path.relative(directoryPath, filePath)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

async function assertFileAccess(filePath, context) {
  const moduleId = normalizeModuleId(context)
  const normalized = await canonicalizePath(filePath)
  if (!grantedFiles.get(moduleId)?.has(normalized)) throw new Error(`file access not granted to ${moduleId}: ${normalized}`)
  return normalized
}

async function assertDirectoryFileAccess(filePath, context) {
  const moduleId = normalizeModuleId(context)
  const normalized = await canonicalizePath(filePath)
  for (const directory of grantedDirectories.get(moduleId) ?? []) {
    if (isPathInside(normalized, directory)) return normalized
  }
  throw new Error(`directory file access not granted to ${moduleId}: ${normalized}`)
}

async function atomicWriteFile(filePath, data) {
  const directory = path.dirname(filePath)
  const temporaryPath = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`)
  await fs.writeFile(temporaryPath, data)
  try {
    await fs.rename(temporaryPath, filePath)
  } catch (error) {
    await fs.unlink(temporaryPath).catch(() => {})
    throw error
  }
}

function isMarkdownPath(filePath) {
  return markdownExtensions.has(path.extname(String(filePath)).toLowerCase())
}



function terminalShell() {
  const candidate = process.platform === 'darwin' ? '/bin/zsh' : process.env.SHELL || '/bin/sh'
  return /^\/[A-Za-z0-9_./-]+$/.test(candidate) ? candidate : '/bin/sh'
}

function killTerminalSession(id) {
  const session = terminalSessions.get(id)
  if (!session) return false
  terminalSessions.delete(id)
  try {
    session.child.kill()
  } catch {}
  return true
}

function killTerminalsForOwner(ownerId) {
  for (const [id, session] of terminalSessions) {
    if (session.ownerId === ownerId) killTerminalSession(id)
  }
}


function validNetworkToken(value, allowColon = false) {
  const pattern = allowColon ? /^[A-Za-z0-9._:-]+$/ : /^[A-Za-z0-9._-]+$/
  return typeof value === 'string' && value.length > 0 && value.length <= 255 && pattern.test(value)
}

function terminalLaunch(options) {
  if (!options || options.type === 'local-shell' || !options.type) {
    const shell = terminalShell()
    return { file: shell, args: ['-l'], label: shell }
  }
  if (options.type !== 'ssh') throw new Error(`unsupported terminal launch type: ${String(options.type)}`)
  const host = String(options.host ?? '')
  const username = options.username ? String(options.username) : ''
  if (!validNetworkToken(host, true)) throw new Error('invalid ssh host')
  if (username && !validNetworkToken(username)) throw new Error('invalid ssh username')
  const args = ['-o', 'ServerAliveInterval=30']
  if (options.port !== undefined && options.port !== null && String(options.port) !== '') {
    const port = Number(options.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid ssh port')
    args.push('-p', String(port))
  }
  if (options.identityFile) {
    const identityFile = resolvePath(String(options.identityFile))
    args.push('-i', identityFile)
  }
  args.push(username ? `${username}@${host}` : host)
  return { file: 'ssh', args, label: args[args.length - 1] }
}

function startTerminalSession(event, options) {
  const cols = 132
  const rows = 30
  const launch = terminalLaunch(options)
  const cwd = lastMarkdownDirectory ?? os.homedir()
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
  ensurePtySpawnHelperExecutable()
  const child = pty.spawn(launch.file, launch.args, { name: 'xterm-256color', cols, rows, cwd, env })
  const id = crypto.randomUUID()
  const ownerId = event.sender.id
  const send = (channel, payload) => {
    if (!event.sender.isDestroyed()) event.sender.send(channel, payload)
  }

  terminalSessions.set(id, { child, ownerId })
  if (!terminalOwnerCleanup.has(ownerId)) {
    terminalOwnerCleanup.add(ownerId)
    event.sender.once('destroyed', () => {
      killTerminalsForOwner(ownerId)
      terminalOwnerCleanup.delete(ownerId)
    })
  }

  child.onData((data) => send(`terminal:data:${id}`, data))
  child.onExit(({ exitCode }) => {
    send(`terminal:exit:${id}`, { id, code: exitCode })
    terminalSessions.delete(id)
  })
  return { id, cwd, label: launch.label }
}

function ensurePtySpawnHelperExecutable() {
  if (process.platform === 'win32') return
  try {
    const packageRoot = path.dirname(require.resolve('node-pty/package.json'))
    const helper = path.join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper')
    if (fsSync.existsSync(helper)) fsSync.chmodSync(helper, 0o755)
  } catch {}
}

function sendMenuCommand(commandId) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:menu-command', commandId)
}

function installApplicationMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Markdown Document', accelerator: 'CmdOrCtrl+N', click: () => sendMenuCommand('markdown.new') },
        { label: 'Open Markdown…', accelerator: 'CmdOrCtrl+O', click: () => sendMenuCommand('markdown.open') },
        { type: 'separator' },
        { label: 'Save Markdown', accelerator: 'CmdOrCtrl+S', click: () => sendMenuCommand('markdown.save') },
        { label: 'Save Markdown As…', accelerator: 'Shift+CmdOrCtrl+S', click: () => sendMenuCommand('markdown.saveAs') },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(process.platform === 'darwin' ? [{ type: 'separator' }, { role: 'front' }] : [{ role: 'close' }])] },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow() {
  mainWindow = new BrowserWindow({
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

  mainWindow.on('closed', () => {
    if (mainWindow && !mainWindow.isDestroyed()) return
    mainWindow = null
  })

  if (process.env.VITE_DEV_SERVER_URL) mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  else mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
}

async function readTextResult(filePath) {
  const normalized = await canonicalizePath(filePath)
  const [content, stat] = await Promise.all([fs.readFile(normalized, 'utf8'), fs.stat(normalized)])
  if (isMarkdownPath(normalized)) lastMarkdownDirectory = path.dirname(normalized)
  return { path: normalized, name: path.basename(normalized), content, modifiedAt: Math.floor(stat.mtimeMs) }
}

async function queueMarkdownOpen(filePath) {
  if (!isMarkdownPath(filePath)) return false
  try {
    await grantFile(filePath, { moduleId: 'markdown' })
    await grantMarkdownAssetsDirectory(filePath, { moduleId: 'markdown' })
    const result = await readTextResult(filePath)
    const payload = { id: nextMarkdownOpenId++, ...result }
    pendingMarkdownOpens.set(payload.id, payload)
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:markdown-opened', payload)
    return true
  } catch (error) {
    console.error(`failed to open Markdown file ${filePath}:`, error)
    return false
  }
}

function markdownPathsFromArgv(argv) {
  return argv.slice(1).filter((argument) => isMarkdownPath(argument)).map(resolvePath)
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


ipcMain.handle('terminal:start', async (event, options) => startTerminalSession(event, options))

ipcMain.handle('terminal:write', async (_event, id, data) => {
  const session = terminalSessions.get(String(id))
  if (!session) return false
  session.child.write(String(data))
  return true
})

ipcMain.handle('terminal:resize', async (_event, id, cols, rows) => {
  const session = terminalSessions.get(String(id))
  const normalizedCols = Number(cols)
  const normalizedRows = Number(rows)
  if (!session || !Number.isInteger(normalizedCols) || !Number.isInteger(normalizedRows) || normalizedCols < 2 || normalizedRows < 1) return false
  session.child.resize(normalizedCols, normalizedRows)
  return true
})

ipcMain.handle('terminal:kill', async (_event, id) => killTerminalSession(String(id)))

ipcMain.handle('desktop:open-markdown', async (event, context) => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    properties: ['openFile'],
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }],
  })
  if (result.canceled || !result.filePaths[0]) return null
  await grantFile(result.filePaths[0], context)
  await grantMarkdownAssetsDirectory(result.filePaths[0], context)
  return readTextResult(result.filePaths[0])
})

ipcMain.handle('desktop:open-markdown-path', async (_event, filePath, context) => {
  if (!isMarkdownPath(filePath)) throw new Error(`not a Markdown file: ${filePath}`)
  await grantFile(filePath, context)
  await grantMarkdownAssetsDirectory(filePath, context)
  return readTextResult(filePath)
})

ipcMain.handle('desktop:consume-markdown-opens', async () => {
  const pending = Array.from(pendingMarkdownOpens.values())
  pendingMarkdownOpens.clear()
  return pending
})

ipcMain.handle('desktop:read-markdown', async (_event, filePath, context) => readTextResult(await assertFileAccess(filePath, context)))

ipcMain.handle('desktop:write-markdown', async (_event, filePath, content, context) => {
  const normalized = await assertFileAccess(filePath, context)
  await atomicWriteFile(normalized, String(content))
  const stat = await fs.stat(normalized)
  return { path: normalized, name: path.basename(normalized), modifiedAt: Math.floor(stat.mtimeMs) }
})

ipcMain.handle('desktop:save-markdown-as', async (event, suggestedName, content, context) => {
  const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    defaultPath: suggestedName,
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  })
  if (result.canceled || !result.filePath) return null
  const normalized = await canonicalizePath(result.filePath)
  if (isMarkdownPath(normalized)) lastMarkdownDirectory = path.dirname(normalized)
  await atomicWriteFile(normalized, String(content))
  grantsFor(grantedFiles, normalizeModuleId(context)).add(normalized)
  await grantMarkdownAssetsDirectory(normalized, context)
  const stat = await fs.stat(normalized)
  return { path: normalized, name: path.basename(normalized), modifiedAt: Math.floor(stat.mtimeMs) }
})

ipcMain.handle('desktop:choose-assets-directory', async (event, context) => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory', 'createDirectory'] })
  if (result.canceled || !result.filePaths[0]) return null
  const normalized = await canonicalizePath(result.filePaths[0])
  grantsFor(grantedDirectories, normalizeModuleId(context)).add(normalized)
  return { path: normalized, name: path.basename(normalized) }
})

ipcMain.handle('desktop:write-binary-file', async (_event, filePath, bytes, context) => {
  const normalized = await assertDirectoryFileAccess(filePath, context)
  await fs.mkdir(path.dirname(normalized), { recursive: true })
  await atomicWriteFile(normalized, Buffer.from(bytes))
  return { path: normalized, name: path.basename(normalized) }
})

ipcMain.handle('desktop:read-binary-file', async (_event, filePath, context) => {
  const bytes = await fs.readFile(await assertDirectoryFileAccess(filePath, context))
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
})

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) app.quit()

app.on('second-instance', (_event, argv) => {
  for (const filePath of markdownPathsFromArgv(argv)) void queueMarkdownOpen(filePath)
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.on('open-file', (event, filePath) => {
  event.preventDefault()
  void queueMarkdownOpen(filePath)
})

app.whenReady().then(() => {
  installApplicationMenu()
  createWindow()
  for (const filePath of markdownPathsFromArgv(process.argv)) void queueMarkdownOpen(filePath)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  for (const id of Array.from(terminalSessions.keys())) killTerminalSession(id)
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
