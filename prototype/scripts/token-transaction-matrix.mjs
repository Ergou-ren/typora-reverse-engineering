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
const results = []
const serialized = async () => page.locator('[data-testid=token-spike-serialized]').textContent()
const editor = () => page.locator('[data-testid=token-spike-editor] .ProseMirror')
const count = async (selector) => editor().locator(selector).count()
async function snapshot(extra = {}) {
  return {
    serialized: await serialized(),
    position: await page.locator('[data-testid=token-spike-position]').textContent(),
    listGroups: await count('.token-spike-list'),
    tables: await count('.token-spike-table'),
    codeBlocks: await count('.token-spike-code-block'),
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

async function setCaretInLeaf(leafIndex, contentOffset) {
  await page.evaluate(([index, offset]) => {
    const view = window.__tokenSpikeView
    const leaves = []
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' || node.type.name === 'tableCell') leaves.push({ node, pos })
      return true
    })
    const leaf = leaves[index]
    const Selection = view.state.selection.constructor
    const position = Math.max(leaf.pos + 1, Math.min(leaf.pos + leaf.node.nodeSize - 1, leaf.pos + 1 + offset))
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, position)))
    view.focus()
  }, [leafIndex, contentOffset])
}

async function selectAfterTextToDocumentEnd(text) {
  await page.evaluate((targetText) => {
    const view = window.__tokenSpikeView
    let start = null
    view.state.doc.descendants((node, pos) => {
      if (start === null && node.isText && node.text?.includes(targetText)) start = pos + node.text.indexOf(targetText) + targetText.length
      return true
    })
    if (start === null) throw new Error(`text not found: ${targetText}`)
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, view.state.doc.content.size - 1)))
    view.focus()
  }, text)
}

async function selectAfterText(text) {
  await page.evaluate((targetText) => {
    const view = window.__tokenSpikeView
    let target = null
    view.state.doc.descendants((node, pos) => {
      if (target === null && node.isText && node.text?.includes(targetText)) target = pos + node.text.indexOf(targetText) + targetText.length
      return true
    })
    if (target === null) throw new Error(`text not found: ${targetText}`)
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, target)))
    view.focus()
  }, text)
}

async function selectAfterTextThroughText(startText, endText, endCharacters = endText.length) {
  await page.evaluate(([startTarget, endTarget, endLength]) => {
    const view = window.__tokenSpikeView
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
  await editor().click()
  await page.keyboard.press(`${modKey}+A`)
}

try {
  await gotoHarnessPage(page, url, '[data-testid=token-spike-editor] .ProseMirror')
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
  await page.evaluate(() => navigator.clipboard.writeText('Title\n=====\n\nSub\n---\n\nplain\n\n---\n'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-setext-headings',
    ...(await snapshot({
      h1Text: await editor().locator('h1').allTextContents(),
      h2Text: await editor().locator('h2').allTextContents(),
      setextUnderlines: await count('.token-spike-setext-underline'),
      thematicBreaks: await count('hr'),
    })),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('pre **bold** [x](u) post'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-mixed-inline-markdown', ...(await snapshot()) })
  await page.waitForTimeout(700)
  await undo()
  results.push({ id: 'undo-paste-once-after-history-gap', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('[label](docs/x.md) and ![alt](assets/pixel.png) end'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-link-and-image-metadata',
    ...(await snapshot({
      linkHref: await editor().locator('a').first().getAttribute('href'),
      imageMarks: await count('.token-spike-image'),
      imageSrc: await editor().locator('.token-spike-image').first().getAttribute('data-src'),
    })),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('![raw](assets/my image.png)\n\n![angle](<assets/my image.png>)\n\n![title](assets/red.png "title here")'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-image-path-variants',
    imageMarks: await count('.token-spike-image'),
    imageSrcs: await editor().locator('.token-spike-image').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-src'))),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.keyboard.type('**bold *it* end**', { delay: 30 })
  await page.waitForTimeout(400)
  results.push({ id: 'type-nested-emphasis-in-strong', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('aa **bb**\n\nsecond [x](u)'))
  await page.keyboard.press('Meta+V')
  await page.waitForTimeout(400)
  await page.keyboard.type(' **zz**', { delay: 30 })
  await page.waitForTimeout(400)
  results.push({ id: 'type-strong-in-second-paragraph', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('aa **bb**\n\nsecond [x](u)'))
  await page.keyboard.press('Meta+V')
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 10)))
    view.focus()
  })
  await page.keyboard.press('Delete')
  await page.waitForTimeout(400)
  results.push({ id: 'delete-across-paragraph-boundary', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('**bold *it* end**'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-nested-emphasis-in-strong', ...(await snapshot()) })

  await gotoHarnessPage(page, url, '[data-testid=token-spike-editor] .ProseMirror')
  await page.waitForTimeout(300)
  await editor().click()
  for (let index = 0; index < 35; index += 1) await page.keyboard.press('ArrowLeft')
  for (let index = 0; index < 3; index += 1) {
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(15)
  }
  for (let index = 0; index < 6; index += 1) {
    await page.keyboard.press('Shift+ArrowRight')
    await page.waitForTimeout(15)
  }
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  results.push({ id: 'delete-selection-spanning-strong-delimiters', ...(await snapshot()) })
  await undo()
  results.push({ id: 'undo-selection-spanning-strong-delete', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('aa **bb**\n\nsecond [x](u)'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({
    id: 'paste-multi-paragraph-inline-markdown',
    paragraphs: await editor().locator('p').count(),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('# Title **bold**\n\n> quote [x](u)\n\n- item `code`'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({
    id: 'paste-structural-blocks',
    headings: await count('h1'),
    quotes: await count('blockquote'),
    listItems: await count('.token-spike-list-item'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('abc def ghi'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    let start = null
    view.state.doc.descendants((node, pos) => {
      if (start === null && node.isText && node.text?.includes('abc')) start = pos + node.text.indexOf('abc')
      return true
    })
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, start, start + 3)))
    view.focus()
  })
  await page.evaluate(() => navigator.clipboard.writeText('# Paste\n\npara **bold**\n\n- one\n- two'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({ id: 'paste-replaces-inline-selection-with-markdown', headings: await count('h1'), listItems: await count('.token-spike-list-item'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('abc def ghi'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(700)
  await editor().click()
  await page.keyboard.press(`${modKey}+A`)
  await page.evaluate(() => navigator.clipboard.writeText('# Paste\n\npara **bold**\n\n- one\n- two'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({ id: 'paste-replaces-whole-document-selection', headings: await count('h1'), listItems: await count('.token-spike-list-item'), ...(await snapshot()) })

  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 1)))
    view.focus()
  })
  await page.keyboard.type('X')
  await page.waitForTimeout(250)
  results.push({ id: 'type-at-heading-content-start-after-hidden-prefix', ...(await snapshot()) })

  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 1)))
    view.focus()
  })
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  results.push({
    id: 'backspace-at-heading-start-removes-structure-prefix',
    headings: await count('h1'),
    paragraphs: await editor().locator('p').count(),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- one **a**\n- two [x](u)\n- three `c`'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({
    id: 'paste-consecutive-list-items',
    listItems: await count('.token-spike-list-item'),
    ...(await snapshot()),
  })

  await setCaretInLeaf(0, 9)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'enter-in-list-item-creates-next-item',
    listItems: await count('.token-spike-list-item'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('plain text'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 11)))
    view.focus()
  })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'enter-at-paragraph-end-creates-empty-block',
    paragraphs: await editor().locator('p').count(),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('1. first **a**\n2. second\n\n- [ ] todo\n- [x] done\n\n---'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({
    id: 'paste-extended-structural-blocks',
    orderedListItems: await count('.token-spike-ordered-list-item'),
    taskListItems: await count('.token-spike-task-list-item'),
    thematicBreaks: await count('hr'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('1. first'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 6)))
    view.focus()
  })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'enter-in-ordered-list-increments-marker',
    orderedListItems: await count('.token-spike-ordered-list-item'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('1. first\n2. second\n3. third'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(300)
  await setCaretInLeaf(0, 5)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'enter-in-ordered-list-renumbers-following-items',
    orderedListItems: await count('.token-spike-ordered-list-item'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('1. first\n2. second\n3. third'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(300)
  await setCaretInLeaf(0, 0)
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  results.push({
    id: 'backspace-removing-ordered-marker-renumbers-following-items',
    orderedListItems: await count('.token-spike-ordered-list-item'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('``co`de`` and `x``'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-code-span-equal-backtick-runs',
    inlineCode: await count('code'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('_under_ __strong__ ***both*** *[x](u)* a_b_c'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-delimiter-run-flanking-nesting',
    strong: await count('strong'),
    emphasis: await count('em'),
    links: await count('a'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('*foo**bar**baz* **foo*bar*baz**'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-overlapping-emphasis-delimiter-runs',
    strong: await count('strong'),
    emphasis: await count('em'),
    hiddenSyntaxNodes: await count('.md-syntax-node'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('a ~~gone~~ b ==marked== c'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-strikethrough-highlight-inline-tokens',
    strikethrough: await count('del'),
    highlight: await count('mark'),
    hiddenSyntaxNodes: await count('.md-syntax-node'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('~one~ and ~~two~~ ~~~literal~~~'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-strikethrough-delimiter-run-lengths',
    strikethrough: await count('del'),
    hiddenSyntaxNodes: await count('.md-syntax-node'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('a $x^2$ b $$\\int_0^1 x$$ c'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-inline-math-dollar-tokens',
    mathInline: await count('.token-spike-math-inline'),
    hiddenSyntaxNodes: await count('.md-syntax-node'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('before\n\n$$\n\\int_0^1 x\\,dx\n$$\n\nafter'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({
    id: 'paste-display-math-block',
    mathBlocks: await count('.token-spike-math-block'),
    mathLines: await count('.token-spike-math-line'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('Text[^1].\n\n[^1]: Footnote *content*'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({
    id: 'paste-footnote-reference-and-definition',
    footnoteReferences: await count('.token-spike-footnote-reference'),
    footnoteDefinitions: await count('.token-spike-footnote-definition'),
    strong: await count('strong'),
    hiddenSyntaxNodes: await count('.md-syntax-node'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('see [label][Docs Guide] now\n\n[docs guide]: https://example.com/docs'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-reference-link-and-definition',
    links: await count('a'),
    hrefs: await editor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('href'))),
    definitions: await count('.token-spike-link-definition'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('![alt][Pixel] ![Logo][] ![Icon]\n\n[pixel]: assets/pixel.png\n[logo]: assets/logo.png\n[icon]: assets/icon.png'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-reference-style-images',
    images: await count('.token-spike-image'),
    imageSources: await editor().locator('.token-spike-image').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-src'))),
    definitions: await count('.token-spike-link-definition'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('see [Docs Guide][] and [Home]\n\n[docs guide]: https://example.com/docs\n[home]: /home'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-collapsed-shortcut-reference-links',
    links: await count('a'),
    hrefs: await editor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('href'))),
    definitions: await count('.token-spike-link-definition'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('\\*literal\\* and \\[x\\](u)'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-backslash-escaped-inline-syntax',
    strong: await count('strong'),
    links: await count('a'),
    hiddenSyntaxNodes: await count('.md-syntax-node'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('see <https://example.com/a?x=1> and <user@example.com>'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-uri-email-autolinks',
    links: await count('a'),
    hiddenSyntaxNodes: await count('.md-syntax-node'),
    hrefs: await editor().locator('a').evaluateAll((elements) => elements.map((element) => element.getAttribute('href'))),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('1. first\n2. second\n   continuation\n3. third'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(300)
  await setCaretInLeaf(0, 5)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'enter-in-ordered-list-renumbers-across-continuation',
    orderedListItems: await count('.token-spike-ordered-list-item'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('1. first\n   continuation\n2. second\n3. third'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(300)
  await setCaretInLeaf(0, 0)
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  results.push({
    id: 'backspace-removing-ordered-marker-renumbers-across-continuation',
    orderedListItems: await count('.token-spike-ordered-list-item'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('```ts\nconst x = "**not strong**"\n// [not link](u)\n```\n\nafter'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({
    id: 'paste-fenced-code-block-lines',
    codeFences: await count('.token-spike-code-fence'),
    codeLines: await count('.token-spike-code-line'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  - child\n    - grand'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-indented-list-items',
    listItems: await count('.token-spike-list-item'),
    listItemContainers: await count('.token-spike-list-item-container'),
    nestedListGroups: await count('.token-spike-list .token-spike-list'),
    listDepths: await editor().locator('.token-spike-list-item').evaluateAll((elements) => elements.map((element) => {
      let depth = 0
      let parent = element.parentElement
      while (parent) {
        if (parent.classList.contains('token-spike-list')) depth += 1
        parent = parent.parentElement
      }
      return depth
    })),
    ...(await snapshot()),
  })

  await setCaretInLeaf(1, 0)
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  results.push({ id: 'backspace-at-indented-list-start-outdents', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  continuation text\n  - child'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-multiline-list-item-continuation',
    listItems: await count('.token-spike-list-item'),
    nestedListGroups: await count('.token-spike-list .token-spike-list'),
    continuationText: await editor().textContent(),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  - child\n  continuation after child'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-parent-continuation-after-nested-child',
    listItems: await count('.token-spike-list-item'),
    nestedListGroups: await count('.token-spike-list .token-spike-list'),
    continuationParagraphsInsideLists: await count('.token-spike-list-item-container p'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  continuation text\n  - child'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  await setCaretInLeaf(1, 5)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'enter-in-list-continuation-creates-sibling-item',
    listItems: await count('.token-spike-list-item'),
    nestedListGroups: await count('.token-spike-list .token-spike-list'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  continuation text\n  - child'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  await setCaretInLeaf(1, 5)
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'shift-enter-in-list-continuation-soft-breaks-line',
    listItems: await count('.token-spike-list-item'),
    continuationParagraphsInsideLists: await count('.token-spike-list-item-container p'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  - child\n  > parent quote'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-indented-quote-after-nested-child',
    listItems: await count('.token-spike-list-item'),
    nestedListGroups: await count('.token-spike-list .token-spike-list'),
    quotesInsideLists: await count('.token-spike-list blockquote'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  > quote text\n  - child'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  await setCaretInLeaf(1, 5)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'enter-in-list-quote-continues-quote',
    listItems: await count('.token-spike-list-item'),
    quotesInsideLists: await count('.token-spike-list blockquote'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  - child\n  ```js\n  const value = 1\n  ```'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-indented-fenced-code-after-nested-child',
    listItems: await count('.token-spike-list-item'),
    nestedListGroups: await count('.token-spike-list .token-spike-list'),
    codeBlocksInsideLists: await count('.token-spike-list .token-spike-code-block'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  ```js\n  const value = 1\n  ```\n  - child'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  await setCaretInLeaf(2, 12)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'enter-in-list-code-line-splits-code-line',
    listItems: await count('.token-spike-list-item'),
    codeBlocksInsideLists: await count('.token-spike-list .token-spike-code-block'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n\n  continuation after blank\n  - child'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-loose-list-blank-continuation',
    listItems: await count('.token-spike-list-item'),
    nestedListGroups: await count('.token-spike-list .token-spike-list'),
    continuationParagraphsInsideLists: await count('.token-spike-list-item-container p'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  ```js\n  const a = 1\n\n  const b = 2\n  ```'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-fenced-code-blank-line-in-list',
    listItems: await count('.token-spike-list-item'),
    codeBlocksInsideLists: await count('.token-spike-list .token-spike-code-block'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('```ts\nconst a = 1\n\nconst b = 2\n```'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({
    id: 'paste-top-level-fenced-code-blank-line',
    codeFences: await count('.token-spike-code-fence'),
    codeLines: await count('.token-spike-code-line'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.keyboard.type('# Heading', { delay: 25 })
  await page.waitForTimeout(250)
  results.push({
    id: 'typed-heading-remains-literal-before-enter',
    headings: await count('h1'),
    paragraphs: await editor().locator('p').count(),
    ...(await snapshot()),
  })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  results.push({
    id: 'typed-heading-converts-on-enter',
    headings: await count('h1'),
    paragraphs: await editor().locator('p').count(),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.keyboard.type('- item', { delay: 35 })
  await page.waitForTimeout(250)
  results.push({
    id: 'typed-bullet-list-converts-immediately',
    listItems: await count('.token-spike-list-item'),
    paragraphs: await editor().locator('p').count(),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| Name | Value |\n| --- | ---: |\n| **bold** | [x](u) |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(500)
  results.push({
    id: 'paste-simple-pipe-table',
    tableRows: await count('.token-spike-table-row'),
    tableSeparators: await count('.token-spike-table-separator'),
    tableCells: await count('.token-spike-table-cell'),
    tableDelimiters: await count('[data-roles=table-delimiter]'),
    ...(await snapshot()),
  })

  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 7)))
    view.focus()
  })
  await page.keyboard.type('X')
  await page.waitForTimeout(300)
  results.push({ id: 'type-inside-table-cell', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| Name | Value |\n| --- | ---: |\n| bold | link |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 7)))
    view.focus()
  })
  await page.keyboard.type('|tail', { delay: 35 })
  await page.waitForTimeout(350)
  results.push({
    id: 'type-pipe-inside-table-cell-escapes',
    tableRows: await count('.token-spike-table-row'),
    tableCells: await count('.token-spike-table-cell'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| A | B |\n| - | - |\n| r1x | r1y |\n| r2x | r2y |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  await setCaretInLeaf(3, 1)
  await page.evaluate(() => navigator.clipboard.writeText('a1\tb1\na2\tb2'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  results.push({
    id: 'table-tsv-paste-distributes-cells',
    tableRows: await count('.token-spike-table-row'),
    tableCells: await count('.token-spike-table-cell'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| A | B |\n| - | - |\n| r1x | r1y |\n| r2x | r2y |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  await setCaretInLeaf(5, 1)
  await page.evaluate(() => navigator.clipboard.writeText('x1\ty1\tz1\nx2\ty2\tz2\nx3\ty3\tz3'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  results.push({
    id: 'table-tsv-paste-expands-rows-and-columns',
    tableRows: await count('.token-spike-table-row'),
    tableCells: await count('.token-spike-table-cell'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| Name | Value |\n| --- | ---: |\n| bold | link |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 3)))
    view.focus()
  })
  await page.keyboard.press('Tab')
  await page.waitForTimeout(200)
  results.push({
    id: 'table-tab-selects-next-cell',
    selectedText: await page.evaluate(() => window.getSelection()?.toString() ?? ''),
    ...(await snapshot()),
  })
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(300)
  results.push({
    id: 'table-tab-at-end-adds-row',
    tableRows: await count('.token-spike-table-row'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| Name | Value |\n| --- | ---: |\n| bold | link |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    const view = window.__tokenSpikeView
    const Selection = view.state.selection.constructor
    view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, 3)))
    view.focus()
  })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  results.push({
    id: 'table-enter-moves-same-column-next-row',
    selectedText: await page.evaluate(() => window.getSelection()?.toString() ?? ''),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| A | B | C |\n| - | - | - |\n| a1 | b1 | c1 |\n| a2 | b2 | c2 |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  await setCaretInLeaf(4, 1)
  await page.keyboard.press('Alt+Shift+ArrowRight')
  await page.waitForTimeout(250)
  results.push({ id: 'table-alt-shift-right-moves-column', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| A | B |\n| - | - |\n| r1x | r1y |\n| r2x | r2y |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  await setCaretInLeaf(3, 1)
  await page.keyboard.press('Alt+Shift+ArrowDown')
  await page.waitForTimeout(250)
  results.push({ id: 'table-alt-shift-down-moves-row', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| A | B |\n| - | - |\n| r1x | r1y |\n| r2x | r2y |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  await setCaretInLeaf(3, 1)
  await page.keyboard.press('Alt+Shift+Enter')
  await page.waitForTimeout(180)
  results.push({ id: 'table-alt-shift-enter-inserts-row', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| A | B |\n| - | - |\n| r1x | r1y |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  await setCaretInLeaf(3, 1)
  await page.keyboard.press('Alt+Shift+=')
  await page.waitForTimeout(180)
  results.push({ id: 'table-alt-shift-equals-inserts-column', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| A | B |\n| - | - |\n| r1x | r1y |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  await setCaretInLeaf(3, 1)
  await page.keyboard.press('Alt+Shift+C')
  await page.waitForTimeout(180)
  results.push({ id: 'table-alt-shift-c-centers-column', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| A | LongHeader |\n| - | - |\n| r1x | r1y-long |\n| r2x | r2y |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  await setCaretInLeaf(3, 1)
  await page.evaluate(() => window.__tokenSpikeView.runTableCommand('prettify'))
  await page.waitForTimeout(250)
  results.push({ id: 'table-prettify-command-pads-columns', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| A | B |\n| - | - |\n| r1x | r1y |\n| r2x | r2y |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  await setCaretInLeaf(3, 1)
  const copyResult = await page.evaluate(async () => {
    const ok = await window.__tokenSpikeView.copyTable()
    let clipboard = ''
    try {
      clipboard = await navigator.clipboard.readText()
    } catch (error) {
      clipboard = `ERROR:${error instanceof Error ? error.message : String(error)}`
    }
    return { ok, clipboard }
  })
  await page.waitForTimeout(150)
  results.push({
    id: 'table-copy-command-copies-prettified-markdown',
    copySucceeded: copyResult.ok,
    clipboardTable: copyResult.clipboard,
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('before\n\n| A | B |\n| - | - |\n| r1x | r1y |\n\nafter'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(350)
  await setCaretInLeaf(4, 1)
  await page.evaluate(() => window.__tokenSpikeView.runTableCommand('table-delete'))
  await page.waitForTimeout(250)
  results.push({
    id: 'table-delete-command-removes-table',
    tables: await count('.token-spike-table'),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(300)
  await setCaretInLeaf(0, 0)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(220)
  results.push({
    id: 'list-tab-indents-item',
    listDepths: await editor().locator('.token-spike-list-item').evaluateAll((elements) => elements.map((element) => {
      let depth = 0
      let parent = element.parentElement
      while (parent) {
        if (parent.classList.contains('token-spike-list')) depth += 1
        parent = parent.parentElement
      }
      return depth
    })),
    ...(await snapshot()),
  })
  await page.keyboard.press('Shift+Tab')
  await page.waitForTimeout(220)
  results.push({ id: 'list-shift-tab-outdents-item', ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- parent\n  - child'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(300)
  await setCaretInLeaf(1, 0)
  await page.keyboard.press('Shift+Tab')
  await page.waitForTimeout(220)
  results.push({
    id: 'list-shift-tab-promotes-nested-item',
    listDepths: await editor().locator('.token-spike-list-item').evaluateAll((elements) => elements.map((element) => {
      let depth = 0
      let parent = element.parentElement
      while (parent) {
        if (parent.classList.contains('token-spike-list')) depth += 1
        parent = parent.parentElement
      }
      return depth
    })),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('- one\n- '))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(300)
  await setCaretInLeaf(1, 0)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  results.push({
    id: 'enter-on-empty-list-item-exits-list',
    listItems: await count('.token-spike-list-item'),
    paragraphs: await editor().locator('p').count(),
    ...(await snapshot()),
  })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('```\n$$\nabc\n$$\n```'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterText('abc')
  await page.evaluate(() => navigator.clipboard.writeText('x\n$$\ny'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-math-shaped-lines-inside-fence-stay-literal', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('<pre>\n$$\nabc\n$$\n</pre>'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterText('abc')
  await page.evaluate(() => navigator.clipboard.writeText('x\n$$\ny'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-math-shaped-lines-inside-html-stay-literal', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('    code\n    $$\n    abc\n    $$'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  results.push({ id: 'indented-code-math-shaped-lines-stay-code', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })
  await selectAfterText('abc')
  await page.evaluate(() => navigator.clipboard.writeText('x\n$$\ny'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-math-shaped-lines-inside-indented-code-stay-literal', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('    code\n\n    more'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  results.push({ id: 'indented-code-blank-line-chunks-form-one-block', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })
  await selectAfterText('more')
  await page.evaluate(() => navigator.clipboard.writeText('x\n$$\ny'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-inside-indented-code-blank-continuation-stays-literal', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('    code\n   \n    more'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  results.push({ id: 'indented-code-whitespace-blank-chunks-form-one-block', mathBlocks: await count('.token-spike-math-block'), blocks: await page.evaluate(() => window.__tokenSpikeView?.state.doc.childCount), ...(await snapshot()) })
  await selectAfterText('more')
  await page.evaluate(() => navigator.clipboard.writeText('x\n$$\ny'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-inside-indented-code-whitespace-blank-continuation-stays-literal', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('para\n   \nnext'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  results.push({ id: 'paragraph-whitespace-blank-separator-does-not-create-text-block', blocks: await page.evaluate(() => window.__tokenSpikeView?.state.doc.childCount), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('$$\nabc\n$$'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterText('abc')
  await page.evaluate(() => navigator.clipboard.writeText('x\n  $$\ny'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-leading-space-math-closer-is-protected', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('$$\nabc\n$$\nafter\n'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterTextToDocumentEnd('abc')
  await page.evaluate(() => navigator.clipboard.writeText('# Paste\n\npara **bold**\n\n- one\n- two'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-math-start-crossing-selection-preserves-closing-delimiter', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('$$\nabc\n$$'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterText('abc')
  await page.evaluate(() => navigator.clipboard.writeText('x\n$$  \ny'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-trailing-space-math-closer-is-protected', mathBlocks: await count('.token-spike-math-block'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| aa | bb | zz |\n| - | - | - |\n| cc | dd | ee |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterText('cc')
  await page.evaluate(() => navigator.clipboard.writeText('| a \\| b | y |\n| - | - |\n| u | v |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-table-escaped-pipe-stays-in-owning-cell', tables: await count('.token-spike-table'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('```js\nabc\n```\nafter\n'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterTextToDocumentEnd('abc')
  await page.evaluate(() => navigator.clipboard.writeText('# Paste\n\npara **bold**\n\n- one\n- two'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-fence-start-crossing-selection-preserves-closing-fence', codeBlocks: await count('.token-spike-code-block'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| aa | bb |\n| - | - |\n| cc | dd |\n\n| xx | yy |\n| - | - |\n| uu | vv |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterTextThroughText('cc', 'uu', 1)
  await page.evaluate(() => navigator.clipboard.writeText('X'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-table-to-second-table-preserves-structure', tables: await count('.token-spike-table'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('before\n\n| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n\nafter'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterTextThroughText('before', 'dd', 1)
  await page.evaluate(() => navigator.clipboard.writeText('X'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-outside-to-table-preserves-structure', tables: await count('.token-spike-table'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| aa   | bb   |\n| :--- | ---: |\n| cc   | dd   |\n| ee   | ff   |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectAfterTextThroughText('cc', 'dd', 1)
  await page.evaluate(() => navigator.clipboard.writeText('X'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-table-selection-preserves-unrelated-row-whitespace', tables: await count('.token-spike-table'), ...(await snapshot()) })

  const boundaryTable = '| aa | bb |\n| - | - |\n| cc | dd |\n\nafter\n'
  for (const [id, initial, endText, endChars, expected] of [
    ['paste-table-to-outside-mid-paragraph-separates-suffix', boundaryTable, 'after', 3, '| aa | bb |\n| - | - |\n| ccX |  |\n\ner\n'],
    ['paste-table-to-outside-paragraph-end-preserves-boundary', boundaryTable, 'after', 5, '| aa | bb |\n| - | - |\n| ccX |  |\n\n'],
    ['paste-table-to-outside-following-block-separates-suffix', `${boundaryTable}\nlater\n`, 'later', 3, '| aa | bb |\n| - | - |\n| ccX |  |\n\ner\n'],
  ]) {
    await resetToEmpty()
    await page.evaluate((text) => navigator.clipboard.writeText(text), initial)
    await page.keyboard.press(`${modKey}+V`)
    await page.waitForTimeout(450)
    await selectAfterTextThroughText('cc', endText, endChars)
    await page.evaluate(() => navigator.clipboard.writeText('X'))
    await page.keyboard.press(`${modKey}+V`)
    await page.waitForTimeout(400)
    results.push({ id, tables: await count('.token-spike-table'), ...(await snapshot()) })
  }

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| aa | bb |\n| - | - |\n| cc | dd |'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectWholeDocumentContent()
  await page.evaluate(() => navigator.clipboard.writeText('# Paste\n\n- one'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-table-only-whole-document-selection-replaces-document', headings: await count('h1'), listItems: await count('.token-spike-list-item'), ...(await snapshot()) })

  await resetToEmpty()
  await page.evaluate(() => navigator.clipboard.writeText('| aa | bb |\n| - | - |\n| cc | dd |\n\nafter'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(450)
  await selectWholeDocumentContent()
  await page.evaluate(() => navigator.clipboard.writeText('# Paste\n\n- one'))
  await page.keyboard.press(`${modKey}+V`)
  await page.waitForTimeout(400)
  results.push({ id: 'paste-table-leading-whole-document-selection-replaces-document', headings: await count('h1'), listItems: await count('.token-spike-list-item'), ...(await snapshot()) })

  await resetToEmpty()
  await page.keyboard.type('**incomplete', { delay: 60 })
  await page.waitForTimeout(300)
  results.push({ id: 'type-incomplete-strong-remains-literal', ...(await snapshot()) })

  const assertSnapshot = (id, expected) => {
    const actual = results.find((result) => result.id === id)
    if (!actual) throw new Error(`missing snapshot assertion target: ${id}`)
    const mismatches = Object.entries(expected)
      .filter(([key, value]) => JSON.stringify(actual[key]) !== JSON.stringify(value))
      .map(([key, value]) => `${key}: expected ${JSON.stringify(value)}, got ${JSON.stringify(actual[key])}`)
    if (mismatches.length) throw new Error(`${id} assertion failed — ${mismatches.join('; ')}`)
  }

  assertSnapshot('paste-mixed-inline-markdown', {
    serialized: 'pre **bold** [x](u) post',
    strong: 1,
    links: 1,
  })
  assertSnapshot('undo-paste-once-after-history-gap', {
    serialized: '',
    strong: 0,
    links: 0,
  })
  assertSnapshot('paste-multi-paragraph-inline-markdown', {
    serialized: 'aa **bb**\n\nsecond [x](u)',
    strong: 1,
    links: 1,
  })
  assertSnapshot('paste-structural-blocks', {
    serialized: '# Title **bold**\n\n> quote [x](u)\n\n- item `code`',
    headings: 1,
    quotes: 1,
    listItems: 1,
    links: 1,
  })
  assertSnapshot('paste-display-math-block', {
    serialized: 'before\n\n$$\n\\int_0^1 x\\,dx\n$$\n\nafter',
    mathBlocks: 1,
  })
  assertSnapshot('paste-fenced-code-block-lines', {
    serialized: '```ts\nconst x = "**not strong**"\n// [not link](u)\n```\n\nafter',
    codeFences: 2,
    codeLines: 2,
    links: 0,
  })
  assertSnapshot('paste-reference-link-and-definition', {
    serialized: 'see [label][Docs Guide] now\n\n[docs guide]: https://example.com/docs',
    links: 1,
    definitions: 1,
  })
  assertSnapshot('paste-replaces-inline-selection-with-markdown', {
    serialized: '# Paste\n\npara **bold**\n\n- one\n- two def ghi',
    headings: 1,
    listItems: 2,
    strong: 1,
  })
  assertSnapshot('paste-replaces-whole-document-selection', {
    serialized: '# Paste\n\npara **bold**\n\n- one\n- two',
    headings: 1,
    listItems: 2,
    strong: 1,
  })
  assertSnapshot('paste-math-shaped-lines-inside-fence-stay-literal', {
    serialized: '```\n$$\nabcx\n$$\ny\n$$\n```',
    mathBlocks: 0,
  })
  assertSnapshot('paste-math-shaped-lines-inside-html-stay-literal', {
    serialized: '<pre>\n$$\nabcx\n$$\ny\n$$\n</pre>',
    mathBlocks: 0,
  })
  assertSnapshot('indented-code-math-shaped-lines-stay-code', {
    serialized: '    code\n    $$\n    abc\n    $$',
    codeBlocks: 1,
    mathBlocks: 0,
  })
  assertSnapshot('paste-math-shaped-lines-inside-indented-code-stay-literal', {
    serialized: '    code\n    $$\n    abcx\n    $$\n    y\n    $$',
    codeBlocks: 1,
    mathBlocks: 0,
  })
  assertSnapshot('indented-code-blank-line-chunks-form-one-block', {
    serialized: '    code\n\n    more',
    codeBlocks: 1,
    mathBlocks: 0,
  })
  assertSnapshot('paste-inside-indented-code-blank-continuation-stays-literal', {
    serialized: '    code\n\n    morex\n    $$\n    y',
    codeBlocks: 1,
    mathBlocks: 0,
  })
  assertSnapshot('indented-code-whitespace-blank-chunks-form-one-block', {
    serialized: '    code\n   \n    more',
    codeBlocks: 1,
    mathBlocks: 0,
    blocks: 1,
  })
  assertSnapshot('paste-inside-indented-code-whitespace-blank-continuation-stays-literal', {
    serialized: '    code\n   \n    morex\n    $$\n    y',
    codeBlocks: 1,
    mathBlocks: 0,
  })
  assertSnapshot('paragraph-whitespace-blank-separator-does-not-create-text-block', {
    serialized: 'para\n   \nnext',
    blocks: 2,
  })
  assertSnapshot('paste-leading-space-math-closer-is-protected', {
    serialized: '$$\nabcx\n  \\$$\ny\n$$',
    mathBlocks: 1,
  })
  assertSnapshot('paste-math-start-crossing-selection-preserves-closing-delimiter', {
    serialized: '$$\nabc# Paste\n\npara **bold**\n\n- one\n- two\n$$\nafter',
    mathBlocks: 1,
  })
  assertSnapshot('paste-trailing-space-math-closer-is-protected', {
    serialized: '$$\nabcx\n\\$$  \ny\n$$',
    mathBlocks: 1,
  })
  assertSnapshot('paste-table-escaped-pipe-stays-in-owning-cell', {
    serialized: '| aa | bb | zz |\n| - | - | - |\n| cc a \\| b | y |  |',
    tables: 1,
  })
  assertSnapshot('paste-fence-start-crossing-selection-preserves-closing-fence', {
    serialized: '```js\nabc# Paste\n\npara **bold**\n\n- one\n- two\n```\nafter',
    codeBlocks: 1,
  })
  assertSnapshot('paste-table-to-second-table-preserves-structure', {
    serialized: '| aa | bb |\n| - | - |\n| ccX |  |\n\n|  |  |\n| - | - |\n| u | vv |',
    tables: 2,
  })
  assertSnapshot('paste-outside-to-table-preserves-structure', {
    serialized: 'beforeX\n\n|  |  |\n| - | - |\n|  | d |\n| ee | ff |\n\nafter',
    tables: 1,
  })
  assertSnapshot('paste-table-selection-preserves-unrelated-row-whitespace', {
    serialized: '| aa   | bb   |\n| :--- | ---: |\n| ccX | d |\n| ee   | ff   |',
    tables: 1,
  })
  assertSnapshot('paste-table-to-outside-mid-paragraph-separates-suffix', { serialized: '| aa | bb |\n| - | - |\n| ccX |  |\n\ner', tables: 1 })
  assertSnapshot('paste-table-to-outside-paragraph-end-preserves-boundary', { serialized: '| aa | bb |\n| - | - |\n| ccX |  |', tables: 1 })
  assertSnapshot('paste-table-to-outside-following-block-separates-suffix', { serialized: '| aa | bb |\n| - | - |\n| ccX |  |\n\ner', tables: 1 })
  assertSnapshot('paste-table-only-whole-document-selection-replaces-document', {
    serialized: '# Paste\n\n- one',
    tables: 0,
    headings: 1,
    listItems: 1,
  })
  assertSnapshot('paste-table-leading-whole-document-selection-replaces-document', {
    serialized: '# Paste\n\n- one',
    tables: 0,
    headings: 1,
    listItems: 1,
  })
  console.log(`token transaction matrix: ${results.length} snapshots, 21 paste assertions pass`)

  writeFileSync('../evidence/token-transaction-matrix.json', JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
} finally {
  await browser.close()
  await server.close()
}
