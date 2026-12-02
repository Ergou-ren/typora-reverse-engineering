import { writeFileSync } from 'node:fs'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
const server = await createServer({ server: { host: '127.0.0.1', strictPort: false } })
await server.listen()
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage()
const results = []

async function sourceText() {
  return page.locator('.source-editor .cm-line').allTextContents().then((lines) => lines.join('\n'))
}

try {
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' })
  await page.waitForSelector('.editor-column .ProseMirror')
  await page.getByRole('button', { name: 'token' }).click()
  await page.waitForSelector('[data-testid=token-hybrid-editor] .ProseMirror')
  results.push({
    id: 'switch-to-token-projection',
    tokenEditors: await page.locator('[data-testid=token-hybrid-editor] .ProseMirror').count(),
    mode: await page.locator('.mode-label').textContent(),
  })

  const editor = page.locator('[data-testid=token-hybrid-editor] .ProseMirror')
  await editor.click()
  await page.keyboard.press(`${modKey}+A`)
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(500)
  await page.keyboard.type('# Test **bold**', { delay: 20 })
  await page.waitForTimeout(300)
  results.push({
    id: 'token-mode-typed-structural-inline-document',
    headings: await editor.locator('h1').count(),
    strong: await editor.locator('strong').count(),
    status: await page.locator('.status-line').textContent(),
  })

  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-content')
  results.push({
    id: 'token-to-source-serialization',
    markdown: await sourceText(),
  })

  await page.getByRole('button', { name: 'hybrid' }).click()
  await page.waitForTimeout(500)
  results.push({
    id: 'token-document-reenters-milkdown-hybrid',
    headings: await page.locator('.editor-column .milkdown h1').count(),
    strong: await page.locator('.editor-column .milkdown strong').count(),
    mode: await page.locator('.mode-label').textContent(),
  })

  writeFileSync('../evidence/token-projection-integration.json', JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
} finally {
  await browser.close()
  await server.close()
}
