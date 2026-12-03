import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import electronPath from 'electron'
import { chromium } from 'playwright-core'

const debugPort = 9224
const markdownWorkspace = mkdtempSync(path.join(os.tmpdir(), 'workbench-image-'))
mkdirSync(path.join(markdownWorkspace, 'assets'))
writeFileSync(path.join(markdownWorkspace, 'assets', 'pixel.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
const markdownPath = path.join(markdownWorkspace, 'images.md')
writeFileSync(markdownPath, '![ok](assets/pixel.png)\n\n![missing](assets/nope.png)\n', 'utf8')

const server = await createServer({
  server: { host: '127.0.0.1', port: 5176, strictPort: true },
})
await server.listen()
const url = server.resolvedUrls?.local?.[0]
if (!url) throw new Error('Vite did not expose a local URL')

const electron = spawn(electronPath, ['.', `--user-data-dir=${path.join(markdownWorkspace, 'electron-user-data')}`, `--remote-debugging-port=${debugPort}`, markdownPath], {
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let electronLog = ''
electron.stdout.on('data', (data) => { electronLog += data.toString() })
electron.stderr.on('data', (data) => { electronLog += data.toString() })

async function waitForDebuggingEndpoint() {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`)
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Electron debugging endpoint did not start\n${electronLog}`)
}

let browser
try {
  await waitForDebuggingEndpoint()
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`)
  const page = browser.contexts()[0]?.pages()[0]
  if (!page) throw new Error('Electron page was not exposed over CDP')
  page.on('pageerror', (error) => console.log(`renderer error: ${error.message}`))
  await page.waitForSelector('.editor-column .token-spike-image', { timeout: 15_000 })
  const deadline = Date.now() + 8_000
  let states = []
  while (Date.now() < deadline) {
    states = await page.locator('.editor-column .token-spike-image').evaluateAll((elements) => elements.map((element) => element.dataset.imageState))
    if (states[0] === 'resolved' && states[1] === 'missing') break
    await page.waitForTimeout(200)
  }
  assert(states[0] === 'resolved' && states[1] === 'missing', `desktop document-relative assets resolve automatically: ${states.join(',')}`)
  console.log('desktop image e2e: PASS')
} finally {
  if (browser) await browser.close().catch(() => {})
  electron.kill()
  await server.close()
}

function assert(condition, message) {
  if (!condition) throw new Error(`desktop image assertion failed: ${message}`)
  console.log(`desktop image: ${message}`)
}
