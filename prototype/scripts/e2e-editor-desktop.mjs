import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import electronPath from 'electron'
import { chromium } from 'playwright-core'
import { HARNESS_READY_TIMEOUT } from './browser-harness-utils.mjs'

const workspace = mkdtempSync(path.join(os.tmpdir(), 'workbench-editor-e2e-'))
let userDataDir = null
let electronStarted = false
process.on('exit', () => {
  if (electronStarted) return
  rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  if (userDataDir) rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
userDataDir = mkdtempSync(path.join(os.tmpdir(), 'workbench-editor-profile-'))
const markdownPath = path.join(workspace, 'editor.md')
writeFileSync(markdownPath, '\nafter', 'utf8')
const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: false } })
await server.listen()
const url = server.resolvedUrls?.local?.[0]
if (!url) throw new Error('Vite did not expose a local URL')
const electron = spawn(electronPath, ['.', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, markdownPath], {
  env: { ...process.env, VITE_DEV_SERVER_URL: url, ELECTRON_ENABLE_LOGGING: 'true' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
electronStarted = true
const electronExit = once(electron, 'exit').then(() => true, () => true)
let electronLog = ''
electron.stdout.on('data', (data) => { electronLog += data.toString() })
electron.stderr.on('data', (data) => { electronLog += data.toString() })

function profileDiagnostics() {
  if (!userDataDir || !existsSync(userDataDir)) return 'profile directory missing'
  const rows = []
  const walk = (dir, depth) => {
    if (rows.length >= 40 || depth > 2) return
    for (const entry of readdirSync(dir)) {
      if (rows.length >= 40) return
      const full = path.join(dir, entry)
      const rel = path.relative(userDataDir, full)
      try {
        const stat = statSync(full)
        rows.push(`${rel}${stat.isDirectory() ? '/' : ` (${stat.size} bytes)`}`)
        if (stat.isDirectory()) walk(full, depth + 1)
      } catch {}
    }
  }
  walk(userDataDir, 0)
  return rows.length ? rows.join('\n') : 'profile directory empty'
}

async function waitForDebuggingEndpoint() {
  const timeout = 30_000
  const deadline = Date.now() + timeout
  const portFile = path.join(userDataDir, 'DevToolsActivePort')
  while (Date.now() < deadline) {
    try {
      if (existsSync(portFile)) {
        const [port] = readFileSync(portFile, 'utf8').split('\n')
        const response = await fetch(`http://127.0.0.1:${port}/json/version`)
        if (response.ok) return Number(port)
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Electron debugging endpoint did not start after ${timeout}ms\nelectron exitCode=${electron.exitCode} signal=${electron.signalCode} killed=${electron.killed}\nprofile=${userDataDir}\n${profileDiagnostics()}\nelectron log:\n${electronLog || '(empty)'}`)
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  console.log(`desktop editor: ${label}: ${JSON.stringify(actual)}`)
}

let browser
try {
  const debugPort = await waitForDebuggingEndpoint()
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`)
  const page = browser.contexts()[0]?.pages()[0]
  if (!page) throw new Error('Electron page was not exposed over CDP')
  const hybrid = page.locator('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
  const cdp = await page.context().newCDPSession(page)
  await hybrid.waitFor({ timeout: HARNESS_READY_TIMEOUT })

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
  async function setCaretAfterText(text) {
    await page.evaluate((targetText) => {
      const view = window.__markdownHybridView
      let target = null
      view.state.doc.descendants((node, pos) => {
        if (target !== null || !node.isText || !node.text?.includes(targetText)) return true
        target = pos + node.text.indexOf(targetText) + targetText.length
        return false
      })
      if (target === null) throw new Error(`text not found: ${targetText}`)
      const Selection = view.state.selection.constructor
      view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
      view.focus()
    }, text)
  }

  async function selectFromAfterTextToDocumentEnd(text) {
    await page.evaluate((targetText) => {
      const view = window.__markdownHybridView
      let start = null
      view.state.doc.descendants((node, pos) => {
        if (start === null && node.isText && node.text?.includes(targetText)) start = pos + node.text.indexOf(targetText) + targetText.length
        return true
      })
      const Selection = view.state.selection.constructor
      view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, view.state.doc.content.size - 1)))
      view.focus()
    }, text)
  }

  async function selectFromAfterTextThroughText(startText, endText, endCharacters = endText.length) {
    await page.evaluate(([startTarget, endTarget, endLength]) => {
      const view = window.__markdownHybridView
      let start = null
      let end = null
      view.state.doc.descendants((node, pos) => {
        if (!node.isText) return true
        if (start === null && node.text?.includes(startTarget)) start = pos + node.text.indexOf(startTarget) + startTarget.length
        if (end === null && node.text?.includes(endTarget)) end = pos + node.text.indexOf(endTarget) + endLength
        return true
      })
      if (start === null || end === null) throw new Error(`selection text not found: ${startTarget}/${endTarget}`)
      const Selection = view.state.selection.constructor
      view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, end)))
      view.focus()
    }, [startText, endText, endCharacters])
  }

  async function selectWholeDocumentContent() {
    await hybrid.click()
    await page.keyboard.press('Meta+A')
  }

  async function collapseCaretBeforeText(text) {
    await page.evaluate((targetText) => {
      const view = window.__markdownHybridView
      let target = null
      view.state.doc.descendants((node, pos) => {
        if (target !== null || !node.isText || !node.text?.includes(targetText)) return true
        target = pos + node.text.indexOf(targetText)
        return false
      })
      if (target === null) throw new Error(`text not found: ${targetText}`)
      const Selection = view.state.selection.constructor
      view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
      view.focus()
    }, text)
  }

  async function collapseCaretAtPosition(position) {
    await page.evaluate((target) => {
      const view = window.__markdownHybridView
      const Selection = view.state.selection.constructor
      view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
      view.focus()
    }, position)
  }

  async function selectTextSpan(startText, endText) {
    await page.evaluate(([startTarget, endTarget]) => {
      const view = window.__markdownHybridView
      let start = null
      let end = null
      view.state.doc.descendants((node, pos) => {
        if (!node.isText) return true
        if (start === null && node.text?.includes(startTarget)) start = pos + node.text.indexOf(startTarget)
        if (end === null && node.text?.includes(endTarget)) end = pos + node.text.indexOf(endTarget) + endTarget.length
        return true
      })
      if (start === null || end === null) throw new Error(`selection text not found: ${startTarget}/${endTarget}`)
      const Selection = view.state.selection.constructor
      view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, end)))
      view.focus()
    }, [startText, endText])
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

  await collapseCaretAtPosition(1)
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(250)
  await selectTextSpan('a', 'r')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~~~\n**after**', 'transient strike template does not raw-fence following content')

  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-content', { timeout: 5_000 })
  await page.locator('.source-editor .cm-content').click()
  await page.keyboard.press('Meta+A')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('after')
  await page.waitForTimeout(250)
  await page.getByRole('button', { name: 'hybrid' }).click()
  await hybrid.waitFor({ timeout: 5_000 })
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '\nafter', 'source editing preserves leading newline')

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
  const quoteLinkDetails = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.editor-column [data-testid=token-hybrid-editor] .ProseMirror a'))
      .map((anchor) => ({ text: anchor.textContent, href: anchor.getAttribute('href') })),
  )
  if (JSON.stringify(quoteLinkDetails) !== JSON.stringify([
    { text: 'ab', href: 'https://example.com' },
    { text: 'cd', href: 'https://example.com' },
  ])) throw new Error(`quote softbreak inline link details mismatch: ${JSON.stringify(quoteLinkDetails)}`)
  console.log(`desktop editor: quote softbreak spans inline link: ${JSON.stringify(quoteLinkDetails)}`)

  await load('````\n~~~\n9. literal\n`````')
  if (await hybrid.locator('.token-spike-code-block').count() !== 1 || await hybrid.locator('.token-spike-list-item').count() !== 0) {
    throw new Error('mismatched fence marker did not keep list-like content inside code')
  }
  console.log('desktop editor: mismatched fence marker keeps list-like content inside code')

  await load('**abc\n~~~\ndef**\n~~~')
  if (await hybrid.locator('strong').count() !== 0) throw new Error('paragraph fenced content closed inline strong')
  console.log('desktop editor: paragraph fenced content does not close inline strong')

  await load('> **abc\n> ~~~\n> def**\n> ~~~')
  if (await hybrid.locator('strong').count() !== 0) throw new Error('quote fenced content closed inline strong')
  console.log('desktop editor: quote fenced content does not close inline strong')

  await load('| A | B |\n| --- | --- |\n| x | y |')
  await selectTextSpan('x', 'y')
  await page.keyboard.press('Shift+Enter')
  assertEqual(await readSource(), '| A | B |\n| --- | --- |\n| x | y |', 'cross-cell Shift+Enter preserves table structure')

  await load('~~~\n| A |\n| --- |\n| x |\n~~~')
  await setCaretAfterText('x')
  await page.keyboard.press('Shift+Enter')
  assertEqual(await readSource(), '~~~\n| A |\n| --- |\n| x\n |\n~~~', 'Shift+Enter inside fenced pipe text inserts newline')

  await load('| A | B |\n| - | - |\n| x |')
  await hybrid.locator('.token-spike-table-cell-virtual').first().click()
  await page.keyboard.press('Shift+Enter')
  assertEqual(await readSource(), '| A | B |\n| - | - |\n| x |', 'virtual-cell Shift+Enter does not write outside pipe')

  await load('| A |\n| --- |\n| x |')
  await focusEnd()
  await page.keyboard.type('**ab')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('cd**')
  assertEqual(await readSource(), '| A |\n| --- |\n| x**ab<br />cd** |', 'table Shift+Enter inserts br preserving inline strong')

  await load('| A |\n| --- |\n| x**ab<br />cd** |')
  const brVisual = await page.evaluate(() => {
    const editor = document.querySelector('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
    const end = editor?.querySelector('[data-roles~="html-break-end"]')
    const cell = Array.from(editor?.querySelectorAll('.token-spike-table-cell') ?? []).find((element) => element.textContent?.includes('ab') && element.textContent?.includes('cd'))
    if (!editor || !end || !cell) return null
    const texts = []
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.trim()) texts.push(walker.currentNode)
    }
    const rectFor = (node) => {
      if (!node) return null
      const range = document.createRange()
      range.selectNodeContents(node)
      return range.getClientRects()[0]
    }
    const before = rectFor(texts.find((node) => node.textContent.includes('ab')))
    const after = rectFor(texts.find((node) => node.textContent.includes('cd')))
    return {
      atoms: editor.querySelectorAll('[data-roles~="html-break"]').length,
      pseudoDisplay: getComputedStyle(end, '::after').display,
      beforeY: before?.y ?? 0,
      afterY: after?.y ?? 0,
    }
  })
  if (!brVisual || brVisual.atoms !== 6 || brVisual.pseudoDisplay !== 'block' || brVisual.afterY <= brVisual.beforeY) {
    throw new Error(`table br did not render as a visual line break: ${JSON.stringify(brVisual)}`)
  }
  console.log(`desktop editor: table br renders as visual line break: ${JSON.stringify(brVisual)}`)

  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let target = null
    view.state.doc.descendants((node, pos) => {
      if (target === null && node.type.name === 'mdSyntax' && node.attrs.roles.includes('html-break')) target = pos + 1
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
    view.focus()
  })
  await page.waitForTimeout(250)
  const brActive = await page.evaluate(() => {
    const end = document.querySelector('[data-roles~="html-break-end"]')
    return {
      activeAtoms: document.querySelectorAll('[data-roles~="html-break"].md-syntax-active').length,
      pseudoDisplay: end ? getComputedStyle(end, '::after').display : '',
    }
  })
  if (brActive.activeAtoms !== 6 || brActive.pseudoDisplay !== 'none') {
    throw new Error(`active table br did not expand source cleanly: ${JSON.stringify(brActive)}`)
  }
  console.log(`desktop editor: active table br expands source without visual break: ${JSON.stringify(brActive)}`)

  await load('x<br /><br />y')
  const adjacentBrVisual = await page.evaluate(() => {
    const editor = document.querySelector('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
    const rectForText = (target) => {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const index = walker.currentNode.textContent?.indexOf(target) ?? -1
        if (index < 0) continue
        const range = document.createRange()
        range.setStart(walker.currentNode, index)
        range.setEnd(walker.currentNode, index + target.length)
        return range.getClientRects()[0]
      }
      return null
    }
    const before = rectForText('x')
    const after = rectForText('y')
    return {
      breakEnds: editor?.querySelectorAll('[data-roles~="html-break-end"]').length ?? 0,
      deltaY: (after?.y ?? 0) - (before?.y ?? 0),
    }
  })
  if (adjacentBrVisual.breakEnds !== 2 || adjacentBrVisual.deltaY <= 34) {
    throw new Error(`adjacent br markers did not render a blank visual line: ${JSON.stringify(adjacentBrVisual)}`)
  }
  console.log(`desktop editor: adjacent br markers render blank visual line: ${JSON.stringify(adjacentBrVisual)}`)

  await load('x**ab<br />cd**')
  await setCaretAfterText('a')
  await page.waitForTimeout(200)
  const outerStrongBrState = await page.evaluate(() => {
    const end = document.querySelector('[data-roles~="html-break-end"]')
    return {
      activeHtmlAtoms: document.querySelectorAll('[data-roles~="html-break"].md-syntax-active').length,
      pseudoDisplay: end ? getComputedStyle(end, '::after').display : '',
    }
  })
  if (outerStrongBrState.activeHtmlAtoms !== 0 || outerStrongBrState.pseudoDisplay !== 'block') {
    throw new Error(`outer strong activation disturbed inner br rendering: ${JSON.stringify(outerStrongBrState)}`)
  }
  console.log(`desktop editor: outer strong activation preserves inner br visual break: ${JSON.stringify(outerStrongBrState)}`)

  await load('before\n\n    code<br>line\n    next **literal**\n\nafter')
  await page.waitForTimeout(300)
  const indentedCodeState = await page.evaluate(() => ({
    source: window.__markdownHybridView?.getMarkdown(),
    codeBlocks: document.querySelectorAll('.token-spike-code-block').length,
    codeLines: document.querySelectorAll('.token-spike-code-line').length,
    htmlBreakAtoms: document.querySelectorAll('.token-hybrid-editor [data-roles~="html-break"]').length,
    strong: document.querySelectorAll('.token-hybrid-editor strong').length,
  }))
  if (indentedCodeState.codeBlocks !== 1 || indentedCodeState.codeLines !== 2 || indentedCodeState.htmlBreakAtoms !== 0 || indentedCodeState.strong !== 0) {
    throw new Error(`indented code did not render as literal code block: ${JSON.stringify(indentedCodeState)}`)
  }
  await setCaretAfterText('next **lit')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  const indentedEnterSource = await page.evaluate(() => window.__markdownHybridView?.getMarkdown())
  if (indentedEnterSource !== 'before\n\n    code<br>line\n    next **lit\n    eral**\n\nafter') {
    throw new Error(`indented code Enter did not preserve indentation: ${JSON.stringify(indentedEnterSource)}`)
  }
  console.log(`desktop editor: indented code renders literally and Enter preserves indentation: ${JSON.stringify(indentedEnterSource)}`)

  const yamlTableSource = '---\ntitle: name\n~~~\n---\n\n| A | B |\n| - | - |\n| x | y |'
  await load(yamlTableSource)
  await selectTextSpan('x', 'y')
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(350)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), yamlTableSource, 'YAML fence cross-cell Shift+Enter preserves table')

  await load('~~~\n| x |\n~~~')
  await setCaretAfterText('| x |')
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(350)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~~\n| x |\n\n~~~', 'fenced pipe line Shift+Enter does not create table')

  await load('> ~~~\n>> ~~~\n> **inside**\n> ~~~')
  await page.waitForTimeout(300)
  const nestedQuoteFenceStrong = await page.evaluate(() => document.querySelectorAll('.token-hybrid-editor strong').length)
  if (nestedQuoteFenceStrong !== 0) throw new Error(`nested quote fence allowed inner strong: ${nestedQuoteFenceStrong}`)
  console.log('desktop editor: nested quote fence keeps inner emphasis literal')

  await load('~~~\n| A |\n| - |\n| x |\n~~~')
  await setCaretAfterText('x')
  await page.waitForTimeout(300)
  const fencedTableUi = await page.evaluate(async () => ({
    toolbars: document.querySelectorAll('[data-testid=table-context-toolbar]').length,
    copyTable: await window.__markdownHybridView.copyTable(),
  }))
  if (fencedTableUi.toolbars !== 0 || fencedTableUi.copyTable !== false) {
    throw new Error(`fenced table text exposed table UI: ${JSON.stringify(fencedTableUi)}`)
  }
  console.log(`desktop editor: fenced pipe text has no table toolbar or copy: ${JSON.stringify(fencedTableUi)}`)

  await load('    | h |\n    | - |\n    | x |')
  await setCaretAfterText('x')
  await page.waitForTimeout(250)
  const indentedTableUi = await page.evaluate(async () => ({
    copyTable: await window.__markdownHybridView.copyTable(),
    deleteTable: window.__markdownHybridView.runTableCommand('table-delete'),
    source: window.__markdownHybridView.getMarkdown(),
  }))
  if (indentedTableUi.copyTable !== false || indentedTableUi.deleteTable !== false || indentedTableUi.source !== '    | h |\n    | - |\n    | x |') {
    throw new Error(`indented table code exposed table commands: ${JSON.stringify(indentedTableUi)}`)
  }
  console.log('desktop editor: indented table-shaped code has no table commands')

  await load('   abc')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let target = null
    view.state.doc.descendants((node, pos) => {
      if (target === null && node.isText && node.text?.includes('abc')) target = pos
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
    view.focus()
  })
  await page.keyboard.type(' ', { delay: 35 })
  await page.waitForTimeout(450)
  const fourthSpaceState = await page.evaluate(() => ({
    source: window.__markdownHybridView.getMarkdown(),
    codeBlocks: document.querySelectorAll('.token-hybrid-editor .token-spike-code-block').length,
  }))
  if (fourthSpaceState.source !== '    abc' || fourthSpaceState.codeBlocks !== 1) {
    throw new Error(`fourth space did not retokenize indented code: ${JSON.stringify(fourthSpaceState)}`)
  }
  console.log(`desktop editor: fourth space retokenizes indented code: ${JSON.stringify(fourthSpaceState)}`)

  await load('    first\n      indented\n    next **literal**')
  await page.waitForTimeout(250)
  const extraIndentState = await page.evaluate(() => ({
    codeBlocks: document.querySelectorAll('.token-hybrid-editor .token-spike-code-block').length,
    strong: document.querySelectorAll('.token-hybrid-editor strong').length,
  }))
  if (extraIndentState.codeBlocks !== 1 || extraIndentState.strong !== 0) throw new Error(`extra-indented lines broke code block: ${JSON.stringify(extraIndentState)}`)
  console.log('desktop editor: extra-indented lines stay in one code block')

  for (const [markdown, label] of [
    ['`<!--` <br>after', 'br after inline-code comment tokenizes'],
    ['paragraph\n    x<br>y', 'br in paragraph continuation tokenizes'],
  ]) {
    await load(markdown)
    await page.waitForTimeout(250)
    const brState = await page.evaluate(() => ({
      atoms: document.querySelectorAll('.token-hybrid-editor [data-roles~="html-break"]').length,
      codeBlocks: document.querySelectorAll('.token-hybrid-editor .token-spike-code-block').length,
    }))
    if (brState.atoms !== 4 || (label.includes('continuation') && brState.codeBlocks !== 0)) {
      throw new Error(`${label} failed: ${JSON.stringify(brState)}`)
    }
    console.log(`desktop editor: ${label}`)
  }

  await load('before\n\n\tcode<br>line\n\tafter **literal**\n\nafter')
  await page.waitForTimeout(250)
  const tabCodeState = await page.evaluate(() => ({
    source: window.__markdownHybridView.getMarkdown(),
    codeBlocks: document.querySelectorAll('.token-hybrid-editor .token-spike-code-block').length,
    strong: document.querySelectorAll('.token-hybrid-editor strong').length,
    atoms: document.querySelectorAll('.token-hybrid-editor [data-roles~="html-break"]').length,
  }))
  if (tabCodeState.codeBlocks !== 1 || tabCodeState.strong !== 0 || tabCodeState.atoms !== 0) {
    throw new Error(`tab-indented code did not render literally: ${JSON.stringify(tabCodeState)}`)
  }
  console.log('desktop editor: tab-indented code renders literally')

  await load('> ~~~\n> code\n\nafter **bold**\n\n| A |\n| - |\n| x |')
  await page.waitForTimeout(250)
  const quoteFenceBoundary = await page.evaluate(() => ({
    strong: document.querySelectorAll('.token-hybrid-editor strong').length,
    tables: document.querySelectorAll('.token-hybrid-editor .token-spike-table').length,
  }))
  if (quoteFenceBoundary.strong !== 1 || quoteFenceBoundary.tables !== 1) throw new Error(`quote fence did not end with quote: ${JSON.stringify(quoteFenceBoundary)}`)
  console.log('desktop editor: unclosed quote fence ends when quote ends')

  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**abc**', 'Mod+B wraps selection in strong')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'Mod+B unwraps strong selection')

  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '*abc*', 'Mod+I wraps selection in emphasis')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'Mod+I unwraps emphasis selection')

  await load('')
  await focusEnd()
  await page.keyboard.press('Meta+i')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '*x*', 'Mod+I empty selection creates emphasis template')

  await load('~~~\nabc\n~~~')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~~\nabc\n~~~', 'format shortcuts ignore fenced code')

  await load('abc\n\ndef')
  await selectTextSpan('a', 'f')
  await page.keyboard.press('Meta+b')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc\n\ndef', 'format shortcuts ignore cross-block selection')

  await load('> ~~~\n> abc\n> ~~~')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '> ~~~\n> abc\n> ~~~', 'format shortcuts ignore quoted fenced code')

  await load('<pre>\nabc\n</pre>')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '<pre>\nabc\n</pre>', 'format shortcuts ignore HTML block')

  await load('abc\ndef')
  await selectTextSpan('a', 'f')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**abc\ndef**', 'Mod+B wraps soft-wrapped paragraph lines')

  await load('* * *')
  await page.waitForTimeout(300)
  assertEqual(await hybrid.locator('.token-spike-thematic-break').count(), 1, 'spaced star run renders thematic break')

  await load('**** ')
  await page.waitForTimeout(300)
  assertEqual(await hybrid.locator('.token-spike-thematic-break').count(), 0, 'strong template with trailing space stays editable')

  await load('')
  await focusEnd()
  await page.keyboard.press('Meta+b')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**x**', 'Mod+B empty selection creates strong template')

  await load('**abc**')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '***abc***', 'Mod+I inside strong nests emphasis')

  await load('`*abc*`')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`*abc*`', 'Mod+I ignores inline code')

  await load('_abc_')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'Mod+I unwraps underscore emphasis')

  await load('*')
  await focusEnd()
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '*', 'Mod+I at star end does not create thematic break')

  await load('abc def')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let start = null
    view.state.doc.descendants((node, pos) => {
      if (start === null && node.isText && node.text?.includes('abc def')) start = pos + node.text.indexOf('abc def')
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, start + 4)))
    view.focus()
  })
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**abc** def', 'Mod+B keeps trailing space outside delimiter')

  await load('foo_bar_baz')
  await selectTextSpan('bar', 'bar')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'foo_*bar*_baz', 'Mod+I preserves literal intraword underscores')

  await load('__abc__')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '__*abc*__', 'Mod+I inside underscore strong nests emphasis')

  await load('**abc**')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(250)
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**abc**', 'Mod+I twice inside strong roundtrips')

  await load('`abc`')
  await collapseCaretBeforeText('a')
  await page.keyboard.press('Meta+i')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`abc`', 'format shortcuts ignore inline code start boundary')

  await load('abc*')
  await focusEnd()
  await page.keyboard.press('Meta+i')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc**x*', 'Mod+I after text star creates emphasis template')

  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(250)
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'Mod+B formatting undo restores plain text')
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**abc**', 'Mod+B formatting redo restores strong')

  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(250)
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  await page.getByRole('button', { name: 'hybrid' }).click()
  await hybrid.waitFor({ timeout: 5_000 })
  await hybrid.click()
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'projection switch preserves formatting undo')

  await page.evaluate(() => navigator.clipboard.writeText('https://example.com/x?y=1'))
  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+k')
  await page.waitForTimeout(600)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '[abc](https://example.com/x?y=1)', 'Mod+K uses URL clipboard as link destination')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '[x](https://example.com/x?y=1)', 'Mod+K keeps link label selected')

  await load('> ~~~js\n> abc\n> ~~~')
  await selectTextSpan('j', 's')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '> ~~~js\n> abc\n> ~~~', 'Mod+B ignores quoted fence info line')

  await load('> <pre>\n> abc\n> </pre>')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '> <pre>\n> abc\n> </pre>', 'Mod+B ignores quoted HTML block')

  await load('<pre>\n**abc**\n</pre>')
  assertEqual(await hybrid.locator('strong').count(), 0, 'HTML block inline markup stays literal')

  await load('abc\n def')
  await selectTextSpan('a', 'f')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**abc\n def**', 'Mod+B wraps indented soft-wrap continuation')

  await load('abc\n\n~~~\ndef\n~~~')
  await selectTextSpan('a', 'f')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc\n\n~~~\ndef\n~~~', 'Mod+B ignores cross-fence selection')

  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(250)
  await page.keyboard.press('End')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(250)
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**abc**', 'typing after formatting undoes separately')

  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`abc`', 'Ctrl+Backquote wraps inline code')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'Ctrl+Backquote unwraps inline code')

  await load('*foo_bar_baz*')
  await selectTextSpan('b', 'r')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '*foo_bar_baz*', 'Mod+I preserves literal underscores inside emphasis')

  await load('**a *b* c**')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '***a *b* c***', 'Mod+I nests around strong without unwrapping it')

  await load('`abc\ndef`')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`abc\ndef`', 'format shortcuts ignore multiline inline code')

  await page.evaluate(() => navigator.clipboard.writeText('https://example.com/a(b)'))
  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+k')
  await page.waitForTimeout(600)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '[abc](https://example.com/a(b))', 'Mod+K preserves balanced URL parentheses')

  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~abc~~', 'Ctrl+Shift+Backquote wraps strikethrough')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'Ctrl+Shift+Backquote unwraps strikethrough')

  await load('> <pre>\n> abc\n> </pre>')
  await setCaretAfterText('a')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '> <pre>\n> a\n> bc\n> </pre>', 'Enter inside quoted HTML continues quote prefix')

  await load('`abc` xyz')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(300)
  const unwrapSelection = await page.evaluate(() => {
    const view = window.__markdownHybridView
    return view ? {
      source: view.getMarkdown(),
      text: view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '\n'),
    } : null
  })
  if (!unwrapSelection || unwrapSelection.source !== 'abc xyz' || unwrapSelection.text !== 'abc') throw new Error(`inline code unwrap selection wrong: ${JSON.stringify(unwrapSelection)}`)

  await load('`')
  await collapseCaretBeforeText('`')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`` ` ``', 'Ctrl+Backquote wraps single backtick with boundary spaces')

  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(250)
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(250)
  await page.keyboard.press('Meta+y')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**abc**', 'Mod+Y redoes formatting')

  await load('> ~~~js\n> abc\n> ~~~')
  await selectTextSpan('j', 's')
  await page.keyboard.press('Meta+k')
  await page.waitForTimeout(300)
  assertEqual(await page.locator('.command-palette').count(), 0, 'Mod+K in raw context does not open command palette')

  await load('*a **b** c*')
  await selectTextSpan('b', 'b')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '*a **b** c*', 'Mod+I does not delete nested strong delimiters')

  await load('*abc\ndef*')
  await selectTextSpan('abc', 'def')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc\ndef', 'Mod+I unwraps emphasis across softbreak')

  await load('~~~\n`\n~~~\nplain`')
  await selectTextSpan('p', 'n')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~~\n`\n~~~\n**plain**`', 'fence backtick does not block outside formatting')

  await load('~~one~~ and ~~two~~')
  await selectTextSpan('one', 'two')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~one and two~~', 'strike shortcut across separate constructs merges strike')

  await load('~~~~\ncode\n~~~~')
  assertEqual(await hybrid.locator('.token-spike-code-block').count(), 1, 'legal four-tilde fence remains code block')

  await load('abc xyz')
  await page.evaluate(() => {
    let release
    const pending = new Promise((resolve) => { release = resolve })
    Object.defineProperty(navigator.clipboard, 'readText', { configurable: true, value: () => pending })
    window.__resolveClipboardRead = release
  })
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+k')
  await selectTextSpan('x', 'z')
  await page.evaluate(() => window.__resolveClipboardRead('https://example.com'))
  await page.waitForTimeout(500)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '[abc](https://example.com) xyz', 'Mod+K uses selection from key press time')

  await load('`` ` ``')
  await selectTextSpan('`', '`')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`', 'Ctrl+Backquote unwraps spaced single-backtick code')

  await load('```\n~~~~\n```')
  assertEqual(await hybrid.locator('.token-spike-code-block').count(), 1, 'four-tilde line inside backtick fence stays code content')
  await load('~~~\ncode\n~~~~')
  assertEqual(await hybrid.locator('.token-spike-code-block').count(), 1, 'three-tilde fence closes with four tildes')

  await load('***a*** b ***c***')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '***a** b **c***', 'Mod+I across separate constructs merges emphasis')

  await load('# *abc*')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '# abc', 'Mod+I unwraps emphasis in heading')

  await load('~ ~~one~~ and ~~two~~')
  await selectTextSpan('~', 'two')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~\\~ one and two~~', 'strike merge escapes leading literal tilde')
  assertEqual(await hybrid.locator('.token-spike-code-block').count(), 0, 'strike merge does not create fence')

  await load('`')
  await collapseCaretAtPosition(await page.evaluate(() => window.__markdownHybridView.state.doc.content.size))
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`', 'Ctrl+Backquote next to backtick does not create fence')

  await load('~~~~\ncode\n~~~~\n\n')
  await collapseCaretAtPosition(await page.evaluate(() => window.__markdownHybridView.state.doc.content.size))
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~~~\ncode\n~~~~\n\n~~~~', 'transient strike template after existing fence')
  assertEqual(await hybrid.locator('.token-spike-code-block').count(), 1, 'existing four-tilde fence remains code block')

  await load('__abc__')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'Mod+B unwraps underscore strong')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '**abc**', 'Mod+B rewraps after underscore strong unwrap')

  await load('')
  await focusEnd()
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(250)
  await collapseCaretAtPosition(1)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '\n\n~~~~', 'editing before strike template remaps transient state')
  assertEqual(await hybrid.locator('.token-spike-code-block').count(), 0, 'remapped strike template stays paragraph')

  await load('**bold** and *em*')
  await selectTextSpan('b', 'em')
  await page.keyboard.press('Meta+\\')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'bold and em', 'Mod+Backslash clears strong and emphasis')

  await load('<u>under</u> and `code`')
  await selectTextSpan('u', 'code')
  await page.keyboard.press('Meta+\\')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'under and code', 'Mod+Backslash clears underline and inline code')

  await load('[abc](https://example.com)')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+\\')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'Mod+Backslash clears link formatting')

  await load('abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+u')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '<u>abc</u>', 'Mod+U wraps underline')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Meta+u')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'Mod+U unwraps underline')

  await load('')
  await focusEnd()
  await page.keyboard.press('Meta+u')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '<u>x</u>', 'Mod+U empty selection creates underline template')

  await load('')
  await focusEnd()
  await page.keyboard.press('Control+Backquote')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`x`', 'Ctrl+Backquote empty selection creates inline-code template')

  await load('')
  await focusEnd()
  await page.keyboard.press('Control+Shift+Backquote')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~x~~', 'Ctrl+Shift+Backquote empty selection creates strike template')

  await load('**见 ![logo](a.png) \\* ==mark== [^1] :smile:**')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 1, view.state.doc.content.size - 1)))
    view.focus()
  })
  await page.keyboard.press('Meta+\\')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '见 ![logo](a.png) \\* ==mark== [^1] :smile:', 'clear formatting preserves nested non-clearable syntax')

  await load('~~one~~ and ~~two~~ ~')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let start = null
    let end = null
    view.state.doc.descendants((node, pos) => {
      if (!node.isText) return true
      if (start === null && node.text.includes('one')) start = pos + node.text.indexOf('one')
      if (node.text.endsWith('~')) end = pos + node.text.length
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, end)))
    view.focus()
  })
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~one and two \\~~~', 'strike merge escapes trailing literal tilde')

  await load('*abc* def')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let start = null
    let end = null
    view.state.doc.descendants((node, pos) => {
      if (!node.isText) return true
      if (start === null && node.text.includes('abc')) start = pos + node.text.indexOf('abc')
      if (node.text.includes(' def')) end = pos + 1
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, end)))
    view.focus()
  })
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '*abc* def', 'Mod+I merge keeps trailing space outside delimiter')

  for (const source of [
    '[abc](https://example.com "title")',
    "[abc](https://example.com 'title')",
    '[abc](https://example.com (title))',
  ]) {
    await load(source)
    assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), source, 'inline link title round-trips')
    assertEqual(await hybrid.locator('a').count(), 1, 'inline link title renders as link')
    assertEqual(await hybrid.locator('a').first().getAttribute('title'), 'title', 'inline link title exposes tooltip')
  }

  await load('abc')
  await setCaretAfterText('abc')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(250)
  await setCaretAfterText('abc')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(250)
  await collapseCaretBeforeText('~~~~')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  assertEqual(await hybrid.locator('.token-spike-code-block').count(), 0, 'ordinary input before strike template keeps remapped template')

  await load('')
  await focusEnd()
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(250)
  await selectTextSpan('~~~~', '~~~~')
  await page.evaluate(() => navigator.clipboard.writeText('~~~~\ncode\n~~~~'))
  await page.keyboard.press('Meta+v')
  await page.waitForTimeout(350)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~~~\ncode\n~~~~', 'pasting real fence over template replaces it')
  assertEqual(await hybrid.locator('.token-spike-code-block').count(), 1, 'pasted four-tilde fence becomes code block')

  await load('')
  await focusEnd()
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(250)
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(200)
  await collapseCaretBeforeText('~~~~')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  assertEqual(await hybrid.locator('.token-spike-code-block').count(), 0, 'noop redo preserves strike template')

  await load('| ` | **abc** | ` |\n| - | - | - |')
  await selectTextSpan('abc', 'abc')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| ` | abc | ` |\n| - | - | - |', 'table cell backticks do not pair across cells')

  for (const source of [
    '![logo](a.png "title")',
    "![logo](a.png 'title')",
    '![logo](a.png (title))',
  ]) {
    await load(source)
    assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), source, 'inline image title round-trips')
    assertEqual(await hybrid.locator('.token-spike-image').count(), 1, 'inline image title renders as image')
    assertEqual(await hybrid.locator('.token-spike-image').first().getAttribute('title'), 'title', 'inline image title exposes tooltip')
  }

  await load('**a ^b** c^')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 1, view.state.doc.content.size - 1)))
    view.focus()
  })
  await page.keyboard.press('Meta+\\')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'a ^b c^', 'clear formatting removes strong close inside nested superscript')

  await load('~~one~~ and ~~~')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let start = null
    let end = null
    view.state.doc.descendants((node, pos) => {
      if (!node.isText) return true
      if (start === null && node.text.includes('one')) start = pos + node.text.indexOf('one')
      if (node.text.endsWith('~')) end = pos + node.text.length
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, end)))
    view.focus()
  })
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~one and \\~\\~\\~~~', 'strike merge escapes complete trailing tilde run')

  await load('pre *abc* post')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let start = null
    let end = null
    view.state.doc.descendants((node, pos) => {
      if (!node.isText) return true
      if (node.text === 'pre ') start = pos + 3
      if (node.text === ' post') end = pos + 1
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, end)))
    view.focus()
  })
  await page.keyboard.press('Meta+i')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'pre abc post', 'Mod+I unwraps emphasis including boundary spaces')

  await load('[x](a(b "tip")')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '[x](a(b "tip")', 'unbalanced link destination stays literal')
  assertEqual(await hybrid.locator('a').count(), 0, 'unbalanced link destination does not render as link')

  await load('| **a | b** |')
  await selectTextSpan('a', 'b')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| a | b |', 'single pipe line without separator stays plain inline paragraph')
  assertEqual(await hybrid.locator('.token-spike-table').count(), 0, 'single pipe line without separator does not render as table')

  await load('![logo](<a(b.png> "title")')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '![logo](<a(b.png> "title")', 'angled image title with parenthesis round-trips')
  assertEqual(await hybrid.locator('.token-spike-image').count(), 1, 'angled image title with parenthesis renders as image')
  assertEqual(await hybrid.locator('a').count(), 0, 'angled image title with parenthesis does not render as link')
  assertEqual(await hybrid.locator('.token-spike-image').first().getAttribute('title'), 'title', 'angled image title with parenthesis exposes tooltip')

  for (const [name, opener, initial, expected] of [
    ['bracket-before-comma', '[', ',abc', '[,abc'],
    ['bracket-before-close-bracket', '[', ']abc', '[]]abc'],
    ['paren-before-word', '(', 'abc', '(abc'],
    ['paren-before-close-paren', '(', ')abc', '())abc'],
  ]) {
    await load(initial)
    await page.evaluate(() => {
      const view = window.__markdownHybridView
      const Selection = view.state.selection.constructor
      view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 1)))
      view.focus()
    })
    await page.keyboard.type(opener, { delay: 35 })
    await page.waitForTimeout(250)
    assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), expected, `autopair ${name}`)
  }

  await load('---\ntitle: x\n...\n\n**body**')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '---\ntitle: x\n...\n\n**body**', 'YAML dot closing round-trips')
  assertEqual(await hybrid.locator('.token-spike-yaml-block').count(), 1, 'YAML dot closing renders YAML block')
  assertEqual(await hybrid.locator('strong').count(), 1, 'YAML dot closing leaves following body editable inline')

  await load('~~one~~ and a\~~')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let start = null
    let end = null
    view.state.doc.descendants((node, pos) => {
      if (!node.isText) return true
      if (start === null && node.text.includes('one')) start = pos + node.text.indexOf('one')
      end = pos + node.text.length
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, end)))
    view.focus()
  })
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '~~one and a\\~\\~~~', 'strike merge escapes unescaped tilde after escaped tilde')

  await load('`abc`')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let target = null
    view.state.doc.descendants((node, pos) => {
      if (target === null && node.isText && node.text.includes('ab')) target = pos + node.text.indexOf('ab') + 2
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
    view.focus()
  })
  await page.keyboard.type('[', { delay: 35 })
  await page.waitForTimeout(250)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`ab[c`', 'open bracket inside inline code does not autopair')

  await load('$abc$')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let target = null
    view.state.doc.descendants((node, pos) => {
      if (target === null && node.isText && node.text.includes('ab')) target = pos + node.text.indexOf('ab') + 2
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
    view.focus()
  })
  await page.keyboard.type('[', { delay: 35 })
  await page.waitForTimeout(250)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '$ab[c$', 'open bracket inside inline math does not autopair')

  await load('`a]b`')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let target = null
    view.state.doc.descendants((node, pos) => {
      if (target === null && node.isText && node.text.includes(']')) target = pos + node.text.indexOf(']')
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
    view.focus()
  })
  await page.keyboard.type(']', { delay: 35 })
  await page.waitForTimeout(250)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '`a]]b`', 'typed closer inside inline code is not swallowed')

  await load('abc')
  await hybrid.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.type('[', { delay: 35 })
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '[x]', 'typed bracket keeps wrapped selection active')

  await load('a\\]b')
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    let target = null
    view.state.doc.descendants((node, pos) => {
      if (target === null && node.isText && node.text.includes(']')) target = pos + node.text.indexOf(']')
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
    view.focus()
  })
  await page.keyboard.type(']', { delay: 35 })
  await page.waitForTimeout(250)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'a\\]b', 'escaped bracket closer overtypes without duplicating')

  await load('abc')
  await hybrid.click()
  await page.keyboard.press('Meta+2')
  await page.waitForTimeout(300)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '## abc', 'Mod+2 converts paragraph to heading')
  assertEqual(await hybrid.locator('h2').count(), 1, 'Mod+2 heading renders as h2')

  await load('A &amp; &#x1F600; B')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'A &amp; &#x1F600; B', 'entities round-trip canonical source')
  assertEqual(await hybrid.locator('.token-spike-entity').count(), 2, 'entities render as entity marks')
  assertEqual(await hybrid.locator('.token-spike-entity').first().getAttribute('data-entity'), '&', 'entity exposes decoded ampersand')
  await hybrid.locator('.token-spike-entity').first().click({ force: true })
  await page.waitForTimeout(250)
  assertEqual(await hybrid.locator('.token-spike-entity').first().evaluate((element) => getComputedStyle(element).fontSize) !== '0px', true, 'active entity reveals source text')
  assertEqual(await hybrid.locator('.token-spike-entity').first().evaluate((element) => getComputedStyle(element, '::before').content), 'none', 'active entity hides decoded pseudo glyph')
  await load('`A &amp; B`')
  assertEqual(await hybrid.locator('.token-spike-entity').count(), 0, 'code span entity stays literal')

  await load('abc\n===')
  assertEqual(await hybrid.locator('h1').count(), 1, 'setext equals renders as h1')
  assertEqual(await hybrid.locator('h1').first().textContent(), 'abc', 'setext h1 exposes content')
  await hybrid.click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+2' : 'Control+2')
  await page.waitForTimeout(250)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc\n---', 'setext shortcut changes underline level')
  await load('$$\nx\n$$')
  await hybrid.click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+1' : 'Control+1')
  await page.waitForTimeout(250)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '$$\nx\n$$', 'heading shortcut does not mutate math block')

  await load('[x][id]\n\n[id]: https://example.com "Title"')
  assertEqual(await hybrid.locator('a').count(), 1, 'reference link renders as link')
  assertEqual(await hybrid.locator('a').first().getAttribute('href'), 'https://example.com', 'reference link exposes destination')
  assertEqual(await hybrid.locator('a').first().getAttribute('title'), 'Title', 'reference link exposes definition title')
  assertEqual(await hybrid.locator('.token-spike-link-definition').first().textContent(), '[id]: https://example.com "Title"', 'reference definition stays visible and editable')
  await load('[z]\n\n[z]: /z')
  assertEqual(await hybrid.locator('a').count(), 0, 'shortcut reference stays literal')
  assertEqual(await hybrid.locator('.token-spike-link-definition').count(), 1, 'shortcut definition remains visible')
  await load('[x][id]\n\n[id]: /url')
  await setCaretAfterText('/url')
  for (let index = 0; index < 3; index += 1) await page.keyboard.press('Backspace')
  await page.keyboard.type('new', { delay: 30 })
  await page.waitForTimeout(250)
  assertEqual(await hybrid.locator('a').first().getAttribute('href'), '/new', 'editing reference definition updates link destination')

  await load('- item\n  abc\n  ===\n')
  assertEqual(await hybrid.locator('h1,h2').count(), 0, 'indented list setext does not become top-level heading')
  await setCaretAfterText('abc')
  await page.keyboard.press('Meta+3')
  await page.waitForTimeout(250)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '- item\n  abc\n  ===\n', 'heading shortcut preserves indented list setext source')

  await load('')
  await hybrid.click()
  await cdp.send('Input.imeSetComposition', { text: '- ', selectionStart: 2, selectionEnd: 2 })
  await page.waitForTimeout(220)
  assertEqual(await hybrid.locator('.token-spike-list-item').count(), 0, 'IME composition does not convert list block')
  await cdp.send('Input.insertText', { text: '- ' })
  await page.waitForTimeout(450)
  assertEqual(await hybrid.locator('.token-spike-list-item').count(), 1, 'IME committed list block converts after composition')

  await load('abc')
  await hybrid.click()
  await page.keyboard.press('End')
  await page.waitForTimeout(700)
  await cdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 })
  await page.waitForTimeout(180)
  await cdp.send('Input.insertText', { text: '你好' })
  await page.waitForTimeout(400)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc你好', 'IME committed Chinese text preserves order')
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'IME committed Chinese text undo removes whole composition')

  await load('')
  await hybrid.click()
  await cdp.send('Input.imeSetComposition', { text: '（', selectionStart: 1, selectionEnd: 1 })
  await page.waitForTimeout(180)
  await cdp.send('Input.insertText', { text: '（' })
  await page.waitForTimeout(350)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '（', 'committed fullwidth parenthesis does not autopair')

  await load('[x][id]\n\n[id]: ')
  await hybrid.click()
  await page.keyboard.press('Meta+ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.type('/url', { delay: 30 })
  await page.waitForTimeout(300)
  assertEqual(await hybrid.locator('a').first().getAttribute('href'), '/url', 'completing reference definition resolves link')

  await load('www.example.com/a?x=1')
  assertEqual(await hybrid.locator('a').first().getAttribute('href'), 'http://www.example.com/a?x=1', 'bare www autolink expands destination')
  await load('a@example.com')
  assertEqual(await hybrid.locator('a').first().getAttribute('href'), 'mailto:a@example.com', 'bare email autolink expands destination')
  await load('(https://example.com)')
  assertEqual(await hybrid.locator('a').first().getAttribute('href'), 'https://example.com', 'autolink trims outer closing parenthesis')
  await load('https://example.com/你好')
  assertEqual(await hybrid.locator('a').first().getAttribute('href'), 'https://example.com/', 'autolink stops before non-ASCII text')
  await load('ftp://example.com/a')
  assertEqual(await hybrid.locator('a').count(), 0, 'ftp bare URL stays literal')

  const largeMarkdownPaste = '# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n| a | b |\n| - | - |\n| c | d |\n\n```js\ncode\n```\n'
  const pasteText = async (text) => {
    await page.evaluate((value) => navigator.clipboard.writeText(value), text)
    await page.keyboard.press('Meta+V')
    await page.waitForTimeout(350)
  }

  await load('')
  await hybrid.click()
  await pasteText(largeMarkdownPaste)
  await page.keyboard.type('X', { delay: 25 })
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), largeMarkdownPaste.replace(/\n+$/, '').replace('code\n```', 'codeX\n```'), 'large Markdown paste parses blocks and leaves caret in final code content')

  await load('abc')
  await page.waitForTimeout(700)
  await hybrid.click()
  await page.keyboard.press('Meta+ArrowDown')
  await pasteText(largeMarkdownPaste)
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc', 'large Markdown paste is one undo unit')

  await load('- item')
  await hybrid.click()
  await page.keyboard.press('Meta+ArrowDown')
  await pasteText(largeMarkdownPaste)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '- item\n\n- # Title\n\n  para **bold** [x](u)\n\n  - one\n  - two\n\n  > quote\n\n  | a | b |\n  | - | - |\n  | c | d |\n\n  ```js\n  code\n  ```', 'large Markdown paste adapts to list container')

  await load('- item')
  await hybrid.click()
  await page.keyboard.press('Meta+ArrowDown')
  await pasteText('- one\n- two')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '- item\n- one\n- two', 'list fragment paste merges sibling items')

  await load('| a | b |\n| - | - |\n| c | d |')
  await hybrid.locator('.token-spike-table-row').nth(1).locator('.token-spike-table-cell').nth(1).click()
  await page.keyboard.press('End')
  await pasteText('one\ntwo')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| a | b |\n| - | - |\n| c | done<br/>two |', 'multiline paste in table cell uses HTML breaks')

  await load('```js\nabc\n```\n')
  await hybrid.click()
  await page.keyboard.press('Meta+ArrowDown')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowLeft')
  await pasteText('# Title\n\npara\n\n```js\ncode\n```\n')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '````js\nabc# Title\n\npara\n\n```js\ncode\n```\n\n````\n', 'Markdown paste in code fence stays literal and expands outer fence')

  await load('> ```js\n> abc\n> ```')
  await setCaretAfterText('abc')
  await pasteText('x\n```\ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '> ````js\n> abcx\n> ```\n> y\n> ````', 'quoted fence paste expands outer fence')

  await load('$$\nabc\n$$')
  await setCaretAfterText('abc')
  await pasteText('x\n$$\ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '$$\nabcx\n\\$$\ny\n$$', 'math paste escapes closing delimiter')

  await load('---\ntitle: value\n---\nbody')
  await setCaretAfterText('value')
  await pasteText('x\n---\ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '---\ntitle: valuex\n\u200b---\ny\n---\nbody', 'YAML paste protects dash closing delimiter')

  const markdownTablePaste = '| x | y |\n| - | - |\n| u | v |'
  await load('| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await hybrid.locator('.token-spike-table-row').nth(1).locator('.token-spike-table-cell').nth(0).click()
  await page.keyboard.press('End')
  await pasteText(markdownTablePaste)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| aa | bb |\n| - | - |\n| cc x | y |\n| ee | ff |', 'Markdown table paste distributes first row across existing cells')
  await page.keyboard.type('X', { delay: 25 })
  await page.waitForTimeout(180)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| aa | bb |\n| - | - |\n| cc x | yX |\n| ee | ff |', 'Markdown table paste caret lands in last pasted cell')

  await load('| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await page.waitForTimeout(700)
  await hybrid.locator('.token-spike-table-row').nth(1).locator('.token-spike-table-cell').nth(0).click()
  await page.keyboard.press('End')
  await pasteText(markdownTablePaste)
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |', 'Markdown table paste is one undo unit')

  const complexSelectionPaste = '# Paste\n\npara **bold**\n\n- one\n- two'
  await load('abc\n\ndef\n\nghi\n')
  await hybrid.click()
  await page.keyboard.press('Meta+A')
  await pasteText(complexSelectionPaste)
  await page.keyboard.type('Z', { delay: 25 })
  await page.waitForTimeout(180)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '# Paste\n\npara **bold**\n\n- one\n- twoZ\n', 'whole-document selection paste replaces document and keeps caret at paste end')

  await load('abc\n\ndef\n\nghi\n')
  await page.waitForTimeout(700)
  await hybrid.click()
  await page.keyboard.press('Meta+A')
  await pasteText(complexSelectionPaste)
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'abc\n\ndef\n\nghi\n', 'whole-document selection paste is one undo unit')

  await load('before\n\n| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n\nafter\n')
  await selectFromAfterTextToDocumentEnd('cc')
  await pasteText(complexSelectionPaste)
  await page.keyboard.type('Z', { delay: 25 })
  await page.waitForTimeout(180)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'before\n\n| aa | bb |\n| - | - |\n| cc# Paste<br/><br/>para **bold**<br/><br/>- one<br/>- twoZ |  |\n|  |  |\n', 'cross-table selection paste preserves rectangular table skeleton')

  const twoTableSelection = '| aa | bb |\n| - | - |\n| cc | dd |\n\n| xx | yy |\n| - | - |\n| uu | vv |\n'
  await load(twoTableSelection)
  await page.waitForTimeout(700)
  await selectFromAfterTextThroughText('cc', 'uu', 1)
  await pasteText('X')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| aa | bb |\n| - | - |\n| ccX |  |\n\n|  |  |\n| - | - |\n| u | vv |\n', 'table-to-second-table selection paste preserves both table structures')
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), twoTableSelection, 'table-to-second-table selection paste is one undo unit')

  await load('| aa | bb |\n| - | - |\n| cc | dd |\n\nafter\n')
  await page.waitForTimeout(700)
  await selectFromAfterTextThroughText('cc', 'after', 3)
  await pasteText('X')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| aa | bb |\n| - | - |\n| ccX |  |\n\ner\n', 'table-to-outside mid-paragraph paste separates suffix from table')
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| aa | bb |\n| - | - |\n| cc | dd |\n\nafter\n', 'table-to-outside mid-paragraph paste is one undo unit')

  await load('before\n\n| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n\nafter\n')
  await selectFromAfterTextThroughText('before', 'dd', 1)
  await pasteText('X')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), 'beforeX\n\n|  |  |\n| - | - |\n|  | d |\n| ee | ff |\n\nafter\n', 'outside-to-table selection paste preserves table structure')

  await load('| aa   | bb   |\n| :--- | ---: |\n| cc   | dd   |\n| ee   | ff   |')
  await selectFromAfterTextThroughText('cc', 'dd', 1)
  await pasteText('X')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| aa   | bb   |\n| :--- | ---: |\n| ccX | d |\n| ee   | ff   |', 'table selection paste preserves unrelated row whitespace')

  const tableLeadingWholeDocument = '| aa | bb |\n| - | - |\n| cc | dd |\n\nafter\n'
  await load(tableLeadingWholeDocument)
  await page.waitForTimeout(700)
  await selectWholeDocumentContent()
  await pasteText(complexSelectionPaste)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), `${complexSelectionPaste}\n`, 'table-leading whole-document selection paste replaces document')
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), tableLeadingWholeDocument, 'table-leading whole-document selection paste is one undo unit')

  await load('```\n$$\nabc\n$$\n```')
  await setCaretAfterText('abc')
  await pasteText('x\n$$\ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '```\n$$\nabcx\n$$\ny\n$$\n```', 'math-shaped paste inside fence stays literal')

  await load('$$\nabc\n$$')
  await setCaretAfterText('abc')
  await pasteText('x\n  $$\ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '$$\nabcx\n  \\$$\ny\n$$', 'whitespace math closing paste is protected')

  await load('| aa | bb | zz |\n| - | - | - |\n| cc | dd | ee |')
  await hybrid.locator('.token-spike-table-row').nth(1).locator('.token-spike-table-cell').nth(0).click()
  await page.keyboard.press('End')
  await pasteText('| a \\| b | y |\n| - | - |\n| u | v |')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '| aa | bb | zz |\n| - | - | - |\n| cc a \\| b | y |  |', 'escaped pipe table paste keeps cell boundary')

  await load('$$\nabc\n$$\nafter\n')
  await selectFromAfterTextToDocumentEnd('abc')
  await pasteText('# Paste\n\npara **bold**\n\n- one\n- two')
  await page.keyboard.type('Z')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '$$\nabc# Paste\n\npara **bold**\n\n- one\n- twoZ\n$$\nafter\n', 'math-start cross-container selection paste preserves closing delimiter')

  await load('<pre>\n$$\nabc\n$$\n</pre>')
  await setCaretAfterText('abc')
  await pasteText('x\n$$\ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '<pre>\n$$\nabcx\n$$\ny\n$$\n</pre>', 'math-shaped paste inside html stays literal')

  await load('    code\n    $$\n    abc\n    $$')
  const indentedMathState = await page.evaluate(() => ({
    source: window.__markdownHybridView?.getMarkdown(),
    codeBlocks: document.querySelectorAll('.token-spike-code-block').length,
    mathBlocks: document.querySelectorAll('.token-spike-math-block').length,
  }))
  if (indentedMathState.codeBlocks !== 1 || indentedMathState.mathBlocks !== 0) throw new Error(`indented math-shaped lines did not stay code: ${JSON.stringify(indentedMathState)}`)
  console.log(`desktop editor: indented math-shaped lines stay code: ${JSON.stringify(indentedMathState)}`)
  await setCaretAfterText('abc')
  await pasteText('x\n$$\ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '    code\n    $$\n    abcx\n    $$\n    y\n    $$', 'math-shaped paste inside indented code stays literal')

  const indentedBlankInitial = '    code\n\n    more'
  await load(indentedBlankInitial)
  await page.waitForTimeout(700)
  const indentedBlankState = await page.evaluate(() => ({
    source: window.__markdownHybridView?.getMarkdown(),
    codeBlocks: document.querySelectorAll('.token-spike-code-block').length,
    mathBlocks: document.querySelectorAll('.token-spike-math-block').length,
  }))
  if (indentedBlankState.source !== indentedBlankInitial || indentedBlankState.codeBlocks !== 1 || indentedBlankState.mathBlocks !== 0) throw new Error(`indented blank-line chunks did not form one code block: ${JSON.stringify(indentedBlankState)}`)
  console.log(`desktop editor: indented blank-line chunks form one code block: ${JSON.stringify(indentedBlankState)}`)
  await setCaretAfterText('more')
  await pasteText('x\n$$\ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '    code\n\n    morex\n    $$\n    y', 'paste inside indented blank-line continuation stays literal')
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), indentedBlankInitial, 'paste inside indented blank-line continuation is one undo unit')

  const indentedWhitespaceInitial = '    code\n   \n    more'
  await load(indentedWhitespaceInitial)
  await page.waitForTimeout(700)
  const indentedWhitespaceState = await page.evaluate(() => ({
    source: window.__markdownHybridView?.getMarkdown(),
    codeBlocks: document.querySelectorAll('.token-spike-code-block').length,
    mathBlocks: document.querySelectorAll('.token-spike-math-block').length,
    blocks: window.__markdownHybridView?.state.doc.childCount,
  }))
  if (indentedWhitespaceState.source !== indentedWhitespaceInitial || indentedWhitespaceState.codeBlocks !== 1 || indentedWhitespaceState.mathBlocks !== 0 || indentedWhitespaceState.blocks !== 1) throw new Error(`indented whitespace blank chunks did not form one code block: ${JSON.stringify(indentedWhitespaceState)}`)
  console.log(`desktop editor: indented whitespace blank chunks form one code block: ${JSON.stringify(indentedWhitespaceState)}`)
  await setCaretAfterText('more')
  await pasteText('x\n$$\ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '    code\n   \n    morex\n    $$\n    y', 'paste inside indented whitespace blank continuation stays literal')
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(220)
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), indentedWhitespaceInitial, 'paste inside indented whitespace blank continuation is one undo unit')

  await load('para\n   \nnext')
  await page.waitForTimeout(700)
  const whitespaceParagraphState = await page.evaluate(() => ({
    source: window.__markdownHybridView?.getMarkdown(),
    blocks: window.__markdownHybridView?.state.doc.childCount,
  }))
  if (whitespaceParagraphState.source !== 'para\n   \nnext' || whitespaceParagraphState.blocks !== 2) throw new Error(`whitespace paragraph separator created wrong structure: ${JSON.stringify(whitespaceParagraphState)}`)
  console.log(`desktop editor: whitespace paragraph separator does not create text block: ${JSON.stringify(whitespaceParagraphState)}`)

  await load('$$\nabc\n$$')
  await setCaretAfterText('abc')
  await pasteText('x\n$$  \ny')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '$$\nabcx\n\\$$  \ny\n$$', 'trailing-whitespace math closing paste is protected')

  await load('```js\nabc\n```\nafter\n')
  await selectFromAfterTextToDocumentEnd('abc')
  await pasteText('# Paste\n\npara **bold**\n\n- one\n- two')
  await page.keyboard.type('Z')
  assertEqual(await page.evaluate(() => window.__markdownHybridView?.getMarkdown()), '```js\nabc# Paste\n\npara **bold**\n\n- one\n- twoZ\n```\nafter\n', 'fence-start cross-container selection paste preserves closing fence')

  console.log('desktop editor e2e: PASS')
} finally {
  if (browser) await browser.close().catch(() => {})
  if (electron.exitCode === null) electron.kill('SIGKILL')
  const exited = await Promise.race([electronExit, new Promise((resolve) => setTimeout(() => resolve(false), 2000))])
  await server.close()
  if (exited || electron.exitCode !== null) {
    rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } else {
    process.exitCode = 1
    console.error(`Electron did not exit before cleanup; leaving temporary directories in place: ${workspace}, ${userDataDir}`)
  }
}
