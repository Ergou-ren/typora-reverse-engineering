import { writeFileSync } from 'node:fs'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { gotoHarnessPage } from './browser-harness-utils.mjs'

const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
const server = await createServer({ server: { host: '127.0.0.1', strictPort: false } })
await server.listen()
const url = server.resolvedUrls.local[0]
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })
const page = await context.newPage()
const cdp = await context.newCDPSession(page)
page.on('dialog', (dialog) => void dialog.accept())
const results = []
const hybridEditor = () => page.locator('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')

async function loadFixture(name, markdown) {
  await page.locator('input[type=file]').setInputFiles({
    name,
    mimeType: 'text/markdown',
    buffer: Buffer.from(markdown),
  })
  await page.waitForTimeout(650)
}

async function clickHybridEnd() {
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowDown`)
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

async function selectFromAfterTextToDocumentEnd(text) {
  await page.evaluate((targetText) => {
    const view = window.__markdownHybridView
    let start = null
    view.state.doc.descendants((node, pos) => {
      if (start === null && node.isText && node.text?.includes(targetText)) start = pos + node.text.indexOf(targetText) + targetText.length
      return true
    })
    if (start === null) throw new Error(`selection start text not found: ${targetText}`)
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
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+A`)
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

async function readSourceText() {
  const composingSource = await page.evaluate(() => window.__markdownHybridView?.composing ? window.__markdownHybridView.getMarkdown() : null)
  if (composingSource !== null) return composingSource
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  const text = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.source-editor .cm-line'))
      .map((line) => line.textContent)
      .join('\n'),
  )
  await page.getByRole('button', { name: 'hybrid' }).click()
  await page.waitForSelector('.editor-column [data-testid=token-hybrid-editor] .ProseMirror', { timeout: 5_000 })
  return text
}

async function hybridState(extra = {}) {
  const visual = {
    text: await hybridEditor().textContent(),
    headings: await hybridEditor().locator('h1,h2,h3,h4,h5,h6').count(),
    listItems: await hybridEditor().locator('.token-spike-list-item').count(),
    quotes: await hybridEditor().locator('blockquote').count(),
    strong: await hybridEditor().locator('strong').count(),
    links: await hybridEditor().locator('a').count(),
    activeSyntax: await hybridEditor().locator('.md-syntax-active').count(),
    footnoteReferences: await hybridEditor().locator('.token-spike-footnote-reference').count(),
    emojis: await hybridEditor().locator('.token-spike-emoji').count(),
    entities: await hybridEditor().locator('.token-spike-entity').count(),
    linkDefinitions: await hybridEditor().locator('.token-spike-link-definition').count(),
    subscripts: await hybridEditor().locator('sub').count(),
    superscripts: await hybridEditor().locator('sup').count(),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
    mathBlocks: await hybridEditor().locator('.token-spike-math-block').count(),
    tables: await hybridEditor().locator('.token-spike-table').count(),
    virtualTableCells: await hybridEditor().locator('.token-spike-table-cell-virtual').count(),
    overflowTableCells: await hybridEditor().locator('.token-spike-table-cell-overflow').count(),
  }
  return {
    source: await readSourceText(),
    ...visual,
    ...extra,
  }
}

async function record(id, expected, actual) {
  const pass = typeof expected === 'function' ? Boolean(expected(actual)) : JSON.stringify(expected) === JSON.stringify(actual)
  results.push({ id, pass, expected: typeof expected === 'function' ? 'predicate' : expected, actual })
}

async function typeAndInspect(id, initial, typed, expected) {
  await loadFixture(`${id}.md`, initial)
  await clickHybridEnd()
  await page.keyboard.type(typed, { delay: 35 })
  await page.waitForTimeout(350)
  await record(id, expected, await hybridState())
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
  // compositionend schedules the canonical refresh in a zero timeout; yield once so commit assertions observe it.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

try {
  await gotoHarnessPage(page, url, '.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
  await page.waitForTimeout(500)

  await typeAndInspect('heading-remains-literal-before-enter', '', '# text', (state) => state.source === '# text' && state.headings === 0)

  await loadFixture('heading-enter.md', '')
  await clickHybridEnd()
  await page.keyboard.type('# text', { delay: 35 })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  await record('heading-enter-converts-block', (state) => state.source.startsWith('# text') && state.headings === 1, await hybridState())

  await typeAndInspect('bullet-prefix-transforms-immediately', '', '- text', (state) => state.source === '- text' && state.listItems === 1)
  await typeAndInspect('quote-prefix-transforms-immediately', '', '> text', (state) => state.source === '> text' && state.quotes === 1)
  await typeAndInspect('strong-transforms-continuously', '', '**bold**', (state) => state.source === '**bold**' && state.strong >= 1)
  await typeAndInspect('link-transforms-continuously', '', '[x](u)', (state) => state.source === '[x](u)' && state.links === 1)
  await typeAndInspect('open-bracket-autopairs', '', '[', (state) => state.source === '[]')
  await typeAndInspect('open-paren-autopairs', '', '(', (state) => state.source === '()')

  await loadFixture('empty-pair-delete.md', '')
  await clickHybridEnd()
  await page.keyboard.type('[', { delay: 35 })
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(250)
  await record('backspace-inside-empty-autopair-deletes-both-delimiters', (state) => state.source === '', await hybridState())

  await loadFixture('selection-wrap.md', 'abc')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+A`)
  await page.keyboard.type('[', { delay: 35 })
  await page.waitForTimeout(250)
  await record('typing-open-bracket-wraps-selection', (state) => state.source === '[abc]', await hybridState())

  await loadFixture('strong-delimiter-delete.md', 'aa **bb** cc')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowUp`)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(250)
  await record('backspace-deletes-one-hidden-strong-delimiter', (state) => state.source === 'aa *bb** cc' && state.strong === 0, await hybridState())

  await loadFixture('strong-delimiter-forward-delete.md', 'aa **bb** cc')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowUp`)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Delete')
  await page.waitForTimeout(250)
  await record('forward-delete-removes-one-hidden-strong-delimiter', (state) => state.source === 'aa *bb** cc' && state.strong === 0, await hybridState())

  await loadFixture('active-expansion.md', 'aa **bb** cc')
  await hybridEditor().click()
  await page.evaluate(() => {
    const selection = window.getSelection()
    const strong = document.querySelector('.editor-column strong')
    if (!strong?.firstChild) return
    const range = document.createRange()
    range.setStart(strong.firstChild, 1)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await page.waitForTimeout(250)
  await record('local-caret-expands-active-inline-delimiters', (state) => state.activeSyntax === 4, await hybridState())

  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+A`)
  await page.waitForTimeout(250)
  await record('broad-selection-suppresses-inline-expansion', (state) => state.activeSyntax === 0, await hybridState())

  await loadFixture('shift-enter-plain.md', 'abc')
  await clickHybridEnd()
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('def', { delay: 35 })
  await page.waitForTimeout(250)
  const softMargins = await page.evaluate(() => {
    const paragraphs = Array.from(document.querySelectorAll('.editor-column .token-spike-paragraph'))
    if (paragraphs.length < 2) return null
    const first = getComputedStyle(paragraphs[0])
    const second = getComputedStyle(paragraphs[1])
    return { firstBottom: first.marginBottom, secondTop: second.marginTop }
  })
  await record('shift-enter-inserts-single-newline-softbreak', (state) => state.source === 'abc\ndef' && softMargins?.firstBottom === '0px' && softMargins?.secondTop === '0px', await hybridState())

  await loadFixture('undo-heading-enter.md', '')
  await clickHybridEnd()
  await page.keyboard.type('# text', { delay: 35 })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('undo-heading-enter-restores-literal-heading-line', (state) => state.source === '# text', await hybridState())

  await loadFixture('undo-enter-created-paragraph.md', 'abc')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('undo-after-enter-removes-text-before-structure', (state) => state.source === 'abc\n\n', await hybridState())

  await loadFixture('undo-deletion-caret.md', 'abcx')
  await clickHybridEnd()
  await page.keyboard.press('Backspace')
  await page.keyboard.press(`${modKey}+Z`)
  await page.keyboard.type('y', { delay: 35 })
  await page.waitForTimeout(250)
  await record('undo-deletion-restores-caret-before-restored-character', (state) => state.source === 'abcyx', await hybridState())

  await loadFixture('shift-enter-list.md', '- abc')
  await clickHybridEnd()
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('def', { delay: 35 })
  await page.waitForTimeout(250)
  await record('shift-enter-list-creates-indented-continuation', (state) => state.source === '- abc\n  def' && state.listItems === 1, await hybridState())

  await loadFixture('shift-enter-quote.md', '> abc')
  await clickHybridEnd()
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('def', { delay: 35 })
  await page.waitForTimeout(250)
  await record('shift-enter-quote-continues-quote-prefix', (state) => state.source === '> abc\n> def' && state.quotes >= 1, await hybridState())

  await loadFixture('table-typed-create.md', '')
  await clickHybridEnd()
  await page.keyboard.type('| A | B |', { delay: 35 })
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(350)
  await record('pipe-row-enter-creates-table-skeleton', (state) => state.source === '| A | B |\n| - | - |\n| x |  |' && state.tables === 1, await hybridState())

  await loadFixture('table-irregular-projection.md', '| A | B |\n| - | - |\n| x |\n| y | z | extra |')
  await page.waitForTimeout(300)
  await record('irregular-table-projects-missing-and-extra-cells', (state) => state.source === '| A | B |\n| - | - |\n| x |\n| y | z | extra |' && state.tables === 1 && state.virtualTableCells === 1 && state.overflowTableCells === 1, await hybridState())

  await hybridEditor().locator('.token-spike-table-row').nth(1).locator('.token-spike-table-cell').nth(0).click()
  await page.keyboard.press('Tab')
  await page.keyboard.type('y', { delay: 35 })
  await page.waitForTimeout(300)
  await record('typing-in-virtual-table-cell-materializes-missing-cell', (state) => state.source === '| A | B |\n| - | - |\n| x | y |\n| y | z | extra |', await hybridState())

  await loadFixture('table-shift-tab-backward.md', '| A | B |\n| - | - |\n| x | y |')
  await hybridEditor().locator('.token-spike-table-row').nth(1).locator('.token-spike-table-cell').nth(1).click()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.type('q', { delay: 35 })
  await record('shift-tab-moves-to-previous-table-cell-and-selects-content', (state) => state.source === '| A | B |\n| - | - |\n| q | y |', await hybridState())

  await loadFixture('undo-typing.md', 'abc')
  await clickHybridEnd()
  await page.keyboard.type('xy', { delay: 45 })
  await page.waitForTimeout(650)
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('adjacent-typing-undo-grouping', (state) => state.source === 'abc', await hybridState())

  await loadFixture('undo-paste.md', 'abc')
  await clickHybridEnd()
  await page.evaluate(() => navigator.clipboard.writeText('XY'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('paste-is-one-undo-unit', (state) => state.source === 'abc', await hybridState())

  const largeMarkdownPaste = '# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n| a | b |\n| - | - |\n| c | d |\n\n```js\ncode\n```\n'
  const pasteClipboard = async (text) => {
    await page.evaluate((value) => navigator.clipboard.writeText(value), text)
    await page.keyboard.press(`${modKey}+V`)
    await page.waitForTimeout(400)
  }

  await loadFixture('paste-large-empty.md', '')
  await clickHybridEnd()
  await pasteClipboard(largeMarkdownPaste)
  await record('paste-large-markdown-empty-parses-blocks', (state) => state.source === largeMarkdownPaste.replace(/\n+$/, '') && state.headings === 1 && state.strong === 1 && state.links === 1 && state.listItems === 2 && state.quotes === 1 && state.tables === 1 && state.codeBlocks === 1, await hybridState())

  await loadFixture('paste-large-paragraph.md', 'abc')
  await clickHybridEnd()
  await pasteClipboard(largeMarkdownPaste)
  await record('paste-large-markdown-paragraph-end', (state) => state.source === `abc${largeMarkdownPaste.replace(/\n+$/, '')}` && state.headings === 0, await hybridState())

  const expectedListPaste = '- item\n\n- # Title\n\n  para **bold** [x](u)\n\n  - one\n  - two\n\n  > quote\n\n  | a | b |\n  | - | - |\n  | c | d |\n\n  ```js\n  code\n  ```'
  await loadFixture('paste-large-list.md', '- item')
  await clickHybridEnd()
  await pasteClipboard(largeMarkdownPaste)
  await record('paste-large-markdown-list-adapts-container', (state) => state.source === expectedListPaste, await hybridState())

  await loadFixture('paste-list-fragment.md', '- item')
  await clickHybridEnd()
  await pasteClipboard('- one\n- two')
  await record('paste-list-fragment-into-list-merges-sibling-items', (state) => state.source === '- item\n- one\n- two', await hybridState())

  const expectedQuotePaste = '> item# Title\n>\n> para **bold** [x](u)\n>\n> - one\n> - two\n>\n> > quote\n>\n> | a | b |\n> | - | - |\n> | c | d |\n>\n> ```js\n> code\n> ```'
  await loadFixture('paste-large-quote.md', '> item')
  await clickHybridEnd()
  await pasteClipboard(largeMarkdownPaste)
  await record('paste-large-markdown-quote-adapts-container', (state) => state.source === expectedQuotePaste, await hybridState())

  await loadFixture('paste-table-lines.md', '| a | b |\n| - | - |\n| c | d |')
  await hybridEditor().locator('.token-spike-table-row').nth(1).locator('.token-spike-table-cell').nth(1).click()
  await page.keyboard.press('End')
  await pasteClipboard('one\ntwo')
  await record('paste-multiline-into-table-cell-uses-html-breaks', (state) => state.source === '| a | b |\n| - | - |\n| c | done<br/>two |', await hybridState())

  await loadFixture('paste-table-markdown-table.md', '| a | b |\n| - | - |\n| c | d |')
  await hybridEditor().locator('.token-spike-table-row').nth(1).locator('.token-spike-table-cell').nth(1).click()
  await page.keyboard.press('End')
  await pasteClipboard(largeMarkdownPaste)
  await record('paste-markdown-containing-table-into-cell-preserves-all-lines', (state) => state.source === '| a | b |\n| - | - |\n| c | d# Title<br/><br/>para **bold** [x](u)<br/><br/>- one<br/>- two<br/><br/>> quote<br/><br/>\\| a \\| b \\|<br/>\\| - \\| - \\|<br/>\\| c \\| d \\|<br/><br/>```js<br/>code<br/>``` |', await hybridState())

  const expectedFencePaste = '````js\nabc# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n| a | b |\n| - | - |\n| c | d |\n\n```js\ncode\n```\n\n````\n'
  await loadFixture('paste-large-code.md', '```js\nabc\n```\n')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowDown`)
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowLeft')
  await pasteClipboard(largeMarkdownPaste)
  await record('paste-markdown-inside-code-stays-literal-and-expands-fence', (state) => state.source === expectedFencePaste && state.codeBlocks === 1, await hybridState())

  await loadFixture('paste-quoted-fence-closer.md', '> ```js\n> abc\n> ```')
  await setCaretAfterText('abc')
  await pasteClipboard('x\n```\ny')
  await record('paste-closing-fence-inside-quoted-code-expands-fence', (state) => state.source === '> ````js\n> abcx\n> ```\n> y\n> ````', await hybridState())

  await loadFixture('paste-nested-list-fence-closer.md', '- item\n\n  ```js\n  abc\n  ```')
  await setCaretAfterText('abc')
  await pasteClipboard('x\n```\ny')
  await record('paste-closing-fence-inside-nested-list-code-expands-fence', (state) => state.source === '- item\n\n  ````js\n  abcx\n  ```\n  y\n  ````', await hybridState())

  await loadFixture('paste-math-closer.md', '$$\nabc\n$$')
  await setCaretAfterText('abc')
  await pasteClipboard('x\n$$\ny')
  await record('paste-closing-delimiter-inside-math-is-escaped', (state) => state.source === '$$\nabcx\n\\$$\ny\n$$' && state.mathBlocks === 1, await hybridState())

  await loadFixture('paste-yaml-dash-closer.md', '---\ntitle: value\n---\nbody')
  await setCaretAfterText('value')
  await pasteClipboard('x\n---\ny')
  const yamlDashPasteState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    yamlBlocks: await hybridEditor().locator('.token-spike-yaml-block').count(),
  }
  await record('paste-dash-closer-inside-yaml-is-protected', (state) => state.source === '---\ntitle: valuex\n\u200b---\ny\n---\nbody' && state.yamlBlocks === 1, yamlDashPasteState)

  await loadFixture('paste-yaml-dot-closer.md', '---\ntitle: value\n...\nbody')
  await setCaretAfterText('value')
  await pasteClipboard('x\n...\ny')
  const yamlDotPasteState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    yamlBlocks: await hybridEditor().locator('.token-spike-yaml-block').count(),
  }
  await record('paste-dot-closer-inside-yaml-is-protected', (state) => state.source === '---\ntitle: valuex\n\u200b...\ny\n...\nbody' && state.yamlBlocks === 1, yamlDotPasteState)

  const markdownTablePaste = '| x | y |\n| - | - |\n| u | v |'
  const clickTableCell = async (row, column) => {
    await hybridEditor().locator('.token-spike-table-row').nth(row).locator('.token-spike-table-cell').nth(column).click()
    await page.keyboard.press('End')
  }

  await loadFixture('paste-table-grid-existing-cell.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await clickTableCell(1, 0)
  await pasteClipboard(markdownTablePaste)
  await record('paste-markdown-table-distributes-first-row-across-existing-cells', (state) => state.source === '| aa | bb |\n| - | - |\n| cc x | y |\n| ee | ff |', await hybridState())

  await loadFixture('paste-table-grid-preserves-unaffected-whitespace.md', '| aa   | bb   |\n| :--- | ---: |\n| cc   | dd   |\n| ee   | ff   |')
  await clickTableCell(1, 0)
  await pasteClipboard(markdownTablePaste)
  await record('paste-markdown-table-preserves-unaffected-table-whitespace', (state) => state.source === '| aa   | bb   |\n| :--- | ---: |\n| cc x | y |\n| ee   | ff   |', await hybridState())

  await loadFixture('paste-table-grid-first-cell-selection.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await selectTextSpan('cc', 'cc')
  await pasteClipboard(markdownTablePaste)
  await record('paste-markdown-table-first-cell-selection-distributes-grid', (state) => state.source === '| aa | bb |\n| - | - |\n| x | y |\n| ee | ff |', await hybridState())

  await loadFixture('paste-table-grid-second-row-selection.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await selectTextSpan('ee', 'ee')
  await pasteClipboard(markdownTablePaste)
  await record('paste-markdown-table-second-row-selection-distributes-without-row-expansion', (state) => state.source === '| aa | bb |\n| - | - |\n| cc | dd |\n| x | y |', await hybridState())

  await loadFixture('paste-table-grid-wide-column-selection.md', '| aa | bb | zz |\n| - | - | - |\n| cc | dd | ee |\n| ff | gg | hh |')
  await selectTextSpan('gg', 'gg')
  await pasteClipboard(markdownTablePaste)
  await record('paste-markdown-table-wide-column-selection-distributes-without-column-expansion', (state) => state.source === '| aa | bb | zz |\n| - | - | - |\n| cc | dd | ee |\n| ff | x | y |', await hybridState())

  await loadFixture('paste-table-grid-empty-cell.md', '| aa | bb |\n| - | - |\n| cc |  |')
  await clickTableCell(1, 1)
  await pasteClipboard(markdownTablePaste)
  await record('paste-markdown-table-empty-cell-receives-first-cell', (state) => state.source === '| aa | bb |\n| - | - |\n| cc | x |', await hybridState())

  await loadFixture('paste-table-grid-row-overflow.md', '| aa | bb |\n| - | - |\n| cc | dd |')
  await clickTableCell(1, 0)
  await pasteClipboard(markdownTablePaste)
  await record('paste-markdown-table-row-overflow-does-not-expand-rows', (state) => state.source === '| aa | bb |\n| - | - |\n| cc x | y |', await hybridState())

  await loadFixture('paste-table-grid-column-overflow.md', '| aa | bb |\n| - | - |\n| cc | dd |')
  await clickTableCell(1, 1)
  await pasteClipboard(markdownTablePaste)
  await record('paste-markdown-table-column-overflow-does-not-expand-columns', (state) => state.source === '| aa | bb |\n| - | - |\n| cc | dd x |', await hybridState())

  await loadFixture('paste-table-grid-caret.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await clickTableCell(1, 0)
  await pasteClipboard(markdownTablePaste)
  await page.keyboard.type('X', { delay: 35 })
  await page.waitForTimeout(250)
  await record('paste-markdown-table-caret-lands-in-last-pasted-cell', (state) => state.source === '| aa | bb |\n| - | - |\n| cc x | yX |\n| ee | ff |', await hybridState())

  await loadFixture('paste-table-grid-undo.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await clickTableCell(1, 0)
  await pasteClipboard(markdownTablePaste)
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('paste-markdown-table-is-one-undo-unit', (state) => state.source === '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |', await hybridState())

  await loadFixture('paste-table-mismatched-separator.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await clickTableCell(1, 0)
  await pasteClipboard('| x | y |\n| - |\n| u | v |')
  await record('paste-table-mismatched-separator-distributes-first-row', (state) => state.source === '| aa | bb |\n| - | - |\n| cc x | y |\n| ee | ff |', await hybridState())

  await loadFixture('paste-table-equals-separator.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await clickTableCell(1, 0)
  await pasteClipboard('| x | y |\n| == | == |\n| u | v |')
  await record('paste-table-equals-separator-distributes-first-row', (state) => state.source === '| aa | bb |\n| - | - |\n| cc x | y |\n| ee | ff |', await hybridState())

  await loadFixture('paste-table-inconsistent-columns.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await clickTableCell(1, 0)
  await pasteClipboard('| x | y | z |\n| - | - |\n| u | v |')
  await record('paste-table-inconsistent-columns-drops-overflow', (state) => state.source === '| aa | bb |\n| - | - |\n| cc x | y |\n| ee | ff |', await hybridState())

  await loadFixture('paste-table-header-separator-only.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await clickTableCell(1, 0)
  await pasteClipboard('| x | y |\n| - | - |')
  await record('paste-table-header-separator-only-distributes-header', (state) => state.source === '| aa | bb |\n| - | - |\n| cc x | y |\n| ee | ff |', await hybridState())

  await loadFixture('paste-table-like-without-leading-pipes.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await clickTableCell(1, 0)
  await pasteClipboard('x | y\n- | -\nu | v')
  await record('paste-table-like-without-leading-pipes-preserves-lines-literally', (state) => state.source === '| aa | bb |\n| - | - |\n| ccx \\| y<br/>- \\| -<br/>u \\| v | dd |\n| ee | ff |', await hybridState())

  await loadFixture('paste-table-then-paragraph.md', '| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |')
  await clickTableCell(1, 0)
  await pasteClipboard('| x | y |\n| - | - |\n| u | v |\n\nafter para')
  await record('paste-table-then-paragraph-does-not-truncate-markdown', (state) => state.source === '| aa | bb |\n| - | - |\n| cc\\| x \\| y \\|<br/>\\| - \\| - \\|<br/>\\| u \\| v \\|<br/><br/>after para | dd |\n| ee | ff |', await hybridState())

  await loadFixture('paste-math-shaped-inside-fence.md', '```\n$$\nabc\n$$\n```')
  await setCaretAfterText('abc')
  await pasteClipboard('x\n$$\ny')
  await record('paste-math-shaped-lines-inside-fence-stay-literal', (state) => state.source === '```\n$$\nabcx\n$$\ny\n$$\n```' && state.mathBlocks === 0, await hybridState())

  await loadFixture('paste-math-shaped-inside-html.md', '<pre>\n$$\nabc\n$$\n</pre>')
  await setCaretAfterText('abc')
  await pasteClipboard('x\n$$\ny')
  await record('paste-math-shaped-lines-inside-html-stay-literal', (state) => state.source === '<pre>\n$$\nabcx\n$$\ny\n$$\n</pre>' && state.mathBlocks === 0, await hybridState())

  await loadFixture('indented-code-math-shaped.md', '    code\n    $$\n    abc\n    $$')
  await record('indented-code-math-shaped-lines-stay-code', (state) => state.source === '    code\n    $$\n    abc\n    $$' && state.codeBlocks === 1 && state.mathBlocks === 0, await hybridState())
  await setCaretAfterText('abc')
  await pasteClipboard('x\n$$\ny')
  await record('paste-math-shaped-lines-inside-indented-code-stay-literal', (state) => state.source === '    code\n    $$\n    abcx\n    $$\n    y\n    $$' && state.codeBlocks === 1 && state.mathBlocks === 0, await hybridState())

  const indentedBlankInitial = '    code\n\n    more'
  await loadFixture('indented-code-blank-line-grouping.md', indentedBlankInitial)
  await record('indented-code-blank-line-chunks-form-one-block', (state) => state.source === indentedBlankInitial && state.codeBlocks === 1 && state.mathBlocks === 0, await hybridState())
  await setCaretAfterText('more')
  await pasteClipboard('x\n$$\ny')
  await record('paste-inside-indented-code-blank-continuation-stays-literal', (state) => state.source === '    code\n\n    morex\n    $$\n    y' && state.codeBlocks === 1 && state.mathBlocks === 0, await hybridState())
  await loadFixture('indented-code-blank-line-grouping-undo.md', indentedBlankInitial)
  await setCaretAfterText('more')
  await pasteClipboard('x\n$$\ny')
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('paste-inside-indented-code-blank-continuation-is-one-undo-unit', (state) => state.source === indentedBlankInitial && state.codeBlocks === 1, await hybridState())

  const indentedWhitespaceInitial = '    code\n   \n    more'
  await loadFixture('indented-code-whitespace-blank-grouping.md', indentedWhitespaceInitial)
  await record('indented-code-whitespace-blank-chunks-form-one-block', (state) => state.source === indentedWhitespaceInitial && state.codeBlocks === 1 && state.mathBlocks === 0 && state.blocks === 1, await hybridState({ blocks: await page.evaluate(() => window.__markdownHybridView?.state.doc.childCount) }))
  await setCaretAfterText('more')
  await pasteClipboard('x\n$$\ny')
  await record('paste-inside-indented-code-whitespace-blank-continuation-stays-literal', (state) => state.source === '    code\n   \n    morex\n    $$\n    y' && state.codeBlocks === 1 && state.mathBlocks === 0, await hybridState())
  await loadFixture('indented-code-whitespace-blank-grouping-undo.md', indentedWhitespaceInitial)
  await setCaretAfterText('more')
  await pasteClipboard('x\n$$\ny')
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('paste-inside-indented-code-whitespace-blank-continuation-is-one-undo-unit', (state) => state.source === indentedWhitespaceInitial && state.codeBlocks === 1, await hybridState())

  const indentedTabWhitespaceInitial = '    code\n\t\n    more'
  await loadFixture('indented-code-tab-whitespace-blank-grouping.md', indentedTabWhitespaceInitial)
  await record('indented-code-tab-whitespace-blank-chunks-form-one-block', (state) => state.source === indentedTabWhitespaceInitial && state.codeBlocks === 1 && state.blocks === 1, await hybridState({ blocks: await page.evaluate(() => window.__markdownHybridView?.state.doc.childCount) }))

  const whitespaceParagraphInitial = 'para\n   \nnext'
  await loadFixture('paragraph-whitespace-blank-separator.md', whitespaceParagraphInitial)
  await record('paragraph-whitespace-blank-separator-does-not-create-text-block', (state) => state.source === whitespaceParagraphInitial && state.blocks === 2, await hybridState({ blocks: await page.evaluate(() => window.__markdownHybridView?.state.doc.childCount) }))

  await loadFixture('paste-leading-space-math-closer.md', '$$\nabc\n$$')
  await setCaretAfterText('abc')
  await pasteClipboard('x\n  $$\ny')
  await record('paste-leading-space-math-closer-is-protected', (state) => state.source === '$$\nabcx\n  \\$$\ny\n$$' && state.mathBlocks === 1, await hybridState())

  await loadFixture('paste-trailing-space-math-closer.md', '$$\nabc\n$$')
  await setCaretAfterText('abc')
  await pasteClipboard('x\n$$  \ny')
  await record('paste-trailing-space-math-closer-is-protected', (state) => state.source === '$$\nabcx\n\\$$  \ny\n$$' && state.mathBlocks === 1, await hybridState())

  await loadFixture('paste-table-escaped-pipe.md', '| aa | bb | zz |\n| - | - | - |\n| cc | dd | ee |')
  await clickTableCell(1, 0)
  await pasteClipboard('| a \\| b | y |\n| - | - |\n| u | v |')
  await record('paste-table-escaped-pipe-stays-in-first-pasted-cell', (state) => state.source === '| aa | bb | zz |\n| - | - | - |\n| cc a \\| b | y |  |', await hybridState())

  const complexSelectionPaste = '# Paste\n\npara **bold**\n\n- one\n- two'
  const pastedComplexCaret = '# Paste\n\npara **bold**\n\n- one\n- twoZ'
  const recordComplexSelectionPaste = async (id, initial, setupSelection, expectedCaret) => {
    await loadFixture(`paste-${id}-caret.md`, initial)
    await setupSelection()
    await pasteClipboard(complexSelectionPaste)
    await page.keyboard.type('Z', { delay: 35 })
    await page.waitForTimeout(250)
    await record(`paste-${id}-caret`, (state) => state.source === expectedCaret, await hybridState())
    await loadFixture(`paste-${id}-undo.md`, initial)
    await page.waitForTimeout(100)
    await setupSelection()
    await pasteClipboard(complexSelectionPaste)
    await page.keyboard.press(`${modKey}+Z`)
    await page.waitForTimeout(250)
    await record(`paste-${id}-single-undo`, (state) => state.source === initial, await hybridState())
  }

  await recordComplexSelectionPaste(
    'inline-selection',
    'abc def ghi',
    async () => selectTextSpan('abc', 'abc'),
    `${pastedComplexCaret} def ghi`,
  )
  await recordComplexSelectionPaste(
    'cross-paragraph-selection',
    'abc\n\ndef\n\nghi\n',
    async () => selectFromAfterTextToDocumentEnd('abc'),
    `abc${pastedComplexCaret}\n`,
  )
  await recordComplexSelectionPaste(
    'cross-raw-block-selection',
    '- item\n\n> quote\n\n```js\ncode\n```\n\n$$\nx\n$$\nafter\n',
    async () => selectFromAfterTextToDocumentEnd('item'),
    '- item\n\n- # Paste\n\n  para **bold**\n\n  - one\n  - twoZ\n',
  )
  await recordComplexSelectionPaste(
    'cross-yaml-boundary-selection',
    '---\ntitle: b\n---\n\n- item\n\n```js\ncode\n```\nafter\n',
    async () => selectFromAfterTextToDocumentEnd('b'),
    `---\ntitle: b${pastedComplexCaret}\n---\n`,
  )
  await recordComplexSelectionPaste(
    'fence-start-crossing-selection',
    '```js\nabc\n```\nafter\n',
    async () => selectFromAfterTextToDocumentEnd('abc'),
    '```js\nabc# Paste\n\npara **bold**\n\n- one\n- twoZ\n```\nafter\n',
  )
  await recordComplexSelectionPaste(
    'math-start-crossing-selection',
    '$$\nabc\n$$\nafter\n',
    async () => selectFromAfterTextToDocumentEnd('abc'),
    '$$\nabc# Paste\n\npara **bold**\n\n- one\n- twoZ\n$$\nafter\n',
  )
  const selectionTable = 'before\n\n| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n\nafter\n'
  await recordComplexSelectionPaste(
    'table-cell-selection',
    selectionTable,
    async () => selectTextSpan('cc', 'cc'),
    'before\n\n| aa | bb |\n| - | - |\n| # Paste<br/><br/>para **bold**<br/><br/>- one<br/>- twoZ | dd |\n| ee | ff |\n\nafter\n',
  )
  await recordComplexSelectionPaste(
    'cross-table-cell-selection',
    selectionTable,
    async () => selectFromAfterTextThroughText('cc', 'dd', 1),
    'before\n\n| aa | bb |\n| - | - |\n| cc# Paste<br/><br/>para **bold**<br/><br/>- one<br/>- twoZ | d |\n| ee | ff |\n\nafter\n',
  )
  await recordComplexSelectionPaste(
    'cross-table-boundary-selection',
    selectionTable,
    async () => selectFromAfterTextToDocumentEnd('cc'),
    'before\n\n| aa | bb |\n| - | - |\n| cc# Paste<br/><br/>para **bold**<br/><br/>- one<br/>- twoZ |  |\n|  |  |\n',
  )
  const pastedComplexTableCellCaret = `${complexSelectionPaste.replace(/\n/g, '<br/>')}Z`
  const twoTableSelection = '| aa | bb |\n| - | - |\n| cc | dd |\n\n| xx | yy |\n| - | - |\n| uu | vv |\n'
  const expectedTwoTableSelectionPaste = `| aa | bb |\n| - | - |\n| cc${pastedComplexTableCellCaret} |  |\n\n|  |  |\n| - | - |\n| u | vv |\n`
  await recordComplexSelectionPaste(
    'table-to-second-table-selection',
    twoTableSelection,
    async () => selectFromAfterTextThroughText('cc', 'uu', 1),
    expectedTwoTableSelectionPaste,
  )
  await recordComplexSelectionPaste(
    'outside-to-table-selection',
    'before\n\n| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n\nafter\n',
    async () => selectFromAfterTextThroughText('before', 'dd', 1),
    `before# Paste\n\npara **bold**\n\n- one\n- twoZ\n\n|  |  |\n| - | - |\n|  | d |\n| ee | ff |\n\nafter\n`,
  )
  await recordComplexSelectionPaste(
    'table-across-paragraph-selection',
    '| aa | bb |\n| - | - |\n| cc | dd |\n\nmiddle\n\n| xx | yy |\n| - | - |\n| uu | vv |\n',
    async () => selectFromAfterTextThroughText('cc', 'uu', 1),
    expectedTwoTableSelectionPaste,
  )
  await recordComplexSelectionPaste(
    'table-selection-preserves-unrelated-row-whitespace',
    '| aa   | bb   |\n| :--- | ---: |\n| cc   | dd   |\n| ee   | ff   |',
    async () => selectFromAfterTextThroughText('cc', 'dd', 1),
    `| aa   | bb   |\n| :--- | ---: |\n| cc${pastedComplexTableCellCaret} | d |\n| ee   | ff   |`,
  )
  const boundaryTable = '| aa | bb |\n| - | - |\n| cc | dd |\n\nafter\n'
  const boundaryPrefix = `| aa | bb |\n| - | - |\n| cc${pastedComplexTableCellCaret} |  |`
  await recordComplexSelectionPaste('table-to-outside-mid-paragraph-selection', boundaryTable, async () => selectFromAfterTextThroughText('cc', 'after', 3), `${boundaryPrefix}\n\ner\n`)
  await recordComplexSelectionPaste('table-to-outside-paragraph-end-selection', boundaryTable, async () => selectFromAfterTextThroughText('cc', 'after'), `${boundaryPrefix}\n\n`)
  await recordComplexSelectionPaste('table-to-outside-following-block-selection', `${boundaryTable}\nlater\n`, async () => selectFromAfterTextThroughText('cc', 'later', 3), `${boundaryPrefix}\n\ner\n`)
  await recordComplexSelectionPaste('cross-table-endpoint-header-selection', twoTableSelection, async () => selectFromAfterTextThroughText('cc', 'xx', 1), `| aa | bb |\n| - | - |\n| cc${pastedComplexTableCellCaret} |  |\n\n| x | yy |\n| - | - |\n| uu | vv |\n`)
  await recordComplexSelectionPaste('cross-table-endpoint-cell-end-selection', twoTableSelection, async () => selectFromAfterTextThroughText('cc', 'uu'), `| aa | bb |\n| - | - |\n| cc${pastedComplexTableCellCaret} |  |\n\n|  |  |\n| - | - |\n|  | vv |\n`)

  await recordComplexSelectionPaste(
    'table-only-whole-document-selection',
    '| aa | bb |\n| - | - |\n| cc | dd |\n',
    selectWholeDocumentContent,
    `${pastedComplexCaret}\n`,
  )
  await recordComplexSelectionPaste(
    'table-leading-whole-document-selection',
    '| aa | bb |\n| - | - |\n| cc | dd |\n\nafter\n',
    selectWholeDocumentContent,
    `${pastedComplexCaret}\n`,
  )
  await recordComplexSelectionPaste(
    'whole-document-selection',
    'abc\n\ndef\n\nghi\n',
    selectWholeDocumentContent,
    `${pastedComplexCaret}\n`,
  )

  await loadFixture('paste-large-caret.md', 'abc')
  await clickHybridEnd()
  await pasteClipboard(largeMarkdownPaste)
  await page.keyboard.type('X', { delay: 35 })
  await page.waitForTimeout(250)
  await record('paste-large-markdown-caret-lands-in-final-code-content', (state) => state.source === `abc${largeMarkdownPaste.replace(/\n+$/, '').replace('code\n```', 'codeX\n```')}`, await hybridState())

  await loadFixture('paste-large-undo.md', 'abc')
  await clickHybridEnd()
  await pasteClipboard(largeMarkdownPaste)
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('paste-large-markdown-is-one-undo-unit', (state) => state.source === 'abc', await hybridState())

  await loadFixture('undo-mode-roundtrip.md', 'abc')
  await clickHybridEnd()
  await page.keyboard.type('x', { delay: 45 })
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor')
  await page.getByRole('button', { name: 'hybrid' }).click()
  await page.waitForSelector('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('mode-switch-does-not-create-undo-step', (state) => state.source === 'abc', await hybridState())

  await loadFixture('undo-source-return.md', 'abc')
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor')
  await page.locator('.source-editor .cm-content').click()
  await page.keyboard.press(`${modKey}+ArrowDown`)
  await page.keyboard.type('y', { delay: 45 })
  await page.getByRole('button', { name: 'hybrid' }).click()
  await page.waitForSelector('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
  await clickHybridEnd()
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('source-edit-undoable-after-returning-hybrid', (state) => state.source === 'abc', await hybridState())

  await loadFixture('undo-source-local.md', 'abc')
  await clickHybridEnd()
  await page.keyboard.type('x', { delay: 45 })
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor')
  await page.keyboard.press(`${modKey}+Z`)
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('source-undo-does-not-remove-preentry-hybrid-edit', (state) => state.source === 'abcx', await hybridState())

  await loadFixture('undo-source-edit-local.md', 'abc')
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor')
  await page.locator('.source-editor .cm-content').click()
  await page.keyboard.press(`${modKey}+ArrowDown`)
  await page.keyboard.type('y', { delay: 45 })
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('source-undo-removes-source-edit-locally', (state) => state.source === 'abc', await hybridState())

  await loadFixture('hybrid-redo.md', 'abc')
  await clickHybridEnd()
  await page.keyboard.type('x', { delay: 45 })
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(180)
  await page.keyboard.press('Shift+Meta+Z')
  await page.waitForTimeout(250)
  await record('hybrid-redo-restores-undo-in-same-surface', (state) => state.source === 'abcx', await hybridState())

  await loadFixture('redo-mode-boundary.md', 'abc')
  await clickHybridEnd()
  await page.keyboard.type('x', { delay: 45 })
  await page.keyboard.press(`${modKey}+Z`)
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor')
  await page.keyboard.press('Shift+Meta+Z')
  await page.waitForTimeout(250)
  await record('redo-does-not-cross-hybrid-to-source', (state) => state.source === 'abc', await hybridState())

  await loadFixture('block-start-heading.md', '# abc')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowUp`)
  await page.keyboard.type('X', { delay: 35 })
  await page.waitForTimeout(250)
  await record('hybrid-document-start-inserts-after-heading-marker', (state) => state.source === '# Xabc', await hybridState())

  await loadFixture('yaml-start.md', '')
  await clickHybridEnd()
  await page.keyboard.type('---', { delay: 35 })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  await record('document-start-hyphen-run-opens-yaml-frontmatter', (state) => state.source === '---\n\n---\n\n', await hybridState())

  await loadFixture('hr-after-paragraph.md', 'intro')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('---', { delay: 35 })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  await record('blank-separated-hyphen-run-becomes-horizontal-rule', (state) => state.source === 'intro\n\n---\n\n' && state.text.includes('intro'), await hybridState())

  await typeAndInspect('emoji-shortcode-transforms-continuously', '', ':smile:', (state) => state.source === ':smile:' && state.emojis === 1)
  await typeAndInspect('subscript-transforms-continuously', '', 'H~2~O', (state) => state.source === 'H~2~O' && state.subscripts === 1)
  await typeAndInspect('superscript-transforms-continuously', '', 'X^2^', (state) => state.source === 'X^2^' && state.superscripts === 1)
  await typeAndInspect('unknown-emoji-shortcode-remains-literal', '', ':unknown:', (state) => state.source === ':unknown:' && state.emojis === 0)
  await loadFixture('code-fence-enter.md', '')
  await clickHybridEnd()
  await page.keyboard.type('```', { delay: 35 })
  await page.keyboard.press('Enter')
  await page.keyboard.type('abc', { delay: 35 })
  await page.waitForTimeout(350)
  await record('code-fence-enter-opens-structural-block', (state) => state.source === '```\nabc\n```\n\n' && state.codeBlocks === 1, await hybridState())

  await loadFixture('math-fence-enter.md', '')
  await clickHybridEnd()
  await page.keyboard.type('$$', { delay: 35 })
  await page.keyboard.press('Enter')
  await page.keyboard.type('x^2', { delay: 35 })
  await page.waitForTimeout(350)
  await record('math-fence-enter-opens-structural-block', (state) => state.source === '$$\nx^2\n$$\n\n' && state.mathBlocks === 1, await hybridState())

  await typeAndInspect('dollar-does-not-autopair-in-default-profile', '', '$', (state) => state.source === '$')
  await typeAndInspect('autolink-transforms-continuously', '', '<https://example.com>', (state) => state.source === '<https://example.com>' && state.links === 1)
  await typeAndInspect('bare-url-autolinks-continuously', '', 'https://example.com', (state) => state.source === 'https://example.com' && state.links === 1)
  await typeAndInspect('bare-www-autolinks-continuously', '', 'www.example.com', (state) => state.source === 'www.example.com' && state.links === 1)
  await typeAndInspect('bare-email-autolinks-continuously', '', 'a@example.com', (state) => state.source === 'a@example.com' && state.links === 1)

  for (const [name, source, expectedLinks, expectedHref] of [
    ['www-expanded', 'www.example.com/a?x=1', 1, 'http://www.example.com/a?x=1'],
    ['email-expanded', 'a@example.com', 1, 'mailto:a@example.com'],
    ['ftp-literal', 'ftp://example.com/a', 0, null],
    ['email-no-tld-literal', 'a@example', 0, null],
    ['www-short-host-literal', 'www.x', 0, null],
    ['www-single-label-literal', 'www.example', 0, null],
    ['uppercase-scheme', 'HTTPS://EXAMPLE.COM/A', 1, 'HTTPS://EXAMPLE.COM/A'],
    ['midword-scheme', 'xhttps://example.com', 1, 'https://example.com'],
    ['period-trimmed', 'https://example.com.', 1, 'https://example.com'],
    ['comma-trimmed', 'https://example.com,', 1, 'https://example.com'],
    ['question-trimmed', 'https://example.com?', 1, 'https://example.com'],
    ['exclaim-trimmed', 'https://example.com!', 1, 'https://example.com'],
    ['outer-paren-trimmed', '(https://example.com)', 1, 'https://example.com'],
    ['outer-bracket-trimmed', '[https://example.com]', 1, 'https://example.com'],
    ['balanced-parens-kept', 'https://example.com/a(b)', 1, 'https://example.com/a(b)'],
    ['unclosed-paren-kept', 'https://example.com/a(b', 1, 'https://example.com/a(b'],
    ['unicode-stops-url', 'https://example.com/你好', 1, 'https://example.com/'],
    ['email-stops-before-path', 'a@example.com/x', 1, 'mailto:a@example.com'],
    ['email-stops-before-query', 'a@example.com?x=1', 1, 'mailto:a@example.com'],
    ['single-quote-trimmed', "https://example.com'", 1, 'https://example.com'],
    ['double-quote-trimmed', 'https://example.com"', 1, 'https://example.com'],
  ]) {
    await loadFixture(`autolink-${name}.md`, source)
    const autolinkState = await hybridState({
      hrefs: await hybridEditor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('href'))),
    })
    await record(`autolink-${name}`, (state) => state.source === source && state.links === expectedLinks && (expectedHref === null || state.hrefs[0] === expectedHref), autolinkState)
  }
  await loadFixture('footnote-reference.md', '')
  await clickHybridEnd()
  await page.keyboard.type('note[^1]x', { delay: 35 })
  await page.waitForTimeout(350)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowRight')
  await record('footnote-reference-transforms-continuously', (state) => state.source === 'note[^1]x' && state.footnoteReferences === 1, await hybridState())


  await loadFixture('blank-arrowdown-type.md', 'abc\n\ndef')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowUp`)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(250)
  await record('blank-separator-arrowdown-lands-in-following-paragraph', (state) => state.source === 'abc\n\nxdef', await hybridState())

  await loadFixture('blank-arrowdown-backspace.md', 'abc\n\ndef')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowUp`)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(250)
  await record('blank-separator-backspace-joins-surrounding-paragraphs', (state) => state.source === 'abcdef', await hybridState())

  await loadFixture('blank-arrowdown-enter.md', 'abc\n\ndef')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowUp`)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  await record('blank-separated-paragraph-enter-inserts-new-paragraph-boundary', (state) => state.source === 'abc\n\n\n\ndef', await hybridState())


  await loadFixture('multi-blank-arrowdown-type.md', 'abc\n\n\ndef')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowUp`)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(250)
  await record('multiple-blank-separators-preserve-source-and-arrow-into-following-paragraph', (state) => state.source === 'abc\n\n\nxdef', await hybridState())


  await loadFixture('softbreak-inline-strong.md', '')
  await clickHybridEnd()
  await page.keyboard.type('**abc', { delay: 35 })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('def**', { delay: 35 })
  await page.waitForTimeout(350)
  await record('strong-inline-construct-spans-softbreak-lines', (state) => state.source === '**abc\ndef**' && state.strong >= 1, await hybridState())


  await loadFixture('list-tab-shift-tab.md', '- parent')
  await clickHybridEnd()
  await page.keyboard.press('Tab')
  await page.waitForTimeout(220)
  await record('list-tab-indents-item-in-hybrid-editor', (state) => state.source === '  - parent' && state.listItems === 1, await hybridState())
  await clickHybridEnd()
  await page.keyboard.press('Shift+Tab')
  await page.waitForTimeout(220)
  await record('list-shift-tab-outdents-item-in-hybrid-editor', (state) => state.source === '- parent' && state.listItems === 1, await hybridState())

  await loadFixture('ordered-enter-renumber.md', '1. first\n2. second\n3. third')
  await hybridEditor().locator('.token-spike-ordered-list-item').first().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  await record('ordered-list-enter-renumbers-following-items-in-hybrid-editor', (state) => state.source === '1. first\n2. \n3. second\n4. third', await hybridState())

  await loadFixture('empty-list-enter-exit.md', '- one\n- ')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  await record('empty-list-item-enter-exits-list-in-hybrid-editor', (state) => state.source === '- one\n' && state.listItems === 1, await hybridState())


  await loadFixture('empty-list-continuation-enter.md', '- abc\n  ')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(260)
  await record('empty-list-continuation-enter-creates-sibling-item', (state) => state.source === '- abc\n- ', await hybridState())

  await loadFixture('empty-list-continuation-backspace.md', '- abc\n  ')
  await clickHybridEnd()
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(260)
  await record('empty-list-continuation-backspace-removes-continuation-line', (state) => state.source === '- abc', await hybridState())

  await loadFixture('nested-list-continuation-enter.md', '- parent\n  - child\n  cont')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(260)
  await record('nested-list-continuation-enter-uses-nearest-list-level', (state) => state.source === '- parent\n  - child\n  cont\n  - x', await hybridState())


  await loadFixture('quote-enter.md', '> abc')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('quote-enter-creates-empty-quote-line-and-new-quote-item', (state) => state.source === '> abc\n>\n> x', await hybridState())

  await loadFixture('empty-quote-enter.md', '> ')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await record('empty-quote-enter-exits-quote', (state) => state.source === '', await hybridState())

  await loadFixture('nested-quote-enter.md', '>> child')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('nested-quote-enter-preserves-nested-prefix', (state) => state.source === '>> child\n>>\n>> x', await hybridState())

  await loadFixture('quote-start-backspace.md', '> abc')
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+ArrowUp`)
  await page.keyboard.press('Backspace')
  await record('quote-start-backspace-removes-quote-marker', (state) => state.source === 'abc', await hybridState())


  await loadFixture('ordered-continuation-enter-regression.md', '1. abc\n  cont')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('ordered-continuation-enter-increments-only-once', (state) => state.source === '1. abc\n  cont\n2. x', await hybridState())

  await loadFixture('task-continuation-enter-regression.md', '- [ ] abc\n  cont')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('task-continuation-enter-preserves-checkbox', (state) => state.source === '- [ ] abc\n  cont\n- [ ] x', await hybridState())

  await loadFixture('fence-marker-continuation-regression.md', '- parent\n  ```\n  - not-a-list\n  ```\n  cont')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('fenced-code-marker-text-does-not-own-continuation-enter', (state) => state.source === '- parent\n  ```\n  - not-a-list\n  ```\n  cont\n- x', await hybridState())

  await loadFixture('ordered-empty-continuation-renumber-regression.md', '1. abc\n  \n2. next')
  await clickHybridEnd()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('ordered-empty-continuation-enter-renumbers-following-items', (state) => state.source === '1. abc\n2. x\n3. next', await hybridState())

  await loadFixture('empty-continuation-backspace-caret.md', '- abc\n  ')
  await clickHybridEnd()
  await page.keyboard.press('Backspace')
  await page.keyboard.type('x', { delay: 35 })
  await record('empty-list-continuation-backspace-restores-caret-to-previous-line-end', (state) => state.source === '- abcx', await hybridState())

  await loadFixture('quote-double-enter-exit-regression.md', '> abc')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('second-enter-on-empty-quote-exits-after-quote-block', (state) => state.source === '> abc\n>\nx', await hybridState())


  await loadFixture('ordered-renumber-skips-fenced-literal.md', '- parent\n  1. abc\n    \n  ```\n  2. literal\n  ```\n  2. next')
  await clickHybridEnd()
  for (let index = 0; index < 4; index += 1) await page.keyboard.press('ArrowUp')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('ordered-empty-continuation-renumber-skips-fenced-literal', (state) => state.source === '- parent\n  1. abc\n  2. x\n  ```\n  2. literal\n  ```\n  3. next', await hybridState())

  await loadFixture('yaml-scalar-does-not-disable-list-scan.md', '---\nvalue: |\n  ```\n---\n1. abc\n  cont')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('yaml-scalar-backticks-do-not-own-continuation-enter', (state) => state.source === '---\nvalue: |\n  ```\n---\n1. abc\n  cont\n2. x', await hybridState())

  await loadFixture('mixed-nested-ordered-renumber.md', '- parent\n  1. abc\n    cont\n  2. next')
  await clickHybridEnd()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('mixed-nested-ordered-continuation-renumbers-following-items', (state) => state.source === '- parent\n  1. abc\n    cont\n  2. x\n  3. next', await hybridState())

  await loadFixture('multiline-quote-enter.md', '> first\n> second')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('multiline-quote-enter-preserves-quote-separator-shape', (state) => state.source === '> first\n> second\n>\n> x', await hybridState())

  await loadFixture('trailing-empty-quote-enter.md', '> abc\n>')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await record('empty-quote-after-quote-enter-creates-new-quote-line', (state) => state.source === '> abc\n>\n> ', await hybridState())

  await loadFixture('list-quote-enter.md', '- parent\n  > quote')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('list-quote-enter-preserves-indented-quote-shape', (state) => state.source === '- parent\n  > quote\n  >\n  > x', await hybridState())

  await loadFixture('empty-list-quote-enter.md', '- parent\n  > ')
  await clickHybridEnd()
  await page.keyboard.press('Enter')
  await record('empty-list-quote-enter-removes-marker-preserving-indent', (state) => state.source === '- parent\n  ', await hybridState())

  await loadFixture('empty-list-quote-backspace.md', '- parent\n  > ')
  await clickHybridEnd()
  await page.keyboard.press('Backspace')
  await record('empty-list-quote-backspace-removes-marker-preserving-indent', (state) => state.source === '- parent\n  ', await hybridState())


  await loadFixture('quote-softbreak-inline.md', '> **abc\n> def**')
  await record('quote-softbreak-spans-inline-strong', (state) => state.source === '> **abc\n> def**' && state.strong >= 1, await hybridState())

  await loadFixture('list-softbreak-inline.md', '- **abc\n  def**')
  await record('list-continuation-softbreak-spans-inline-strong', (state) => state.source === '- **abc\n  def**' && state.strong >= 1, await hybridState())

  await loadFixture('table-shift-enter-inline.md', '| A |\n| --- |\n| x |')
  await clickHybridEnd()
  await page.keyboard.type('**ab', { delay: 35 })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('cd**', { delay: 35 })
  await record('table-shiftenter-inserts-br-and-preserves-inline-strong', (state) => state.source === '| A |\n| --- |\n| x**ab<br />cd** |' && state.strong >= 1, await hybridState())

  await loadFixture('empty-list-quote-after-content-backspace.md', '- parent\n  > quote\n  > ')
  await clickHybridEnd()
  await page.keyboard.press('Backspace')
  await page.keyboard.type('x', { delay: 35 })
  await record('empty-list-quote-after-content-backspace-returns-to-previous-quote-end', (state) => state.source === '- parent\n  > quotex', await hybridState())

  await loadFixture('ordered-renumber-stops-at-top-level-fence.md', '1. abc\n  \n~~~\n2. literal\n~~~\n9. other')
  await clickHybridEnd()
  for (let index = 0; index < 4; index += 1) await page.keyboard.press('ArrowUp')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('ordered-renumber-stops-at-top-level-fence', (state) => state.source === '1. abc\n2. x\n~~~\n2. literal\n~~~\n9. other', await hybridState())

  await loadFixture('list-softbreak-link-roundtrip.md', '- [abc\n  ](u) tail')
  await record('list-softbreak-spans-inline-link-and-preserves-destination', (state) => state.source === '- [abc\n  ](u) tail' && state.links >= 1, await hybridState())

  await loadFixture('mixed-nested-ordered-renumber-indent-two.md', '- parent\n  1. abc\n  cont\n  2. next')
  await clickHybridEnd()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('mixed-indent-two-ordered-continuation-renumbers-following-items', (state) => state.source === '- parent\n  1. abc\n  cont\n  2. x\n  3. next', await hybridState())

  await loadFixture('quote-softbreak-link.md', '>> [ab\n>> cd](https://example.com)')
  const quoteLinkDetails = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.editor-column [data-testid=token-hybrid-editor] .ProseMirror a'))
      .map((anchor) => ({ text: anchor.textContent, href: anchor.getAttribute('href') })),
  )
  await record('quote-softbreak-spans-inline-link', (state) =>
    state.source === '>> [ab\n>> cd](https://example.com)'
    && JSON.stringify(state.linkDetails) === JSON.stringify([
      { text: 'ab', href: 'https://example.com' },
      { text: 'cd', href: 'https://example.com' },
    ]), { ...(await hybridState()), linkDetails: quoteLinkDetails })

  await loadFixture('empty-list-quote-no-trailing-space-backspace.md', '- parent\n  > quote\n  >')
  await clickHybridEnd()
  await page.keyboard.press('Backspace')
  await page.keyboard.type('x', { delay: 35 })
  await record('empty-list-quote-no-trailing-space-backspace-returns-to-previous-quote-end', (state) => state.source === '- parent\n  > quotex', await hybridState())

  await loadFixture('table-shiftenter-replaces-selection.md', '| A |\n| --- |\n| x |')
  await clickHybridEnd()
  await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press('Shift+Enter')
  await record('table-shiftenter-replaces-selected-cell-text', (state) => state.source === '| A |\n| --- |\n| <br /> |', await hybridState())

  await loadFixture('table-shiftenter-cross-cell-selection.md', '| A | B |\n| --- | --- |\n| x | y |')
  await selectTextSpan('x', 'y')
  await page.keyboard.press('Shift+Enter')
  await record('table-shiftenter-cross-cell-selection-preserves-table-structure', (state) => state.source === '| A | B |\n| --- | --- |\n| x | y |' && state.tables === 1, await hybridState())

  await loadFixture('fenced-pipe-lines-are-not-table-editing.md', '~~~\n| A |\n| --- |\n| x |\n~~~')
  await setCaretAfterText('x')
  await page.keyboard.press('Shift+Enter')
  await record('shiftenter-inside-fenced-pipe-text-inserts-code-newline-not-table-command', (state) => state.source === '~~~\n| A |\n| --- |\n| x\n |\n~~~' && state.tables === 0 && state.codeBlocks === 1, await hybridState())

  await loadFixture('table-shiftenter-virtual-cell.md', '| A | B |\n| - | - |\n| x |')
  await hybridEditor().locator('.token-spike-table-cell-virtual').first().click()
  await page.keyboard.press('Shift+Enter')
  await record('table-shiftenter-in-virtual-cell-does-not-write-outside-final-pipe', (state) => state.source === '| A | B |\n| - | - |\n| x |', await hybridState())

  await loadFixture('fenced-content-does-not-close-list-inline.md', '- **abc\n  ```\n  def**\n  ```')
  await record('fenced-content-does-not-close-inline-construct-across-block-boundary', (state) => state.source === '- **abc\n  ```\n  def**\n  ```' && state.strong === 0, await hybridState())

  await loadFixture('mismatched-fence-marker-keeps-list-content-raw.md', '````\n~~~\n9. literal\n`````')
  await record('mismatched-fence-marker-keeps-list-like-content-in-code-block', (state) => state.source === '````\n~~~\n9. literal\n`````' && state.codeBlocks === 1 && state.listItems === 0, await hybridState())

  await loadFixture('paragraph-fenced-content-does-not-close-inline.md', '**abc\n~~~\ndef**\n~~~')
  await record('paragraph-fenced-content-does-not-close-inline-strong', (state) => state.source === '**abc\n~~~\ndef**\n~~~' && state.strong === 0, await hybridState())

  await loadFixture('quote-fenced-content-does-not-close-inline.md', '> **abc\n> ~~~\n> def**\n> ~~~')
  await record('quote-fenced-content-does-not-close-inline-strong', (state) => state.source === '> **abc\n> ~~~\n> def**\n> ~~~' && state.strong === 0, await hybridState())

  await loadFixture('one-space-top-level-fence-renumber.md', '1. abc\n ~~~\nraw\n ~~~\n9. other')
  await setCaretAfterText('abc')
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('ordered-renumber-treats-one-space-fence-as-top-level-boundary', (state) => state.source === '1. abc\n2. x\n ~~~\nraw\n ~~~\n9. other', await hybridState())

  await loadFixture('fence-info-text-does-not-close-renumber.md', '1. abc\n   ~~~\n   ~~~info\n   raw\n   ~~~~\n9. next')
  await setCaretAfterText('abc')
  await page.keyboard.press('Enter')
  await page.keyboard.type('x', { delay: 35 })
  await record('ordered-renumber-fence-info-text-does-not-close-code-block', (state) => state.source === '1. abc\n2. x\n   ~~~\n   ~~~info\n   raw\n   ~~~~\n3. next', await hybridState())

  await loadFixture('table-br-visual-rendering.md', '| A |\n| --- |\n| x**ab<br />cd** |')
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
      if (!node) return undefined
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
  await record('table-br-renders-as-visual-line-break', (state) =>
    state.source === '| A |\n| --- |\n| x**ab<br />cd** |'
    && brVisual?.atoms === 6
    && brVisual?.pseudoDisplay === 'block'
    && brVisual.afterY > brVisual.beforeY, { ...(await hybridState()), brVisual })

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
  await record('active-table-br-expands-source-without-visual-break', (actual) => actual.activeAtoms === 6 && actual.pseudoDisplay === 'none', brActive)

  await loadFixture('adjacent-br-visual-rendering.md', 'x<br /><br />y')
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
      beforeY: before?.y ?? 0,
      afterY: after?.y ?? 0,
      deltaY: (after?.y ?? 0) - (before?.y ?? 0),
    }
  })
  await record('adjacent-br-markers-render-blank-visual-line', (state) =>
    state.source === 'x<br /><br />y'
    && adjacentBrVisual.breakEnds === 2
    && adjacentBrVisual.deltaY > 34, { ...(await hybridState()), adjacentBrVisual })

  await loadFixture('outer-construct-does-not-activate-br.md', 'x**ab<br />cd**')
  await setCaretAfterText('a')
  await page.waitForTimeout(200)
  const outerStrongBrState = await page.evaluate(() => {
    const end = document.querySelector('[data-roles~="html-break-end"]')
    return {
      activeHtmlAtoms: document.querySelectorAll('[data-roles~="html-break"].md-syntax-active').length,
      pseudoDisplay: end ? getComputedStyle(end, '::after').display : '',
    }
  })
  await record('outer-strong-activation-preserves-inner-br-visual-break', (actual) => actual.activeHtmlAtoms === 0 && actual.pseudoDisplay === 'block', outerStrongBrState)

  await loadFixture('br-after-nonbmp.md', '😀x<br>y')
  const nonBmpBrState = await hybridState({
    htmlBreakAtoms: await hybridEditor().locator('[data-roles~="html-break"]').count(),
  })
  await record('br-after-nonbmp-keeps-source-and-atoms', (state) =>
    state.source === '😀x<br>y' && state.htmlBreakAtoms === 4, nonBmpBrState)

  for (const [id, markdown] of [
    ['br-in-bare-url-remains-literal', 'https://example.com/<br>'],
    ['br-in-html-attribute-remains-literal', '<div title="<br>">x'],
    ['br-in-html-comment-remains-literal', '<!-- <br> -->x'],
  ]) {
    await loadFixture(`${id}.md`, markdown)
    const literalBrState = await hybridState({
      htmlBreakAtoms: await hybridEditor().locator('[data-roles~="html-break"]').count(),
    })
    await record(id, (state) => state.source === markdown && state.htmlBreakAtoms === 0, literalBrState)
  }

  await loadFixture('indented-code.md', 'before\n\n    code<br>line\n    next **literal**\n\nafter')
  const indentedCodeState = await hybridState({
    codeLines: await hybridEditor().locator('.token-spike-code-line').count(),
    htmlBreakAtoms: await hybridEditor().locator('[data-roles~="html-break"]').count(),
  })
  await record('indented-code-renders-literal-code-block', (state) =>
    state.source === 'before\n\n    code<br>line\n    next **literal**\n\nafter'
    && state.codeBlocks === 1
    && state.codeLines === 2
    && state.htmlBreakAtoms === 0
    && state.strong === 0, indentedCodeState)

  await setCaretAfterText('next **lit')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  await record('indented-code-enter-preserves-indentation', (state) =>
    state.source === 'before\n\n    code<br>line\n    next **lit\n    eral**\n\nafter'
    && state.codeBlocks === 1, await hybridState())

  const yamlTableSource = '---\ntitle: name\n~~~\n---\n\n| A | B |\n| - | - |\n| x | y |'
  await loadFixture('yaml-fence-table-cross-cell.md', yamlTableSource)
  await selectTextSpan('x', 'y')
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(350)
  await record('yaml-fence-cross-cell-shift-enter-preserves-table', (state) => state.source === yamlTableSource, await hybridState())

  await loadFixture('fenced-single-pipe-shift-enter.md', '~~~\n| x |\n~~~')
  await setCaretAfterText('| x |')
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(350)
  await record('fenced-single-pipe-shift-enter-does-not-create-table', (state) => state.source === '~~~\n| x |\n\n~~~', await hybridState())

  await loadFixture('nested-quote-fence-inline.md', '> ~~~\n>> ~~~\n> **inside**\n> ~~~')
  await record('nested-quote-fence-does-not-close-outer-fence', (state) => state.source === '> ~~~\n>> ~~~\n> **inside**\n> ~~~' && state.strong === 0, await hybridState())

  await loadFixture('fenced-pipe-toolbar.md', '~~~\n| A |\n| - |\n| x |\n~~~')
  await setCaretAfterText('x')
  await page.waitForTimeout(300)
  const fencedTableUi = await page.evaluate(async () => ({
    toolbars: document.querySelectorAll('[data-testid=table-context-toolbar]').length,
    copyTable: await window.__markdownHybridView.copyTable(),
  }))
  await record('fenced-pipe-text-has-no-table-toolbar-or-copy', (actual) => actual.toolbars === 0 && actual.copyTable === false, fencedTableUi)

  await loadFixture('indented-table-code.md', '    | h |\n    | - |\n    | x |')
  await setCaretAfterText('x')
  await page.waitForTimeout(300)
  const indentedTableUi = await page.evaluate(async () => ({
    toolbars: document.querySelectorAll('[data-testid=table-context-toolbar]').length,
    copyTable: await window.__markdownHybridView.copyTable(),
    deleteTable: window.__markdownHybridView.runTableCommand('table-delete'),
    source: window.__markdownHybridView.getMarkdown(),
  }))
  await record('indented-table-code-has-no-table-commands', (actual) =>
    actual.toolbars === 0 && actual.copyTable === false && actual.deleteTable === false && actual.source === '    | h |\n    | - |\n    | x |', indentedTableUi)

  await loadFixture('fourth-space-retokenizes.md', '   abc')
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
  await record('fourth-space-retokenizes-indented-code', (state) => state.source === '    abc' && state.codeBlocks === 1, await hybridState())

  await loadFixture('extra-indented-code-lines.md', '    first\n      indented\n    next **literal**')
  await record('extra-indented-lines-stay-in-one-code-block', (state) =>
    state.source === '    first\n      indented\n    next **literal**' && state.codeBlocks === 1 && state.strong === 0, await hybridState())

  await loadFixture('br-after-inline-code-comment.md', '`<!--` <br>after')
  const inlineCommentBr = await hybridState({
    htmlBreakAtoms: await hybridEditor().locator('[data-roles~="html-break"]').count(),
  })
  await record('br-after-inline-code-comment-tokenizes', (state) => state.source === '`<!--` <br>after' && state.htmlBreakAtoms === 4, inlineCommentBr)

  await loadFixture('br-in-paragraph-continuation.md', 'paragraph\n    x<br>y')
  const continuationBr = await hybridState({
    htmlBreakAtoms: await hybridEditor().locator('[data-roles~="html-break"]').count(),
  })
  await record('br-in-four-space-paragraph-continuation-tokenizes', (state) =>
    state.source === 'paragraph\n    x<br>y' && state.htmlBreakAtoms === 4 && state.codeBlocks === 0, continuationBr)

  await loadFixture('tab-indented-code.md', 'before\n\n\tcode<br>line\n\tafter **literal**\n\nafter')
  await record('tab-indented-code-renders-literal-code-block', (state) =>
    state.source === 'before\n\n\tcode<br>line\n\tafter **literal**\n\nafter'
    && state.codeBlocks === 1
    && state.htmlBreakAtoms === 0
    && state.strong === 0, await hybridState({ htmlBreakAtoms: await hybridEditor().locator('[data-roles~="html-break"]').count() }))

  await loadFixture('quote-fence-ends-with-quote.md', '> ~~~\n> code\n\nafter **bold**\n\n| A |\n| - |\n| x |')
  await record('unclosed-quote-fence-ends-when-quote-ends', (state) =>
    state.source === '> ~~~\n> code\n\nafter **bold**\n\n| A |\n| - |\n| x |'
    && state.strong === 1
    && state.tables === 1, await hybridState())
  await setCaretAfterText('x')
  await page.waitForTimeout(250)
  const afterQuoteFenceTable = await page.evaluate(async () => ({
    toolbar: document.querySelectorAll('[data-testid=table-context-toolbar]').length,
    copyTable: await window.__markdownHybridView.copyTable(),
  }))
  await record('table-after-unclosed-quote-fence-remains-editable', (actual) => actual.toolbar === 1 && actual.copyTable === true, afterQuoteFenceTable)

  await loadFixture('mod-b-wraps-selection.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('mod-b-wraps-selection-in-strong', (state) => state.source === '**abc**' && state.strong === 1, await hybridState())
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('mod-b-unwraps-strong-selection', (state) => state.source === 'abc' && state.strong === 0, await hybridState())

  await loadFixture('mod-i-wraps-selection.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const emphasisWrap = await hybridState({
    emphasis: await hybridEditor().locator('em').count(),
  })
  await record('mod-i-wraps-selection-in-emphasis', (state) => state.source === '*abc*' && state.emphasis === 1, emphasisWrap)
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const emphasisUnwrap = await hybridState({
    emphasis: await hybridEditor().locator('em').count(),
  })
  await record('mod-i-unwraps-emphasis-selection', (state) => state.source === 'abc' && state.emphasis === 0, emphasisUnwrap)

  await loadFixture('mod-i-empty-selection.md', '')
  await clickHybridEnd()
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(250)
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(350)
  const emptyEmphasisState = await hybridState({
    emphasis: await hybridEditor().locator('em').count(),
  })
  await record('mod-i-empty-selection-creates-emphasis-template', (state) =>
    state.source === '*x*' && state.emphasis === 1, emptyEmphasisState)

  await loadFixture('format-shortcuts-ignore-raw-blocks.md', '~~~\nabc\n~~~')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('format-shortcuts-ignore-fenced-code', (state) => state.source === '~~~\nabc\n~~~' && state.strong === 0, await hybridState())

  await loadFixture('format-shortcuts-ignore-cross-block.md', 'abc\n\ndef')
  await selectTextSpan('a', 'f')
  await page.keyboard.press(`${modKey}+b`)
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('format-shortcuts-ignore-cross-block-selection', (state) => state.source === 'abc\n\ndef' && state.strong === 0, await hybridState())

  await loadFixture('format-shortcuts-ignore-quoted-fence.md', '> ~~~\n> abc\n> ~~~')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('format-shortcuts-ignore-quoted-fenced-code', (state) => state.source === '> ~~~\n> abc\n> ~~~' && state.strong === 0, await hybridState())

  await loadFixture('format-shortcuts-ignore-html-block.md', '<pre>\nabc\n</pre>')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('format-shortcuts-ignore-html-block', (state) => state.source === '<pre>\nabc\n</pre>' && state.strong === 0, await hybridState())

  await loadFixture('format-shortcuts-soft-wrap.md', 'abc\ndef')
  await selectTextSpan('a', 'f')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('mod-b-wraps-soft-wrapped-paragraph-lines', (state) => state.source === '**abc\ndef**' && state.strong > 0, await hybridState())

  await loadFixture('format-shortcuts-ignore-fence-info.md', '> ~~~js\n> abc\n> ~~~')
  await selectTextSpan('j', 's')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('format-shortcuts-ignore-quoted-fence-info-line', (state) => state.source === '> ~~~js\n> abc\n> ~~~' && state.strong === 0, await hybridState())

  await loadFixture('format-shortcuts-ignore-quoted-html.md', '> <pre>\n> abc\n> </pre>')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('format-shortcuts-ignore-quoted-html-block', (state) => state.source === '> <pre>\n> abc\n> </pre>' && state.strong === 0, await hybridState())

  await loadFixture('fence-html-no-poison.md', '~~~\n<pre>\n~~~\n\nabc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('fenced-html-text-does-not-poison-following-format', (state) => state.source === '~~~\n<pre>\n~~~\n\n**abc**', await hybridState())

  await loadFixture('html-inline-literal.md', '<pre>\n**abc**\n</pre>')
  await record('html-block-inline-markup-stays-literal', (state) => state.source === '<pre>\n**abc**\n</pre>' && state.strong === 0, await hybridState())

  await loadFixture('format-shortcuts-indented-soft-wrap.md', 'abc\n def')
  await selectTextSpan('a', 'f')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('mod-b-wraps-indented-soft-wrap-continuation', (state) => state.source === '**abc\n def**' && state.strong > 0, await hybridState())

  await loadFixture('format-shortcuts-cross-fence.md', 'abc\n\n~~~\ndef\n~~~')
  await selectTextSpan('a', 'f')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('format-shortcuts-ignore-cross-fence-selection', (state) => state.source === 'abc\n\n~~~\ndef\n~~~' && state.strong === 0, await hybridState())

  await loadFixture('space-only-strong-template.md', ' ')
  await clickHybridEnd()
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  const spacedStrongTemplateState = await hybridState({
    thematicBreaks: await hybridEditor().locator('.token-spike-thematic-break').count(),
  })
  await record('space-only-strong-template-stays-editable', (state) => state.source === ' ****' && state.thematicBreaks === 0, spacedStrongTemplateState)

  await loadFixture('spaced-star-thematic-break.md', '* * *')
  const spacedBreakState = await hybridState({
    thematicBreaks: await hybridEditor().locator('.token-spike-thematic-break').count(),
  })
  await record('spaced-star-run-renders-thematic-break', (state) => state.source === '* * *' && state.thematicBreaks === 1, spacedBreakState)

  await loadFixture('strong-template-trailing-space.md', '**** ')
  const strongTemplateSpaceState = await hybridState({
    thematicBreaks: await hybridEditor().locator('.token-spike-thematic-break').count(),
  })
  await record('strong-template-with-trailing-space-stays-editable', (state) => state.source === '**** ' && state.thematicBreaks === 0, strongTemplateSpaceState)

  await loadFixture('mod-b-empty-selection.md', '')
  await clickHybridEnd()
  await page.keyboard.press(`${modKey}+b`)
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(350)
  await record('mod-b-empty-selection-creates-strong-template', (state) => state.source === '**x**' && state.strong === 1, await hybridState())

  await loadFixture('mod-i-inside-strong-nests.md', '**abc**')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const nestedFormatState = await hybridState({ emphasis: await hybridEditor().locator('em').count() })
  await record('mod-i-inside-strong-preserves-strong-and-nests-emphasis', (state) =>
    state.source === '***abc***' && state.strong === 1 && state.emphasis === 1, nestedFormatState)

  await loadFixture('mod-i-inline-code-ignored.md', '`*abc*`')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('mod-i-inside-inline-code-is-ignored', (state) => state.source === '`*abc*`', await hybridState())

  await loadFixture('mod-i-underscore-unwrap.md', '_abc_')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const underscoreState = await hybridState({ emphasis: await hybridEditor().locator('em').count() })
  await record('mod-i-unwraps-underscore-emphasis', (state) => state.source === 'abc' && state.emphasis === 0, underscoreState)

  await loadFixture('mod-i-trailing-space.md', 'abc def')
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
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const trailingSpaceState = await hybridState({ emphasis: await hybridEditor().locator('em').count() })
  await record('mod-i-keeps-trailing-space-outside-delimiter', (state) =>
    state.source === '*abc* def' && state.emphasis === 1, trailingSpaceState)

  await loadFixture('mod-i-star-end.md', '*')
  await clickHybridEnd()
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const starEndState = await hybridState({
    thematicBreaks: await hybridEditor().locator('.token-spike-thematic-break').count(),
  })
  await record('mod-i-at-star-end-does-not-create-thematic-break', (state) =>
    state.source === '*' && state.thematicBreaks === 0, starEndState)

  await loadFixture('mod-b-trailing-space.md', 'abc def')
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
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('mod-b-keeps-trailing-space-outside-delimiter', (state) =>
    state.source === '**abc** def' && state.strong === 1, await hybridState())

  await loadFixture('mod-i-literal-underscores.md', 'foo_bar_baz')
  await selectTextSpan('bar', 'bar')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('mod-i-does-not-delete-literal-intraword-underscores', (state) => state.source === 'foo_*bar*_baz', await hybridState())

  await loadFixture('mod-i-underscore-strong-core.md', '__abc__')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('mod-i-inside-underscore-strong-nests-emphasis', (state) => state.source === '__*abc*__', await hybridState())

  await loadFixture('mod-i-nested-toggle.md', '**abc**')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(250)
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const nestedToggleState = await hybridState({ emphasis: await hybridEditor().locator('em').count() })
  await record('mod-i-twice-inside-strong-roundtrips-to-strong', (state) =>
    state.source === '**abc**' && state.strong === 1 && state.emphasis === 0, nestedToggleState)

  await loadFixture('format-shortcut-inline-code-start-boundary.md', '`abc`')
  await collapseCaretBeforeText('a')
  await page.keyboard.press(`${modKey}+i`)
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('format-shortcuts-ignore-inline-code-start-boundary', (state) => state.source === '`abc`', await hybridState())

  await loadFixture('mod-i-after-text-star.md', 'abc*')
  await clickHybridEnd()
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(250)
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(350)
  await record('mod-i-after-text-star-creates-emphasis-template', (state) => state.source === 'abc**x*', await hybridState())

  await page.evaluate(() => navigator.clipboard.writeText('https://example.com/x?y=1'))
  await loadFixture('mod-k-url-clipboard.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+k`)
  await page.waitForTimeout(600)
  const linkCreationState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    links: await hybridEditor().locator('a').count(),
  }
  await record('mod-k-uses-url-clipboard-as-link-destination', (state) =>
    state.source === '[abc](https://example.com/x?y=1)' && state.links === 1, linkCreationState)
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(350)
  const linkLabelState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    links: await hybridEditor().locator('a').count(),
  }
  await record('mod-k-keeps-link-label-selected-for-replacement', (state) =>
    state.source === '[x](https://example.com/x?y=1)' && state.links === 1, linkLabelState)

  await page.evaluate(() => navigator.clipboard.writeText('plain text'))
  await loadFixture('mod-k-plain-clipboard.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+k`)
  await page.waitForTimeout(600)
  await record('mod-k-with-plain-clipboard-creates-empty-destination', (state) => state.source === '[abc]()', await hybridState())

  await loadFixture('mod-b-undo-after-projection-switch.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(250)
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  await page.getByRole('button', { name: 'hybrid' }).click()
  await page.waitForSelector('.editor-column [data-testid=token-hybrid-editor] .ProseMirror', { timeout: 5_000 })
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+z`)
  await page.waitForTimeout(350)
  const projectionUndoState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strong: await hybridEditor().locator('strong').count(),
  }
  await record('projection-switch-preserves-format-undo-history', (state) => state.source === 'abc' && state.strong === 0, projectionUndoState)
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+Shift+z`)
  await page.waitForTimeout(350)
  const projectionRedoState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strong: await hybridEditor().locator('strong').count(),
  }
  await record('projection-switch-preserves-format-redo-history', (state) => state.source === '**abc**' && state.strong === 1, projectionRedoState)

  await loadFixture('mod-b-undo-redo.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(250)
  await page.keyboard.press(`${modKey}+z`)
  await page.waitForTimeout(350)
  const formatUndoState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strong: await hybridEditor().locator('strong').count(),
  }
  await record('mod-b-format-undo-restores-plain-selection-text', (state) => state.source === 'abc' && state.strong === 0, formatUndoState)
  await hybridEditor().click()
  await page.keyboard.press(`${modKey}+Shift+z`)
  await page.waitForTimeout(350)
  const formatRedoState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strong: await hybridEditor().locator('strong').count(),
  }
  await record('mod-b-format-redo-restores-strong', (state) => state.source === '**abc**' && state.strong === 1, formatRedoState)
  const redoSelection = await page.evaluate(() => {
    const view = window.__markdownHybridView
    return view ? {
      empty: view.state.selection.empty,
      text: view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '\n'),
    } : null
  })
  await record('mod-b-format-redo-restores-formatted-selection', (state) => state?.empty === false && state.text === 'abc', redoSelection)

  await loadFixture('mod-i-literal-underscore-inside-emphasis.md', '*foo_bar_baz*')
  await selectTextSpan('b', 'r')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('mod-i-does-not-delete-literal-underscores-inside-emphasis', (state) => state.source.includes('_bar_'), {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
  })

  await loadFixture('mod-i-strong-with-inner-emphasis.md', '**a *b* c**')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const nestedStrongEmphasisState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strong: await hybridEditor().locator('strong').count(),
  }
  await record('mod-i-nests-around-strong-without-unwrapping-outer-strong', (state) => state.source === '***a *b* c***', nestedStrongEmphasisState)

  await loadFixture('format-shortcut-multiline-inline-code.md', '`abc\ndef`')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('format-shortcuts-ignore-softbreak-inline-code', (state) => state.source === '`abc\ndef`', {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
  })

  await page.evaluate(() => navigator.clipboard.writeText('https://example.com/a(b)'))
  await loadFixture('mod-k-parentheses-url.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+k`)
  await page.waitForTimeout(600)
  const parenLinkState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    links: await hybridEditor().locator('a').count(),
  }
  await record('mod-k-preserves-balanced-parentheses-in-link-url', (state) => state.source === '[abc](https://example.com/a(b))' && state.links === 1, parenLinkState)

  await loadFixture('mod-k-stale-clipboard-race.md', 'abc')
  await page.evaluate(() => {
    window.__originalClipboardRead = navigator.clipboard.readText.bind(navigator.clipboard)
    navigator.clipboard.readText = () => new Promise((resolve) => { window.__resolveClipboardTest = resolve })
  })
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+k`)
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  await page.locator('.source-editor .cm-content').click()
  await page.keyboard.press('End')
  await page.keyboard.type('x', { delay: 35 })
  await page.evaluate(() => window.__resolveClipboardTest?.('https://example.com/race'))
  await page.waitForTimeout(500)
  await page.evaluate(() => {
    navigator.clipboard.readText = window.__originalClipboardRead
    delete window.__originalClipboardRead
    delete window.__resolveClipboardTest
  })
  const staleClipboardState = {
    sourceText: await page.evaluate(() => Array.from(document.querySelectorAll('.source-editor .cm-line')).map((line) => line.textContent).join('\n')),
    hybridSource: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
  }
  await record('mod-k-stale-clipboard-does-not-overwrite-source-edit', (state) => state.sourceText === 'abcx' && state.hybridSource === 'abc', staleClipboardState)
  await page.getByRole('button', { name: 'hybrid' }).click()
  await page.waitForSelector('.editor-column [data-testid=token-hybrid-editor] .ProseMirror', { timeout: 5_000 })

  await loadFixture('inline-code-shortcut-wrap.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(350)
  const inlineCodeWrapState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    code: await hybridEditor().locator('code').count(),
  }
  await record('ctrl-backquote-wraps-selection-in-inline-code', (state) => state.source === '`abc`' && state.code === 1, inlineCodeWrapState)

  await loadFixture('inline-code-shortcut-unwrap.md', '`abc`')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(350)
  const inlineCodeUnwrapState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    code: await hybridEditor().locator('code').count(),
  }
  await record('ctrl-backquote-unwraps-inline-code-selection', (state) => state.source === 'abc' && state.code === 0, inlineCodeUnwrapState)

  await loadFixture('quoted-html-enter.md', '> <pre>\n> abc\n> </pre>')
  await setCaretAfterText('a')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  await record('enter-inside-quoted-html-continues-quote-prefix', (state) => state.source === '> <pre>\n> a\n> bc\n> </pre>', {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
  })

  await loadFixture('inline-code-unwrap-selection.md', '`abc` xyz')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(350)
  const inlineUnwrapSelection = await page.evaluate(() => {
    const view = window.__markdownHybridView
    return view ? {
      source: view.getMarkdown(),
      text: view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '\n'),
    } : null
  })
  await record('inline-code-unwrap-restores-content-selection', (state) => state?.source === 'abc xyz' && state.text === 'abc', inlineUnwrapSelection)

  await loadFixture('inline-code-single-backtick.md', '`')
  await collapseCaretBeforeText('`')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(350)
  const singleTickState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    code: await hybridEditor().locator('code').count(),
  }
  await record('inline-code-wraps-single-backtick-with-boundary-spaces', (state) => state.source === '`` ` ``' && state.code === 1, singleTickState)

  await loadFixture('inline-code-shortcut-empty.md', '')
  await clickHybridEnd()
  await page.keyboard.press('Control+Backquote')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(350)
  const inlineCodeEmptyState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    code: await hybridEditor().locator('code').count(),
  }
  await record('ctrl-backquote-empty-selection-creates-inline-code-template', (state) => state.source === '`x`' && state.code === 1, inlineCodeEmptyState)

  await loadFixture('inline-code-spaced-single-backtick-unwrap.md', '`` ` ``')
  await selectTextSpan('`', '`')
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(350)
  const spacedTickUnwrapState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    code: await hybridEditor().locator('code').count(),
  }
  await record('ctrl-backquote-unwraps-spaced-single-backtick-code', (state) => state.source === '`' && state.code === 0, spacedTickUnwrapState)

  await loadFixture('mod-y-format-redo.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(250)
  await page.keyboard.press(`${modKey}+z`)
  await page.waitForTimeout(250)
  await page.keyboard.press(`${modKey}+y`)
  await page.waitForTimeout(350)
  const modYRedoState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strong: await hybridEditor().locator('strong').count(),
  }
  await record('mod-y-redoes-formatting-and-restores-content', (state) => state.source === '**abc**' && state.strong > 0, modYRedoState)

  await loadFixture('mod-k-raw-no-command-palette.md', '> ~~~js\n> abc\n> ~~~')
  await selectTextSpan('j', 's')
  await page.keyboard.press(`${modKey}+k`)
  await page.waitForTimeout(350)
  const rawModKState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    palettes: await page.locator('.command-palette').count(),
  }
  await record('mod-k-in-raw-context-does-not-open-command-palette', (state) => state.source === '> ~~~js\n> abc\n> ~~~' && state.palettes === 0, rawModKState)

  await loadFixture('strike-shortcut-empty.md', '')
  await clickHybridEnd()
  await page.keyboard.press('Control+Shift+Backquote')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(350)
  const strikeEmptyState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strike: await hybridEditor().locator('del').count(),
  }
  await record('ctrl-shift-backquote-empty-selection-creates-strike-template', (state) => state.source === '~~x~~' && state.strike === 1, strikeEmptyState)

  await loadFixture('strike-shortcut-wrap.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(350)
  const strikeWrapState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strike: await hybridEditor().locator('del').count(),
  }
  await record('ctrl-shift-backquote-wraps-selection-in-strikethrough', (state) => state.source === '~~abc~~' && state.strike === 1, strikeWrapState)

  await loadFixture('strike-shortcut-unwrap.md', '~~abc~~')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(350)
  const strikeUnwrapState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strike: await hybridEditor().locator('del').count(),
  }
  await record('ctrl-shift-backquote-unwraps-strikethrough-selection', (state) => state.source === 'abc' && state.strike === 0, strikeUnwrapState)

  await loadFixture('underline-shortcut-wrap.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+u`)
  await page.waitForTimeout(350)
  const underlineWrapState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    underline: await hybridEditor().locator('u').count(),
  }
  await record('mod-u-wraps-selection-in-underline', (state) => state.source === '<u>abc</u>' && state.underline === 1, underlineWrapState)

  await loadFixture('underline-shortcut-unwrap.md', '<u>abc</u>')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+u`)
  await page.waitForTimeout(350)
  const underlineUnwrapState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    underline: await hybridEditor().locator('u').count(),
  }
  await record('mod-u-unwraps-underline-selection', (state) => state.source === 'abc' && state.underline === 0, underlineUnwrapState)

  await loadFixture('underline-shortcut-empty.md', '')
  await clickHybridEnd()
  await page.keyboard.press(`${modKey}+u`)
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(350)
  const underlineEmptyState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    underline: await hybridEditor().locator('u').count(),
  }
  await record('mod-u-empty-selection-creates-underline-template', (state) => state.source === '<u>x</u>' && state.underline === 1, underlineEmptyState)

  await loadFixture('underscore-strong-toggle.md', '__abc__')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(300)
  const underscoreStrongUnwrapped = await page.evaluate(() => window.__markdownHybridView?.getMarkdown())
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(300)
  const underscoreStrongRewrapped = await page.evaluate(() => window.__markdownHybridView?.getMarkdown())
  await record('mod-b-toggles-underscore-strong-and-restores-selection', (state) => state.unwrapped === 'abc' && state.rewrapped === '**abc**', { unwrapped: underscoreStrongUnwrapped, rewrapped: underscoreStrongRewrapped })

  await loadFixture('emphasis-toggle-selection-restoration.md', '*abc*')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(300)
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(300)
  await record('mod-i-retoggles-after-unwrapping-with-restored-selection', (state) => state === '*abc*', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('strike-toggle-selection-restoration.md', '~~abc~~')
  await selectTextSpan('a', 'c')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  await record('strike-retoggles-after-unwrapping-with-restored-selection', (state) => state === '~~abc~~', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('clear-format-mixed.md', '**bold** and *em*')
  await selectTextSpan('b', 'em')
  await page.keyboard.press(`${modKey}+\\`)
  await page.waitForTimeout(350)
  await record('mod-backslash-clears-strong-and-emphasis', (state) => state === 'bold and em', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('clear-format-underline-code.md', '<u>under</u> and `code`')
  await selectTextSpan('u', 'code')
  await page.keyboard.press(`${modKey}+\\`)
  await page.waitForTimeout(350)
  await record('mod-backslash-clears-underline-and-inline-code', (state) => state === 'under and code', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('clear-format-link.md', '[abc](https://example.com)')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+\\`)
  await page.waitForTimeout(350)
  await record('mod-backslash-clears-link-formatting', (state) => state === 'abc', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('underline-shortcut-in-fenced-code.md', '~~~\nabc\n~~~')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+u`)
  await page.waitForTimeout(350)
  await record('mod-u-does-not-format-inside-fenced-code', (state) => state === '~~~\nabc\n~~~', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('mod-i-nested-strong-core.md', '*a **b** c*')
  await selectTextSpan('b', 'b')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const nestedStrongCoreState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strong: await hybridEditor().locator('strong').count(),
  }
  await record('mod-i-does-not-delete-strong-delimiters-inside-emphasis', (state) => state.source === '*a **b** c*' && state.strong > 0, nestedStrongCoreState)

  await loadFixture('mod-i-softbreak-unwrap.md', '*abc\ndef*')
  await selectTextSpan('abc', 'def')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  const softbreakUnwrapState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    emphasis: await hybridEditor().locator('em').count(),
  }
  await record('mod-i-unwraps-emphasis-across-softbreak', (state) => state.source === 'abc\ndef' && state.emphasis === 0, softbreakUnwrapState)

  await loadFixture('fence-backtick-format-boundary.md', '~~~\n`\n~~~\nplain`')
  await selectTextSpan('p', 'n')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  const fenceBacktickState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('fence-backtick-does-not-block-outside-formatting', (state) => state.source === '~~~\n`\n~~~\n**plain**`' && state.codeBlocks === 1, fenceBacktickState)

  await loadFixture('strike-multiple-constructs.md', '~~one~~ and ~~two~~')
  await selectTextSpan('one', 'two')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(350)
  const multipleStrikeState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strike: await hybridEditor().locator('del').count(),
  }
  await record('strike-shortcut-across-separate-constructs-merges-strike', (state) => state.source === '~~one and two~~' && state.strike === 1, multipleStrikeState)

  await loadFixture('emphasis-shortcut-across-separate-constructs.md', '***a*** b ***c***')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('mod-i-across-separate-constructs-merges-emphasis', (state) => state === '***a** b **c***', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('emphasis-shortcut-in-heading.md', '# *abc*')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('mod-i-unwraps-emphasis-in-heading', (state) => state === '# abc', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('strike-leading-literal-tilde.md', '~ ~~one~~ and ~~two~~')
  await selectTextSpan('~', 'two')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(350)
  const leadingTildeStrikeState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
    strike: await hybridEditor().locator('del').count(),
  }
  await record('strike-merge-escapes-leading-literal-tilde-instead-of-creating-fence', (state) => state.source === '~~\\~ one and two~~' && state.codeBlocks === 0 && state.strike === 1, leadingTildeStrikeState)

  await loadFixture('empty-inline-code-next-to-backtick.md', '`')
  await collapseCaretAtPosition(await page.evaluate(() => window.__markdownHybridView.state.doc.content.size))
  await page.keyboard.press('Control+Backquote')
  await page.waitForTimeout(350)
  await record('ctrl-backquote-empty-selection-does-not-create-fence-next-to-backtick', (state) => state.source === '`' && state.codeBlocks === 0, {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  })

  await loadFixture('legal-four-tilde-fence.md', '~~~~\ncode\n~~~~')
  const fourTildeFenceState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('legal-four-tilde-fence-remains-code-block', (state) => state.source === '~~~~\ncode\n~~~~' && state.codeBlocks === 1, fourTildeFenceState)

  await loadFixture('four-tilde-inside-backtick-fence.md', '```\n~~~~\n```')
  const tildeInsideBacktickFenceState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('four-tilde-line-inside-backtick-fence-stays-code-content', (state) => state.source === '```\n~~~~\n```' && state.codeBlocks === 1, tildeInsideBacktickFenceState)

  await loadFixture('three-tilde-open-four-tilde-close.md', '~~~\ncode\n~~~~')
  const threeOpenFourCloseState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('three-tilde-fence-closes-with-four-tildes', (state) => state.source === '~~~\ncode\n~~~~' && state.codeBlocks === 1, threeOpenFourCloseState)

  await loadFixture('transient-strike-template-before-content.md', '\nafter')
  await collapseCaretAtPosition(1)
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(300)
  await selectTextSpan('a', 'r')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  const transientTemplateBeforeContentState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('transient-strike-template-does-not-raw-fence-following-content', (state) => state.source === '~~~~\n**after**' && state.codeBlocks === 0, transientTemplateBeforeContentState)

  await loadFixture('transient-strike-template-after-existing-fence.md', '~~~~\ncode\n~~~~\n\n')
  await collapseCaretAtPosition(await page.evaluate(() => window.__markdownHybridView.state.doc.content.size))
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(350)
  const existingFenceTemplateState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('transient-strike-template-after-existing-four-tilde-fence-stays-paragraph', (state) => state.source === '~~~~\ncode\n~~~~\n\n~~~~' && state.codeBlocks === 1, existingFenceTemplateState)

  await loadFixture('transient-strike-template-invalidation.md', '')
  await clickHybridEnd()
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(250)
  await collapseCaretAtPosition(1)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  const invalidatedTemplateState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('editing-before-transient-strike-template-remaps-it', (state) => state.source === '\n\n~~~~' && state.codeBlocks === 0, invalidatedTemplateState)

  await loadFixture('mod-k-selection-race.md', 'abc xyz')
  await page.evaluate(() => {
    let release
    window.__releaseClipboardRead = new Promise((resolve) => { release = resolve })
    navigator.clipboard.readText = () => window.__releaseClipboardRead
    window.__resolveClipboardRead = release
  })
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+k`)
  await selectTextSpan('x', 'z')
  await page.evaluate(() => window.__resolveClipboardRead('https://example.com'))
  await page.waitForTimeout(350)
  const modKRaceSelectionState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    links: await hybridEditor().locator('a').count(),
  }
  await record('mod-k-uses-selection-from-key-press-time', (state) => state.source === '[abc](https://example.com) xyz' && state.links === 1, modKRaceSelectionState)

  await loadFixture('mod-b-history-grouping.md', 'abc')
  await selectTextSpan('a', 'c')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(250)
  await page.keyboard.press('End')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(250)
  await page.keyboard.press(`${modKey}+z`)
  await page.waitForTimeout(350)
  const groupedUndoState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strong: await hybridEditor().locator('strong').count(),
  }
  await record('typed-text-after-format-undoes-separately', (state) => state.source === '**abc**' && state.strong === 1, groupedUndoState)

  await loadFixture('clear-format-preserves-nested-nonclearable.md', '**见 ![logo](a.png) \\* ==mark== [^1] :smile:**')
  await selectWholeDocumentContent()
  await page.keyboard.press(`${modKey}+\\`)
  await page.waitForTimeout(350)
  await record('clear-format-preserves-nested-image-escape-highlight-footnote-and-emoji-syntax', (state) => state === '见 ![logo](a.png) \\* ==mark== [^1] :smile:', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('strike-merge-trailing-literal-tilde.md', '~~one~~ and ~~two~~ ~')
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
  await page.waitForTimeout(350)
  const trailingTildeStrikeState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    strike: await hybridEditor().locator('del').count(),
  }
  await record('strike-merge-escapes-trailing-literal-tilde', (state) => state.source === '~~one and two \\~~~' && state.strike > 0, trailingTildeStrikeState)

  await loadFixture('emphasis-merge-trailing-space.md', '*abc* def')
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
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('mod-i-merge-keeps-trailing-space-outside-delimiter', (state) => state === '*abc* def', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  for (const [name, source] of [
    ['double', '[abc](https://example.com "title")'],
    ['single', "[abc](https://example.com 'title')"],
    ['paren', '[abc](https://example.com (title))'],
  ]) {
    await loadFixture(`link-title-${name}.md`, source)
    const linkTitleState = {
      source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
      links: await hybridEditor().locator('a').count(),
      title: await hybridEditor().locator('a').first().getAttribute('title'),
    }
    await record(`inline-link-${name}-title-renders-as-link-and-round-trips`, (state) => state.source === source && state.links === 1 && state.title === 'title', linkTitleState)
  }

  await loadFixture('ordinary-input-before-strike-template.md', 'abc')
  await setCaretAfterText('abc')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(250)
  await setCaretAfterText('abc')
  await page.keyboard.type('x', { delay: 35 })
  await page.waitForTimeout(250)
  await collapseCaretBeforeText('~~~~')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  const ordinaryInputTemplateState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('ordinary-input-before-transient-strike-template-remaps-it', (state) => state.source.endsWith('~~~~') && state.codeBlocks === 0, ordinaryInputTemplateState)

  await loadFixture('paste-fence-over-strike-template.md', '')
  await clickHybridEnd()
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(250)
  await selectTextSpan('~~~~', '~~~~')
  await page.evaluate(() => navigator.clipboard.writeText('~~~~\ncode\n~~~~'))
  await page.keyboard.press(`${modKey}+v`)
  await page.waitForTimeout(400)
  const pasteFenceTemplateState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('pasting-real-fence-over-transient-template-invalidates-registration', (state) => state.source === '~~~~\ncode\n~~~~' && state.codeBlocks === 1, pasteFenceTemplateState)

  await loadFixture('noop-redo-strike-template.md', '')
  await clickHybridEnd()
  await page.keyboard.press('Control+Shift+Backquote')
  await page.waitForTimeout(250)
  await page.keyboard.press(`${modKey}+Shift+z`)
  await page.waitForTimeout(200)
  await collapseCaretBeforeText('~~~~')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  const noopRedoTemplateState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    codeBlocks: await hybridEditor().locator('.token-spike-code-block').count(),
  }
  await record('noop-redo-preserves-transient-strike-template-registration', (state) => state.source.endsWith('~~~~') && state.codeBlocks === 0, noopRedoTemplateState)

  await loadFixture('table-backtick-cells-strong.md', '| ` | **abc** | ` |\n| - | - | - |')
  await selectTextSpan('abc', 'abc')
  await page.keyboard.press(`${modKey}+b`)
  await page.waitForTimeout(350)
  await record('table-cell-inline-code-delimiters-do-not-pair-across-cells', (state) => state === '| ` | abc | ` |\n| - | - | - |', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  for (const [name, source] of [
    ['double', '![logo](a.png "title")'],
    ['single', "![logo](a.png 'title')"],
    ['paren', '![logo](a.png (title))'],
  ]) {
    await loadFixture(`image-title-${name}.md`, source)
    const imageTitleState = {
      source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
      images: await hybridEditor().locator('.token-spike-image').count(),
      title: await hybridEditor().locator('.token-spike-image').first().getAttribute('title'),
    }
    await record(`inline-image-${name}-title-renders-as-image-and-round-trips`, (state) => state.source === source && state.images === 1 && state.title === 'title', imageTitleState)
  }

  await loadFixture('clear-format-nested-superscript.md', '**a ^b** c^')
  await selectWholeDocumentContent()
  await page.keyboard.press(`${modKey}+\\`)
  await page.waitForTimeout(350)
  await record('clear-format-removes-strong-close-inside-nested-superscript', (state) => state === 'a ^b c^', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('strike-merge-multiple-trailing-tildes.md', '~~one~~ and ~~~')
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
  await page.waitForTimeout(350)
  await record('strike-merge-escapes-complete-trailing-tilde-run', (state) => state === '~~one and \\~\\~\\~~~', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('emphasis-toggle-including-boundary-spaces.md', 'pre *abc* post')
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
  await page.keyboard.press(`${modKey}+i`)
  await page.waitForTimeout(350)
  await record('mod-i-unwraps-emphasis-when-selection-includes-boundary-spaces', (state) => state === 'pre abc post', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('invalid-link-unbalanced-title-paren.md', '[x](a(b "tip")')
  const invalidLinkState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    links: await hybridEditor().locator('a').count(),
  }
  await record('inline-link-unbalanced-destination-before-title-stays-literal', (state) => state.source === '[x](a(b "tip")' && state.links === 0, invalidLinkState)

  await loadFixture('single-pipe-line-is-not-table.md', '| **a | b** |')
  await selectTextSpan('a', 'b')
  await page.keyboard.press(`${modKey}+B`)
  await page.waitForTimeout(350)
  await record('single-pipe-line-without-separator-stays-plain-inline-paragraph', (state) => state.source === '| a | b |' && state.tables === 0, {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    tables: await hybridEditor().locator('.token-spike-table').count(),
  })

  await loadFixture('angled-image-title-with-paren.md', '![logo](<a(b.png> "title")')
  const angledParenImageState = {
    source: await page.evaluate(() => window.__markdownHybridView?.getMarkdown()),
    images: await hybridEditor().locator('.token-spike-image').count(),
    links: await hybridEditor().locator('a').count(),
    title: await hybridEditor().locator('.token-spike-image').first().getAttribute('title'),
  }
  await record('angled-image-title-with-paren-renders-as-image-and-round-trips', (state) => state.source === '![logo](<a(b.png> "title")' && state.images === 1 && state.links === 0 && state.title === 'title', angledParenImageState)

  for (const [opener, closer] of [['[', ']'], ['(', ')']]) {
    for (const [name, initial, expected] of [
      ['before-word', 'abc', `${opener}abc`],
      ['before-close-bracket', ']abc', `${opener}${closer}]abc`],
      ['before-close-paren', ')abc', `${opener}${closer})abc`],
      ['before-comma', ',abc', `${opener},abc`],
    ]) {
      await loadFixture(`autopair-${opener === '[' ? 'bracket' : 'paren'}-${name}.md`, initial)
      await collapseCaretAtPosition(1)
      await page.keyboard.type(opener, { delay: 35 })
      await page.waitForTimeout(250)
      await record(`autopair-${opener === '[' ? 'bracket' : 'paren'}-${name}`, (state) => state.source === expected, await hybridState())
    }
  }

  await loadFixture('strike-merge-escaped-trailing-tildes.md', '~~one~~ and a\~~')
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
  await page.waitForTimeout(350)
  await record('strike-merge-escapes-unescaped-tilde-after-escaped-tilde', (state) => state === '~~one and a\\~\\~~~', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('yaml-dot-closing.md', '---\ntitle: x\n...\n\n**body**')
  const yamlDotsState = await hybridState({ yamlBlocks: await hybridEditor().locator('.token-spike-yaml-block').count() })
  await record('yaml-frontmatter-dot-closing-keeps-following-body-inline', (state) => state.source === '---\ntitle: x\n...\n\n**body**' && state.yamlBlocks === 1 && state.strong === 1, yamlDotsState)

  for (const [opener, openerName] of [['[', 'bracket'], ['(', 'paren']]) {
    for (const punctuation of ['.', ';', ':', '!', '?']) {
      await loadFixture(`autopair-${openerName}-punctuation-${punctuation.codePointAt(0)}.md`, `${punctuation}abc`)
      await collapseCaretAtPosition(1)
      await page.keyboard.type(opener, { delay: 35 })
      await page.waitForTimeout(220)
      await record(`autopair-${openerName}-before-punctuation-${punctuation.codePointAt(0)}-stays-single`, (state) => state.source === `${opener}${punctuation}abc`, await hybridState())
    }
  }

  await loadFixture('autopair-inside-inline-code.md', '`abc`')
  await setCaretAfterText('ab')
  await page.keyboard.type('[', { delay: 35 })
  await page.waitForTimeout(250)
  await record('open-bracket-inside-inline-code-does-not-autopair', (state) => state.source === '`ab[c`', await hybridState())
  await loadFixture('autopair-inline-code-boundary.md', '`abc`')
  await setCaretAfterText('abc')
  await page.keyboard.type('[', { delay: 35 })
  await page.waitForTimeout(250)
  await record('open-bracket-at-inline-code-end-boundary-autopairs', (state) => state.source === '`abc[]`', await hybridState())

  await loadFixture('yaml-dot-closing-body-format.md', '---\ntitle: x\n...\n\nbody')
  await selectTextSpan('b', 'y')
  await page.keyboard.press(`${modKey}+B`)
  await page.waitForTimeout(250)
  await record('yaml-dot-closing-does-not-make-following-body-raw', (state) => state.source === '---\ntitle: x\n...\n\n**body**', await hybridState())

  await loadFixture('strike-merge-emoji-escaped-trailing-tildes.md', '~~one~~ and 😀\~~')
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
  await record('strike-merge-preserves-emoji-before-trailing-tildes', (state) => state === '~~one and 😀\\~\\~~~', await page.evaluate(() => window.__markdownHybridView?.getMarkdown()))

  await loadFixture('autopair-inside-inline-math.md', '$abc$')
  await setCaretAfterText('ab')
  await page.keyboard.type('[', { delay: 35 })
  await page.waitForTimeout(250)
  await record('open-bracket-inside-inline-math-does-not-autopair', (state) => state.source === '$ab[c$', await hybridState())
  await loadFixture('autopair-inline-math-boundary.md', '$abc$')
  await setCaretAfterText('abc')
  await page.keyboard.type('[', { delay: 35 })
  await page.waitForTimeout(250)
  await record('open-bracket-at-inline-math-end-boundary-autopairs', (state) => state.source === '$abc[]$', await hybridState())

  for (const [name, source, closer, expected] of [
    ['inline-code', '`a]b`', ']', '`a]]b`'],
    ['inline-math', '$a)b$', ')', '$a))b$'],
  ]) {
    await loadFixture(`opaque-closer-${name}.md`, source)
    await collapseCaretBeforeText(closer)
    await page.keyboard.type(closer, { delay: 35 })
    await page.waitForTimeout(250)
    await record(`typed-closer-inside-${name}-is-not-swallowed`, (state) => state.source === expected, await hybridState())
  }

  for (const [name, opener, expected] of [['bracket', '[', '[x]'], ['paren', '(', '(x)']]) {
    await loadFixture(`autopair-wrap-selection-${name}.md`, 'abc')
    await selectWholeDocumentContent()
    await page.keyboard.type(opener, { delay: 35 })
    await page.waitForTimeout(180)
    await page.keyboard.type('x', { delay: 35 })
    await page.waitForTimeout(250)
    await record(`typing-${name}-keeps-wrapped-selection-active`, (state) => state.source === expected, await hybridState())
  }

  for (const [name, source, closer] of [['bracket', 'a\\]b', ']'], ['paren', 'a\\)b', ')']]) {
    await loadFixture(`escaped-closer-${name}.md`, source)
    await collapseCaretBeforeText(closer)
    await page.keyboard.type(closer, { delay: 35 })
    await page.waitForTimeout(250)
    await record(`escaped-${name}-closer-overtypes-without-duplicating`, (state) => state.source === source, await hybridState())
  }

  for (const [name, source, extraExpectation] of [
    ['equals-level-one', 'abc\n===', (state) => state.h1s === 1 && state.h1Text === 'abc'],
    ['dashes-level-two', 'abc\n---', (state) => state.h2s === 1 && state.h2Text === 'abc'],
    ['blank-line-dash-is-thematic', 'abc\n\n---', (state) => state.headings === 0 && state.hrs === 1],
    ['multiline-uses-immediate-line', 'abc\ndef\n===', (state) => state.h1s === 1 && state.h1Text === 'def'],
    ['indented-equals-level-one', 'abc\n  ===', (state) => state.h1s === 1 && state.h1Text === 'abc'],
    ['four-space-equals-stays-literal', 'abc\n    ===', (state) => state.headings === 0],
    ['single-equals-stays-literal', 'abc\n=', (state) => state.headings === 0],
    ['double-equals-level-one', 'abc\n==', (state) => state.h1s === 1 && state.h1Text === 'abc'],
  ]) {
    await loadFixture(`setext-${name}.md`, source)
    const setextState = await hybridState({
      h1s: await hybridEditor().locator('h1').count(),
      h2s: await hybridEditor().locator('h2').count(),
      h1Text: await hybridEditor().locator('h1').evaluateAll((elements) => elements.map((element) => element.textContent).join('')),
      h2Text: await hybridEditor().locator('h2').evaluateAll((elements) => elements.map((element) => element.textContent).join('')),
      hrs: await hybridEditor().locator('hr').count(),
    })
    await record(`setext-${name}`, (state) => state.source === source && extraExpectation(state), setextState)
  }

  await loadFixture('setext-typed-enter.md', '')
  await clickHybridEnd()
  await page.keyboard.type('abc', { delay: 35 })
  await page.keyboard.press('Enter')
  await page.keyboard.type('===', { delay: 35 })
  await page.waitForTimeout(350)
  await record('setext-typed-enter-remains-separate-paragraph', (state) => state.source === 'abc\n\n===' && state.headings === 0, await hybridState())

  for (const [name, initial, key, expected] of [
    ['plain-to-h1', 'abc', '1', '# abc'],
    ['plain-to-h2', 'abc', '2', '## abc'],
    ['existing-h1-to-h2', '# abc', '2', '## abc'],
    ['same-level-is-idempotent', '# abc', '1', '# abc'],
    ['setext-same-level-is-idempotent', 'abc\n===', '1', 'abc\n==='],
    ['setext-h1-to-h2', 'abc\n===', '2', 'abc\n---'],
    ['setext-h2-to-h1', 'abc\n---', '1', 'abc\n==='],
    ['setext-to-atx-level-three', 'abc\n===', '3', '### abc'],
    ['math-block-is-not-converted', '$$\nx\n$$', '1', '$$\nx\n$$'],
    ['yaml-block-is-not-converted', '---\ntitle: x\n---', '1', '---\ntitle: x\n---'],
  ]) {
    await loadFixture(`heading-shortcut-${name}.md`, initial)
    await clickHybridEnd()
    await page.keyboard.press(`${modKey}+${key}`)
    await page.waitForTimeout(280)
    await record(`heading-shortcut-${name}`, (state) => state.source === expected, await hybridState())
  }

  await loadFixture('entities-valid.md', 'A &amp; &copy; &#169; &#x1F600; B')
  const validEntityState = await hybridState({
    entityTexts: await hybridEditor().locator('.token-spike-entity').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-entity'))),
    pseudoContents: await hybridEditor().locator('.token-spike-entity').evaluateAll((elements) => elements.map((element) => getComputedStyle(element, '::before').content)),
  })
  await record('named-and-numeric-entities-render-decoded-and-round-trip', (state) => state.source === 'A &amp; &copy; &#169; &#x1F600; B' && state.entities === 4 && JSON.stringify(state.entityTexts) === JSON.stringify(['&', '©', '©', '😀']), validEntityState)

  await loadFixture('entities-active-source.md', 'A &copy; B')
  await hybridEditor().locator('.token-spike-entity').first().click({ force: true })
  await page.waitForTimeout(250)
  const activeEntityState = await hybridState({
    entityFontSize: await hybridEditor().locator('.token-spike-entity').first().evaluate((element) => getComputedStyle(element).fontSize),
    entityPseudo: await hybridEditor().locator('.token-spike-entity').first().evaluate((element) => getComputedStyle(element, '::before').content),
  })
  await record('entities-active-selection-reveals-source-name', (state) => state.activeSyntax >= 2 && state.entityFontSize !== '0px' && state.entityPseudo === 'none', activeEntityState)

  for (const [name, source] of [
    ['invalid', 'A &notanentity; B'],
    ['escaped', 'A \\&amp; B'],
    ['code-span', '`A &amp; B`'],
  ]) {
    await loadFixture(`entities-${name}.md`, source)
    await record(`entities-${name}-stay-literal`, (state) => state.source === source && state.entities === 0, await hybridState())
  }

  for (const [name, source] of [
    ['inline-link', '[x](a?b&amp;c "t&copy;")'],
    ['reference-link', '[x][id]\n\n[id]: a?b&amp;c "t&copy;"'],
  ]) {
    await loadFixture(`entities-destination-${name}.md`, source)
    const destinationState = await hybridState({
      hrefs: await hybridEditor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('href'))),
      linkTitles: await hybridEditor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('title'))),
    })
    await record(`entities-destination-${name}-stays-literal`, (state) => state.source === source && state.links === 1 && state.hrefs[0] === 'a?b&amp;c' && (name === 'reference-link' || state.linkTitles[0] === 't&copy;'), destinationState)
  }

  for (const [name, source, expectation] of [
    ['full-title', '[x][id]\n\n[id]: https://example.com "Title"', (state) => state.links === 1 && state.hrefs[0] === 'https://example.com' && state.linkTitles[0] === 'Title' && state.definitionTexts[0] === '[id]: https://example.com "Title"'],
    ['collapsed', '[y][]\n\n[y]: /y.png', (state) => state.links === 1 && state.hrefs[0] === '/y.png'],
    ['shortcut-literal', '[z]\n\n[z]: /z', (state) => state.links === 0 && state.definitionTexts[0] === '[z]: /z'],
    ['case-space', '[label][Docs   Guide]\n\n[docs guide]: /docs', (state) => state.links === 1 && state.hrefs[0] === '/docs'],
    ['unresolved-literal', '[x][missing]\n\n[id]: /url', (state) => state.links === 0],
    ['image-literal', '![alt][img]\n\n[img]: https://example.com/i.png "IT"', (state) => state.links === 0 && state.images === 0],
    ['angle-no-space', '[x][id]\n\n[id]: <https://example.com/a> "T"', (state) => state.links === 1 && state.hrefs[0] === 'https://example.com/a' && state.linkTitles[0] === 'T'],
    ['angle-space-literal', '[x][id]\n\n[id]: <https://example.com/a b> "T"', (state) => state.links === 0],
    ['paren-title', '[x][id]\n\n[id]: /url (T)', (state) => state.links === 1 && state.linkTitles[0] === 'T'],
    ['multiline-title-not-consumed', '[x][id]\n\n[id]: /url\n  "T"', (state) => state.links === 1 && !state.linkTitles[0]],
    ['duplicate-first-wins', '[x][id]\n\n[id]: /first\n[id]: /second', (state) => state.links === 1 && state.hrefs[0] === '/first'],
    ['fenced-definition-ignored', '[x][id]\n\n```\n[id]: /fake\n```', (state) => state.links === 0],
    ['yaml-definition-ignored', '---\n[id]: /fake\n---\n\n[x][id]', (state) => state.links === 0],
    ['math-definition-ignored', '$$\n[id]: /fake\n$$\n\n[x][id]', (state) => state.links === 0],
    ['html-definition-ignored', '<script>\n[id]: /fake\n</script>\n\n[x][id]', (state) => state.links === 0],
  ]) {
    await loadFixture(`reference-link-${name}.md`, source)
    const referenceState = await hybridState({
      hrefs: await hybridEditor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('href'))),
      linkTitles: await hybridEditor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('title'))),
      images: await hybridEditor().locator('.token-spike-image').count(),
      definitionTexts: await hybridEditor().locator('.token-spike-link-definition').evaluateAll((elements) => elements.map((element) => element.textContent)),
    })
    await record(`reference-link-${name}`, (state) => state.source === source && expectation(state), referenceState)
  }

  for (const [name, typed, expectation] of [
    ['typed-full', ' [x][id]', (state) => state.links === 1 && state.hrefs[0] === '/url' && state.linkTitles[0] === 'T'],
    ['typed-collapsed', ' [id][]', (state) => state.links === 1 && state.hrefs[0] === '/url'],
    ['typed-shortcut-literal', ' [id]', (state) => state.links === 0],
  ]) {
    await loadFixture(`reference-link-${name}.md`, 'seed\n\n[id]: /url "T"')
    await hybridEditor().locator('.token-spike-paragraph').first().click()
    await page.keyboard.press('End')
    await page.keyboard.type(typed, { delay: 35 })
    await page.waitForTimeout(350)
    const typedState = await hybridState({
      hrefs: await hybridEditor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('href'))),
      linkTitles: await hybridEditor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('title'))),
    })
    await record(`reference-link-${name}`, (state) => state.source.startsWith(`seed${typed}`) && expectation(state), typedState)
  }

  await loadFixture('reference-link-edit-destination.md', '[x][id]\n\n[id]: /url')
  await clickHybridEnd()
  for (let index = 0; index < 3; index += 1) await page.keyboard.press('Backspace')
  await page.keyboard.type('new', { delay: 35 })
  await page.waitForTimeout(350)
  const editedReferenceState = await hybridState({
    hrefs: await hybridEditor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('href'))),
  })
  await record('reference-link-editing-definition-updates-link', (state) => state.source === '[x][id]\n\n[id]: /new' && state.links === 1 && state.hrefs[0] === '/new', editedReferenceState)

  await loadFixture('reference-link-complete-definition.md', '[x][id]\n\n[id]: ')
  await clickHybridEnd()
  await page.keyboard.type('/url', { delay: 35 })
  await page.waitForTimeout(350)
  const completedDefinitionState = await hybridState({
    hrefs: await hybridEditor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('href'))),
  })
  await record('reference-link-completing-definition-resolves-link', (state) => state.source === '[x][id]\n\n[id]: /url' && state.links === 1 && state.hrefs[0] === '/url', completedDefinitionState)

  await loadFixture('ime-composition-autopair.md', '')
  await clickHybridEnd()
  await composeText('[')
  await record('ime-composition-does-not-autopair-bracket', (state) => state.source === '[' && state.text === '[', await hybridState())
  await commitComposition('[')
  await record('ime-committed-bracket-stays-literal', (state) => state.source === '[' && state.text === '[', await hybridState())

  await loadFixture('ime-composition-inline.md', '')
  await clickHybridEnd()
  await composeText('**a**')
  const composingInlineState = await hybridState()
  await record('ime-composition-does-not-retokenize-inline-structure', (state) => state.source === '**a**' && state.strong === 0, composingInlineState)
  await commitComposition('**a**')
  await record('ime-committed-inline-structure-retokenizes-once', (state) => state.source === '**a**' && state.strong === 1, await hybridState())
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('ime-committed-inline-structure-undo-restores-original', (state) => state.source === '', await hybridState())

  for (const [name, preedit, countKey] of [
    ['list', '- ', 'listItems'],
    ['heading', '# ', 'headings'],
    ['quote', '> ', 'quotes'],
  ]) {
    await loadFixture(`ime-composition-${name}-block.md`, '')
    await clickHybridEnd()
    await composeText(preedit)
    await record(`ime-composition-does-not-convert-${name}-block`, (state) => state.source === preedit && state[countKey] === 0, await hybridState())
    await commitComposition(preedit)
    await record(`ime-committed-${name}-block-converts-after-composition`, (state) => state.source === preedit && state[countKey] === 1, await hybridState())
  }

  await loadFixture('ime-plain-commit.md', 'abc')
  await clickHybridEnd()
  await composeText('nihao')
  await commitComposition('你好')
  const committedChineseState = await hybridState()
  await record('ime-plain-commit-preserves-source-and-caret-order', (state) => state.source === 'abc你好', committedChineseState)
  await page.keyboard.press(`${modKey}+Z`)
  await page.waitForTimeout(250)
  await record('ime-plain-commit-undo-removes-whole-composition', (state) => state.source === 'abc', await hybridState())

  for (const punctuation of ['（', '【', '「']) {
    await loadFixture(`ime-punctuation-${punctuation}.md`, '')
    await clickHybridEnd()
    await composeText(punctuation)
    await commitComposition(punctuation)
    await record(`ime-committed-${punctuation}-does-not-autopair`, (state) => state.source === punctuation, await hybridState())
  }

  await loadFixture('ime-table-cell.md', '| a | b |\n| - | - |\n')
  await setCaretAfterText('a')
  await composeText('你')
  const composingTableState = await hybridState()
  await record('ime-composition-inside-table-preserves-table', (state) => state.tables === 1 && state.source.includes('a你'), composingTableState)
  await commitComposition('你')
  await record('ime-committed-text-inside-table-preserves-table', (state) => state.tables === 1 && state.source === '| a你 | b |\n| - | - |\n', await hybridState())

  await loadFixture('setext-list-continuation.md', '- item\n  abc\n  ===\n')
  await record('setext-indented-list-continuation-stays-in-list', (state) => state.source === '- item\n  abc\n  ===\n' && state.headings === 0 && state.listItems === 1, await hybridState())
  await setCaretAfterText('abc')
  await page.keyboard.press(`${modKey}+3`)
  await page.waitForTimeout(250)
  await record('heading-shortcut-preserves-indented-list-setext', (state) => state.source === '- item\n  abc\n  ===\n' && state.headings === 0 && state.listItems === 1, await hybridState())

  writeFileSync('../evidence/editing-feel-matrix.json', JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
  const failed = results.filter((result) => !result.pass)
  console.log(`editing-feel matrix: ${results.length - failed.length}/${results.length} pass`)
  if (failed.length) {
    console.log(`failing: ${failed.map((result) => result.id).join(', ')}`)
    process.exitCode = 1
  }
} finally {
  await browser.close()
  await server.close()
}
