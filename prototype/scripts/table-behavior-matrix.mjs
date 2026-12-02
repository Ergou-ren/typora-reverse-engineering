import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

const server = await createServer({ server: { host: '127.0.0.1', strictPort: false } })
await server.listen()
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
})
const page = await browser.newPage()
const url = server.resolvedUrls.local[0]
const results = []

async function freshTable() {
  await page.goto(url)
  await page.waitForSelector('.editor-column table td')
  return page.locator('.editor-column table td, .editor-column table th')
}

async function tableSnapshot() {
  const selection = await page.evaluate(() => {
    const selection = window.getSelection()
    const node = selection?.anchorNode
    const element = node?.nodeType === 1 ? node : node?.parentElement
    return {
      text: node?.textContent ?? '',
      collapsed: selection?.isCollapsed ?? true,
      inTable: Boolean(element?.closest('table')),
    }
  })
  return {
    rows: await page.locator('.editor-column table tr').count(),
    cells: await page.locator('.editor-column table td, .editor-column table th').count(),
    selection,
  }
}

let cells = await freshTable()
results.push({ id: 'initial-table', ...(await tableSnapshot()) })

await cells.nth(0).click()
await page.keyboard.press('Tab')
await page.waitForTimeout(150)
results.push({ id: 'tab-moves-next-cell', ...(await tableSnapshot()) })

await page.keyboard.press('Shift+Tab')
await page.waitForTimeout(150)
results.push({ id: 'shift-tab-moves-previous-cell', ...(await tableSnapshot()) })

cells = await freshTable()
await cells.nth((await cells.count()) - 1).click()
await page.keyboard.press('Tab')
await page.waitForTimeout(400)
results.push({ id: 'tab-at-end-adds-row', ...(await tableSnapshot()) })

cells = await freshTable()
await cells.nth(2).click()
await page.keyboard.press('Enter')
await page.waitForTimeout(200)
results.push({ id: 'enter-moves-same-column-next-row', ...(await tableSnapshot()) })

cells = await freshTable()
await cells.nth((await cells.count()) - 1).click()
await page.keyboard.press('Enter')
await page.waitForTimeout(200)
results.push({ id: 'enter-at-last-row-exits-table', ...(await tableSnapshot()) })

mkdirSync('../evidence', { recursive: true })
writeFileSync('../evidence/table-behavior-matrix.json', JSON.stringify(results, null, 2))
console.log(JSON.stringify(results, null, 2))

await browser.close()
await server.close()
