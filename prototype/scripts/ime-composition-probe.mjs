import { writeFileSync } from 'node:fs'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { gotoHarnessPage } from './browser-harness-utils.mjs'

const server = await createServer({ server: { host: '127.0.0.1', strictPort: false } })
await server.listen()
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })
const page = await context.newPage()
const cdp = await context.newCDPSession(page)
const hybridEditor = () => page.locator('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
const results = []
let fixtureIndex = 0

function push(result) {
  results.push(result)
}

async function loadFixture(markdown) {
  fixtureIndex += 1
  await page.evaluate((nextMarkdown) => window.__markdownHybridView.replaceMarkdown(nextMarkdown), markdown)
  await page.waitForTimeout(100)
}

async function clickEnd() {
  await hybridEditor().click()
  await page.keyboard.press('End')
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

async function installInstrumentation() {
  await page.evaluate(() => {
    const view = window.__markdownHybridView
    if (!window.__imeProbeLog) window.__imeProbeLog = []
    if (view.__imeProbeInstrumented) return
    view.__imeProbeInstrumented = true
    for (const type of ['beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'input', 'textInput']) {
      view.dom.addEventListener(type, (event) => {
        window.__imeProbeLog.push({
          kind: 'event',
          type: event.type,
          inputType: event.inputType,
          data: event.data,
          isComposing: event.isComposing,
          viewComposing: view.composing,
          source: view.getMarkdown(),
        })
      }, true)
    }
    const originalDispatch = view.dispatch.bind(view)
    view.dispatch = (tr) => {
      const before = view.getMarkdown()
      const record = {
        kind: 'transaction',
        steps: tr.steps.map((step) => step.toJSON()),
        meta: ['canonical-input', 'ime-composition-refresh'].filter((key) => tr.getMeta(key)),
        selection: [tr.selection.from, tr.selection.to],
        viewComposing: view.composing,
        sourceBefore: before,
      }
      originalDispatch(tr)
      record.sourceAfter = view.getMarkdown()
      window.__imeProbeLog.push(record)
    }
  })
}

async function resetLog() {
  await page.evaluate(() => { window.__imeProbeLog.length = 0 })
}

async function composeText(preedit) {
  await cdp.send('Input.imeSetComposition', { text: preedit, selectionStart: preedit.length, selectionEnd: preedit.length })
  await page.waitForFunction((text) => {
    const view = window.__markdownHybridView
    return Boolean(view?.composing && view.getMarkdown().includes(text))
  }, preedit, { timeout: 5_000 })
}

async function commitComposition(committed) {
  await cdp.send('Input.insertText', { text: committed })
  await page.waitForFunction(() => !window.__markdownHybridView?.composing, undefined, { timeout: 5_000 })
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

async function editorState() {
  return {
    ...await page.evaluate(() => ({
      source: window.__markdownHybridView.getMarkdown(),
      composing: window.__markdownHybridView.composing,
    })),
    headings: await hybridEditor().locator('h1,h2,h3,h4,h5,h6').count(),
    listItems: await hybridEditor().locator('.token-spike-list-item').count(),
    quotes: await hybridEditor().locator('blockquote').count(),
    strong: await hybridEditor().locator('strong').count(),
    tables: await hybridEditor().locator('.token-spike-table').count(),
  }
}

async function runCommitCase({ id, initial = '', preedit, committed = preedit, expectedSource, expectedCounts = {}, caretText = null, keepLog = false }) {
  await loadFixture(initial)
  if (!initial) {
    await clickEnd()
    await page.keyboard.press('Meta+A')
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(200)
  }
  await installInstrumentation()
  if (caretText) await setCaretAfterText(caretText)
  else await clickEnd()
  await resetLog()
  await composeText(preedit)
  const composing = await editorState()
  await commitComposition(committed)
  const final = await editorState()
  const countsPass = Object.entries(expectedCounts).every(([key, value]) => final[key] === value)
  const pass = final.source === expectedSource && countsPass && !final.composing
  const result = { id, pass, initial, preedit, committed, expectedSource, composing, final }
  if (keepLog) result.log = await page.evaluate(() => window.__imeProbeLog)
  push(result)
  return result
}

async function runCaretFollowupCase({ id, initial = '', preedit, committed = preedit, typeText, expectedSource, expectedCounts = {}, caretText = null }) {
  await loadFixture(initial)
  await installInstrumentation()
  if (caretText) await setCaretAfterText(caretText)
  else await clickEnd()
  await composeText(preedit)
  await commitComposition(committed)
  await page.keyboard.type(typeText, { delay: 20 })
  await page.waitForFunction((expected) => window.__markdownHybridView?.getMarkdown() === expected, expectedSource, { timeout: 5_000 })
  const final = await editorState()
  const countsPass = Object.entries(expectedCounts).every(([key, value]) => final[key] === value)
  const result = { id, pass: final.source === expectedSource && countsPass, initial, preedit, committed, typeText, expectedSource, final }
  push(result)
  return result
}

async function runCompositionUndoCase({ id, initial = '', preedit, committed = preedit }) {
  await loadFixture(initial)
  await clickEnd()
  await page.waitForTimeout(700)
  await composeText(preedit)
  await commitComposition(committed)
  await page.keyboard.press('Meta+Z')
  await page.waitForFunction((expected) => window.__markdownHybridView?.getMarkdown() === expected, initial, { timeout: 5_000 })
  const final = await editorState()
  const result = { id, pass: final.source === initial, initial, preedit, committed, final }
  push(result)
  return result
}

async function runPlainContenteditableControl() {
  const runs = []
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const controlPage = await context.newPage()
    await controlPage.goto('data:text/html,<div id=e contenteditable style="min-height:50px"></div>')
    await controlPage.evaluate(() => {
      window.log = []
      const editable = document.querySelector('#e')
      for (const type of ['beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'input', 'textInput']) {
        editable.addEventListener(type, (event) => window.log.push({ type: event.type, inputType: event.inputType, data: event.data, isComposing: event.isComposing, text: editable.textContent }), true)
      }
    })
    await controlPage.locator('#e').click()
    const controlCdp = await context.newCDPSession(controlPage)
    await controlCdp.send('Input.imeSetComposition', { text: '[', selectionStart: 1, selectionEnd: 1 })
    await controlPage.waitForTimeout(100)
    await controlCdp.send('Input.insertText', { text: '[' })
    await controlPage.waitForTimeout(150)
    const result = await controlPage.evaluate(() => ({ text: document.querySelector('#e').textContent, log: window.log }))
    result.pass = result.text === '[' && result.log.some((event) => event.type === 'compositionend')
    runs.push(result)
    await controlPage.close()
  }
  return runs
}

try {
  await gotoHarnessPage(page, server.resolvedUrls.local[0], '.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
  await installInstrumentation()

  const instrumented = []
  const caretAndUndo = []
  instrumented.push(await runCommitCase({
    id: 'clean-bracket-commit-does-not-duplicate-or-autopair',
    preedit: '[',
    expectedSource: '[',
    keepLog: true,
  }))
  instrumented.push(await runCommitCase({
    id: 'clean-list-commit-converts-after-composition',
    preedit: '- ',
    expectedSource: '- ',
    expectedCounts: { listItems: 1 },
    keepLog: true,
  }))
  instrumented.push(await runCommitCase({
    id: 'clean-heading-commit-converts-after-composition',
    preedit: '# ',
    expectedSource: '# ',
    expectedCounts: { headings: 1 },
    keepLog: true,
  }))
  instrumented.push(await runCommitCase({
    id: 'clean-quote-commit-converts-after-composition',
    preedit: '> ',
    expectedSource: '> ',
    expectedCounts: { quotes: 1 },
    keepLog: true,
  }))
  instrumented.push(await runCommitCase({
    id: 'inline-structure-commit-retokenizes-once',
    preedit: '**a**',
    expectedSource: '**a**',
    expectedCounts: { strong: 1 },
    keepLog: true,
  }))
  instrumented.push(await runCommitCase({
    id: 'nonclean-chinese-commit-replaces-preedit',
    initial: 'abc',
    preedit: 'nihao',
    committed: '你好',
    expectedSource: 'abc你好',
    keepLog: true,
  }))
  instrumented.push(await runCommitCase({
    id: 'table-cell-commit-preserves-table',
    initial: '| a | b |\n| - | - |\n',
    preedit: '你',
    expectedSource: '| a你 | b |\n| - | - |\n',
    expectedCounts: { tables: 1 },
    caretText: 'a',
    keepLog: true,
  }))

  caretAndUndo.push(await runCaretFollowupCase({
    id: 'chinese-commit-caret-accepts-following-text-in-order',
    initial: 'abc',
    preedit: 'nihao',
    committed: '你好',
    typeText: 'x',
    expectedSource: 'abc你好x',
  }))
  caretAndUndo.push(await runCaretFollowupCase({
    id: 'heading-commit-caret-accepts-heading-text',
    preedit: '# ',
    typeText: 'text',
    expectedSource: '# text',
    expectedCounts: { headings: 1 },
  }))
  caretAndUndo.push(await runCaretFollowupCase({
    id: 'table-cell-commit-caret-accepts-following-cell-text',
    initial: '| a | b |\n| - | - |\n',
    preedit: '你',
    typeText: 'x',
    expectedSource: '| a你x | b |\n| - | - |\n',
    expectedCounts: { tables: 1 },
    caretText: 'a',
  }))
  caretAndUndo.push(await runCompositionUndoCase({
    id: 'inline-structure-composition-undo-removes-commit-and-refresh',
    preedit: '**a**',
  }))
  caretAndUndo.push(await runCompositionUndoCase({
    id: 'chinese-composition-undo-removes-whole-composition',
    initial: 'abc',
    preedit: 'nihao',
    committed: '你好',
  }))

  const stress = []
  for (let iteration = 0; iteration < 5; iteration += 1) {
    stress.push(await runCommitCase({
      id: `stress-clean-bracket-${iteration + 1}`,
      preedit: '[',
      expectedSource: '[',
      keepLog: true,
    }))
  }
  for (const [orderName, order] of [
    ['forward', ['[', '- ', '# ', '> ']],
    ['reverse', ['> ', '# ', '- ', '[']],
  ]) {
    for (let round = 0; round < 2; round += 1) {
      for (const text of order) {
        const expectedCounts = text === '- ' ? { listItems: 1 } : text === '# ' ? { headings: 1 } : text === '> ' ? { quotes: 1 } : {}
        stress.push(await runCommitCase({
          id: `stress-${orderName}-${round + 1}-${JSON.stringify(text)}`,
          preedit: text,
          expectedSource: text,
          expectedCounts,
        }))
      }
    }
  }
  stress.push(await runCommitCase({
    id: 'stress-nonclean-bracket-does-not-autopair',
    initial: 'abc ',
    preedit: '[',
    expectedSource: 'abc [',
  }))

  await loadFixture('')
  await clickEnd()
  await resetLog()
  await composeText('[')
  const beforeModeSwitch = await editorState()
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  const sourceVisibleText = await page.evaluate(() => Array.from(document.querySelectorAll('.source-editor .cm-line')).map((line) => line.textContent).join('\n'))
  await page.getByRole('button', { name: 'hybrid' }).click()
  await page.waitForSelector('.editor-column [data-testid=token-hybrid-editor] .ProseMirror', { timeout: 5_000 })
  const afterModeSwitch = await editorState()
  await clickEnd()
  await cdp.send('Input.insertText', { text: '[' })
  await page.waitForTimeout(350)
  const destructiveCommit = await editorState()
  const destructiveLog = await page.evaluate(() => window.__imeProbeLog)
  const harnessArtifact = {
    id: 'destructive-mode-switch-interference-control',
    pass: true,
    diagnostic: true,
    compositionEndedByModeSwitch: beforeModeSwitch.composing === true && afterModeSwitch.composing === false,
    commitArrivedAsOrdinaryInsertText: destructiveLog.some((entry) => entry.kind === 'event' && entry.type === 'beforeinput' && entry.inputType === 'insertText' && entry.isComposing === false),
    artifactReproduced: destructiveCommit.source === '[[]',
    sourceVisibleText,
    beforeModeSwitch,
    afterModeSwitch,
    destructiveCommit,
    log: destructiveLog,
  }
  push(harnessArtifact)

  const plainContenteditableControl = await runPlainContenteditableControl()
  plainContenteditableControl.forEach((result, index) => push({ id: `plain-contenteditable-cdp-control-${index + 1}`, pass: result.pass, result }))

  const output = {
    metadata: {
      probe: 'phase10-ime-composition-commit-correctness',
      conclusion: 'Both sides contributed. Chromium Input.insertText is implemented as ImeCommitText and commits a stable active composition in the plain-contenteditable control. The editor could nevertheless lose or partially replace the browser composition after tokenized DOM updates; composition snapshots now repair canonical source and treat a non-composing insertText with a pending snapshot as the composition commit. Independently, the editing-feel harness could destroy the browser-side composition by switching to source mode for measurement, after which the same insertText could become ordinary input depending on focus timing. The diagnostic control records that post-switch ordinary-insertText path; whether a compositionend event is observed is timing dependent.',
    },
    plainContenteditableControl,
    instrumented,
    caretAndUndo,
    stress,
    harnessArtifact,
  }
  writeFileSync('../evidence/ime-composition-probe.json', JSON.stringify(output, null, 2))
  const failed = results.filter((result) => !result.pass)
  console.log(`ime composition probe: ${results.length - failed.length}/${results.length} pass`)
  if (failed.length) throw new Error(`ime composition probe failures: ${failed.map((result) => result.id).join(', ')}`)
} finally {
  await browser.close().catch(() => {})
  await server.close().catch(() => {})
}
