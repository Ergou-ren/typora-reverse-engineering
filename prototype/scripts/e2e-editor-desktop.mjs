import { spawn } from 'node:child_process'
import { once } from 'node:events'
import net from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import electronPath from 'electron'
import { chromium } from 'playwright-core'

async function freePort() {
  const probe = net.createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  await once(probe, 'close')
  return port
}

const debugPort = await freePort()
const workspace = mkdtempSync(path.join(os.tmpdir(), 'workbench-editor-e2e-'))
const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'workbench-editor-profile-'))
const markdownPath = path.join(workspace, 'editor.md')
writeFileSync(markdownPath, 'initial\n', 'utf8')
process.on('exit', () => {
  rmSync(workspace, { recursive: true, force: true })
  rmSync(userDataDir, { recursive: true, force: true })
})
const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: false } })
await server.listen()
const url = server.resolvedUrls?.local?.[0]
if (!url) throw new Error('Vite did not expose a local URL')
const electron = spawn(electronPath, ['.', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${userDataDir}`, markdownPath], {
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

function assertEqual(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  console.log(`desktop editor: ${label}: ${JSON.stringify(actual)}`)
}

let browser
try {
  await waitForDebuggingEndpoint()
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`)
  const page = browser.contexts()[0]?.pages()[0]
  if (!page) throw new Error('Electron page was not exposed over CDP')
  const hybrid = page.locator('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
  await hybrid.waitFor({ timeout: 15_000 })

  async function load(markdown) {
    await page.getByRole('button', { name: 'source' }).click()
    await page.waitForSelector('.source-editor .cm-content', { timeout: 5_000 })
    await page.locator('.source-editor .cm-content').click()
    await page.keyboard.press('Meta+A')
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText(markdown)
    await page.waitForTimeout(200)
    await page.getByRole('button', { name: 'hybrid' }).click()
    await hybrid.waitFor({ timeout: 5_000 })
  }
  async function focusEnd() {
    await hybrid.click()
    await page.keyboard.press('Meta+ArrowDown')
    await page.keyboard.press('End')
  }
  async function readSource() {
    await page.getByRole('button', { name: 'source' }).click()
    await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
    const text = await page.evaluate(() => Array.from(document.querySelectorAll('.source-editor .cm-line')).map((line) => line.textContent).join('\n'))
    await page.getByRole('button', { name: 'hybrid' }).click()
    await hybrid.waitFor({ timeout: 5_000 })
    return text
  }

  await load('- parent')
  await focusEnd()
  await page.keyboard.press('Tab')
  assertEqual(await readSource(), '  - parent', 'list Tab indents item')
  await focusEnd()
  await page.keyboard.press('Shift+Tab')
  assertEqual(await readSource(), '- parent', 'list Shift+Tab outdents item')

  await load('- abc\n  ')
  await focusEnd()
  await page.keyboard.press('Enter')
  assertEqual(await readSource(), '- abc\n- ', 'empty list continuation Enter creates sibling')

  await load('- parent\n  - child\n  cont')
  await focusEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x')
  assertEqual(await readSource(), '- parent\n  - child\n  cont\n  - x', 'nested continuation Enter uses nearest level')

  await load('> abc')
  await focusEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x')
  assertEqual(await readSource(), '> abc\n>\n> x', 'quote Enter continues through empty quote line')

  await load('> ')
  await focusEnd()
  await page.keyboard.press('Enter')
  assertEqual(await readSource(), '', 'empty quote Enter exits quote')

  await load('> abc')
  await hybrid.click()
  await page.keyboard.press('Meta+ArrowUp')
  await page.keyboard.press('Backspace')
  assertEqual(await readSource(), 'abc', 'quote start Backspace removes marker')

  await load('>> child')
  await focusEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x')
  assertEqual(await readSource(), '>> child\n>>\n>> x', 'nested quote Enter preserves level')

  await load('> first\n> second')
  await focusEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x')
  assertEqual(await readSource(), '> first\n> second\n>\n> x', 'multiline quote Enter preserves quote separator shape')

  await load('- parent\n  > quote')
  await focusEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x')
  assertEqual(await readSource(), '- parent\n  > quote\n  >\n  > x', 'list quote Enter preserves indented quote shape')


  await load('- parent\n  > quote\n  > ')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)))
    view.focus()
  })
  await page.keyboard.press('Backspace')
  await page.keyboard.type('x')
  assertEqual(await readSource(), '- parent\n  > quotex', 'empty list quote Backspace returns to previous quote end')

  await load('> **abc\n> def**')
  if (await hybrid.locator('strong').count() < 1) throw new Error('quote softbreak inline strong did not render')
  console.log('desktop editor: quote softbreak spans inline strong')

  await load('- **abc\n  def**')
  if (await hybrid.locator('strong').count() < 1) throw new Error('list softbreak inline strong did not render')
  console.log('desktop editor: list softbreak spans inline strong')

  await load('- [abc\n  ](u) tail')
  if (await hybrid.locator('a').count() < 1) throw new Error('list softbreak inline link did not render')
  console.log('desktop editor: list softbreak spans inline link')

  await load('>> [ab\n>> cd](https://example.com)')
  if (await hybrid.locator('a').count() < 1) throw new Error('quote softbreak inline link did not render')
  console.log('desktop editor: quote softbreak spans inline link')

  await load('| A |\n| --- |\n| x |')
  await focusEnd()
  await page.keyboard.type('**ab')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('cd**')
  assertEqual(await readSource(), '| A |\n| --- |\n| x**ab<br />cd** |', 'table Shift+Enter inserts br preserving inline strong')

  console.log('desktop editor e2e: PASS')
} finally {
  if (browser) await browser.close().catch(() => {})
  electron.kill('SIGKILL')
  await Promise.race([once(electron, 'exit'), new Promise((resolve) => setTimeout(resolve, 2000))])
  await server.close()
  rmSync(workspace, { recursive: true, force: true })
  rmSync(userDataDir, { recursive: true, force: true })
}
