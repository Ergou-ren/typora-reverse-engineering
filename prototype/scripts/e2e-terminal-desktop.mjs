import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import electronPath from 'electron'
import { chromium } from 'playwright-core'

const debugPort = 9223
const markdownWorkspace = mkdtempSync(path.join(os.tmpdir(), 'workbench-terminal-' ))
const markdownPath = path.join(markdownWorkspace, 'context.md')
writeFileSync(markdownPath, '# terminal workspace context\n', 'utf8')
const server = await createServer({
  server: { host: '127.0.0.1', port: 5175, strictPort: true },
})
await server.listen()
const url = server.resolvedUrls?.local?.[0]
if (!url) throw new Error('Vite did not expose a local URL')

const electron = spawn(electronPath, ['.', `--remote-debugging-port=${debugPort}`, markdownPath], {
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

async function waitForTerminalText(page, needle, timeout = 8_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const text = await page.evaluate(() => Array.from(document.querySelectorAll('.xterm-rows')).map((rows) => rows.textContent).join('\n')).catch(() => '')
    if (text?.includes(needle)) return text
    await page.waitForTimeout(150)
  }
  throw new Error(`terminal did not contain ${needle}`)
}

let browser
try {
  await waitForDebuggingEndpoint()
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`)
  const page = browser.contexts()[0]?.pages()[0]
  if (!page) throw new Error('Electron page was not exposed over CDP')
  page.on('pageerror', (error) => console.log(`renderer error: ${error.message}`))
  await page.waitForSelector('.module-strip', { timeout: 15_000 })
  await page.locator('.module-strip button', { hasText: 'Terminal' }).click()
  await page.waitForSelector('.terminal-host .xterm', { timeout: 10_000 })
  await waitForTerminalText(page, 'integrated terminal session started')
  await page.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('pwd')
  await page.keyboard.press('Enter')
  await waitForTerminalText(page, markdownWorkspace)
  assert(true, 'terminal starts in the active Markdown document directory')
  await page.keyboard.type('echo desktop-terminal-ok')
  await page.keyboard.press('Enter')
  const output = await waitForTerminalText(page, 'desktop-terminal-ok')
  assert(output.includes('desktop-terminal-ok'), 'desktop terminal executes a shell command and renders output')
  await page.locator('.module-strip button', { hasText: 'Markdown' }).click()
  await page.waitForSelector('.editor-column .ProseMirror', { timeout: 5_000 })
  await page.locator('.module-strip button', { hasText: 'Terminal' }).click()
  await page.waitForSelector('.terminal-module', { timeout: 5_000 })
  await page.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('echo terminal-survives-switch')
  await page.keyboard.press('Enter')
  await waitForTerminalText(page, 'terminal-survives-switch')
  assert(true, 'sticky terminal session survives module switching')

  await page.locator('.terminal-actions button', { hasText: 'New shell' }).click()
  await page.waitForSelector('.terminal-tabs button', { hasText: 'Shell 2' })
  await page.locator('.terminal-tab-surface:not(.module-inactive) .xterm-helper-textarea').focus()
  await page.keyboard.type('echo second-shell-ok')
  await page.keyboard.press('Enter')
  await waitForTerminalText(page, 'second-shell-ok')
  assert(true, 'terminal module runs a second concurrent shell session')
  await page.locator('.terminal-tabs button', { hasText: 'Shell 1' }).click()
  await page.locator('.terminal-tab-surface:not(.module-inactive) .xterm-helper-textarea').focus()
  await page.keyboard.type('exit')
  await page.keyboard.press('Enter')
  await waitForTerminalText(page, 'terminal exited')
  assert(true, 'desktop terminal exits cleanly')

  await page.locator('.module-strip button', { hasText: 'Remote' }).click()
  await page.waitForSelector('.remote-module', { timeout: 5_000 })
  await page.locator('input[placeholder="Profile name"]').fill('loopback refused')
  await page.locator('input[placeholder="Host"]').fill('127.0.0.1')
  await page.locator('input[placeholder="Port"]').fill('1')
  await page.locator('.remote-form button').click()
  await page.locator('.remote-profiles button', { hasText: 'Connect' }).first().click()
  await page.waitForSelector('.remote-session .xterm', { timeout: 10_000 })
  await waitForTerminalText(page, 'Connection refused')
  assert(true, 'remote module launches ssh through a desktop PTY')
  console.log('desktop terminal e2e: PASS')
} finally {
  if (browser) await browser.close().catch(() => {})
  electron.kill()
  await server.close()
}

function assert(condition, message) {
  if (!condition) throw new Error(`desktop terminal assertion failed: ${message}`)
  console.log(`desktop terminal: ${message}`)
}
