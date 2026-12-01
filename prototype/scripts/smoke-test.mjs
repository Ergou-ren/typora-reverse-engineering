import { createServer } from 'vite'
import { chromium } from 'playwright-core'

const chromePath =
  process.env.CHROME_PATH ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const server = await createServer({
  server: { host: '127.0.0.1', port: 5174, strictPort: false },
})
await server.listen()

const url = server.resolvedUrls?.local?.[0]
if (!url) throw new Error('Vite did not expose a local URL')

let browser
try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true })
  const page = await browser.newPage()
  const browserErrors = []
  page.on('pageerror', (error) => browserErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(message.text())
  })

  await page.goto(url, { waitUntil: 'networkidle' })
  await page.waitForSelector('.ProseMirror', { timeout: 10_000 })

  const heading = await page.locator('.ProseMirror h1').first().textContent()
  assert(heading?.includes('P0 structured Markdown prototype'), 'hybrid heading renders')

  await page.getByRole('button', { name: 'Source Mode' }).click()
  await page.waitForSelector('.cm-editor', { timeout: 5_000 })
  const initialSource = await page.locator('.cm-content').textContent()
  assert(
    initialSource?.includes('# P0 structured Markdown prototype'),
    'hybrid content serializes into source projection',
  )

  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n\nsource-mode-probe')
  await page.getByRole('button', { name: 'Hybrid Mode' }).click()
  await page.waitForTimeout(700)

  const hybridAfterSourceEdit = await page.locator('.ProseMirror').textContent()
  assert(
    hybridAfterSourceEdit?.includes('source-mode-probe'),
    'source edit is committed back into hybrid tree',
  )

  await page.locator('.ProseMirror').click()
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(500)
  let hybridAfterUndo = await page.locator('.ProseMirror').textContent()
  let undoRemovedSourceEdit = !hybridAfterUndo?.includes('source-mode-probe')

  if (!undoRemovedSourceEdit) {
    await page.keyboard.press('Control+Z')
    await page.waitForTimeout(500)
    hybridAfterUndo = await page.locator('.ProseMirror').textContent()
    undoRemovedSourceEdit = !hybridAfterUndo?.includes('source-mode-probe')
  }

  assert(
    undoRemovedSourceEdit,
    'hybrid undo removes the source-mode replace transaction',
  )
  assert(
    browserErrors.length === 0,
    browserErrors.length ? `browser errors: ${browserErrors.join('; ')}` : 'no browser errors',
  )

  console.log('smoke: PASS')
} finally {
  await browser?.close()
  await server.close()
}

function assert(condition, message) {
  if (!condition) throw new Error(`smoke assertion failed: ${message}`)
  console.log(`smoke: ${message}`)
}
