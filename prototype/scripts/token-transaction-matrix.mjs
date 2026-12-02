import { writeFileSync } from 'node:fs'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
const server = await createServer({ server: { host: '127.0.0.1', strictPort: false } })
await server.listen()
const url = server.resolvedUrls.local[0]
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage()
const results = []
const serialized = async () => page.locator('[data-testid=token-spike-serialized]').textContent()
const editor = () => page.locator('[data-testid=token-spike-editor] .ProseMirror')
const count = async (selector) => editor().locator(selector).count()
async function snapshot(extra = {}) {
  return {
    serialized: await serialized(),
    position: await page.locator('[data-testid=token-spike-position]').textContent(),
    syntaxNodes: await count('.md-syntax-node'),
    strong: await count('strong'),
    emphasis: await count('em'),
    links: await count('a'),
    code: await count('code'),
    ...extra,
  }
}
async function resetToEmpty() {
  await editor().click()
  await page.keyboard.press(`${modKey}+A`)
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(700)
}
async function undo() {
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(180)
}

try {
  await page.goto(url, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-testid=token-spike-editor] .ProseMirror')
  await page.waitForTimeout(400)

  await resetToEmpty()
  results.push({ id: 'clear-initial-paragraph', ...(await snapshot()) })
  await undo()
  results.push({ id: 'undo-clear-restores-fixture', ...(await snapshot()) })

  await resetToEmpty()
  await page.keyboard.type('**xy**', { delay: 30 })
  await page.waitForTimeout(1000)
  results.push({ id: 'type-complete-strong', ...(await snapshot()) })
  await undo()
  results.push({ id: 'undo-typed-strong-once-after-history-gap', ...(await snapshot()) })

  await resetToEmpty()
  await page.keyboard.type('[z](w)', { delay: 80 })
  await page.waitForTimeout(300)
  results.push({ id: 'type-complete-link', ...(await snapshot()) })

  await resetToEmpty()
  await page.keyboard.type('**incomplete', { delay: 60 })
  await page.waitForTimeout(300)
  results.push({ id: 'type-incomplete-strong-remains-literal', ...(await snapshot()) })

  writeFileSync('../evidence/token-transaction-matrix.json', JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
} finally {
  await browser.close()
  await server.close()
}
