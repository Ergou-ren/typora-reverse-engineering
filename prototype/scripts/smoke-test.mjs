import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { gotoHarnessPage } from './browser-harness-utils.mjs'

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

  await gotoHarnessPage(page, url, '.editor-column .ProseMirror')

  assert(
    await page.locator('.module-strip button', { hasText: 'Markdown' }).count() === 1 &&
      await page.locator('.module-strip button', { hasText: 'Terminal' }).count() === 1,
    'workspace module strip exposes Markdown and planned workbench modules',
  )
  await page.keyboard.press('Meta+K')
  await page.waitForSelector('.command-palette', { timeout: 5_000 })
  await page.locator('.command-list button', { hasText: 'Switch to Todo' }).click()
  await page.waitForSelector('.todo-module', { timeout: 5_000 })
  assert(
    await page.locator('.todo-module').isVisible(),
    'command palette switches workspace modules',
  )
  await page.keyboard.press('Meta+K')
  await page.waitForSelector('.command-palette', { timeout: 5_000 })
  await page.locator('.command-list button', { hasText: 'Switch to Markdown' }).click()
  await page.waitForSelector('.editor-column .ProseMirror', { timeout: 5_000 })

  await page.locator('.module-strip button', { hasText: 'Calendar' }).click()
  await page.waitForSelector('.calendar-module', { timeout: 5_000 })
  await page.locator('.calendar-add input').first().fill('architecture review')
  await page.locator('.calendar-add button').click()
  assert(
    await page.locator('.calendar-events li').first().textContent().then((text) => text?.includes('architecture review')),
    'calendar module adds an event for the selected day',
  )
  await page.locator('.module-strip button', { hasText: 'Markdown' }).click()
  await page.waitForTimeout(150)

  await page.evaluate(() => {
    window.localStorage.removeItem('workbench.todo-items.v1')
    window.localStorage.removeItem('workspace.module.todo.workbench.todo-items.v1')
  })
  await page.locator('.module-strip button', { hasText: 'Todo' }).click()
  await page.locator('.todo-add input').fill('ship workbench module')
  await page.locator('.todo-add button').click()
  await page.locator('.todo-list input[type=checkbox]').first().check()
  assert(
    await page.locator('.todo-list li').first().getAttribute('class') === 'done',
    'todo module adds and completes a task',
  )
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForSelector('.todo-module', { timeout: 10_000 })
  assert(
    await page.locator('.todo-module').isVisible(),
    'workspace shell restores the active module across reload',
  )
  await page.locator('.module-strip button', { hasText: 'Todo' }).click()
  assert(
    (await page.locator('.todo-list li').first().textContent())?.includes('ship workbench module'),
    'todo module persists tasks across reload',
  )
  await page.locator('.module-strip button', { hasText: 'Markdown' }).click()

  await page.locator('.module-strip button', { hasText: 'Terminal' }).click()
  await page.waitForSelector('.terminal-module', { timeout: 5_000 })
  assert(
    await page.locator('.terminal-unsupported').isVisible() &&
      await page.locator('.editor-column').isHidden(),
    'terminal module activates with a browser unsupported-shell fallback',
  )
  await page.locator('.module-strip button', { hasText: 'Remote' }).click()
  await page.waitForSelector('.remote-module', { timeout: 5_000 })
  await page.locator('input[placeholder="Profile name"]').fill('example box')
  await page.locator('input[placeholder="User"]').fill('devin')
  await page.locator('input[placeholder="Host"]').fill('example.com')
  await page.locator('.remote-form button').click()
  assert(
    await page.locator('.remote-profiles article').first().textContent().then((text) => text?.includes('devin@example.com')),
    'remote module saves an SSH profile through scoped storage',
  )
  await page.locator('.remote-profiles button', { hasText: 'Connect' }).click()
  await page.waitForSelector('.remote-session .terminal-unsupported', { timeout: 5_000 })
  assert(true, 'remote connect reaches the terminal-service browser fallback')

  await page.locator('.module-strip button', { hasText: 'Markdown' }).click()
  await page.waitForTimeout(150)
  assert(
    await page.locator('.editor-column').isVisible() &&
      (await page.locator('.editor-column .ProseMirror').textContent())?.includes('structured document tree'),
    'returning to Markdown preserves the mounted editor module state',
  )

  await page.locator('button', { hasText: 'Split ↔' }).click()
  await page.waitForTimeout(200)
  assert(
    await page.locator('.workspace-pane').count() === 2 &&
      await page.locator('.editor-column').isVisible() &&
      await page.locator('.todo-module').isVisible(),
    'workspace splits into two visible module panes',
  )
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForFunction(() => document.querySelectorAll('.workspace-pane').length === 2, undefined, { timeout: 10_000 })
  await page.waitForSelector('.editor-column', { timeout: 10_000 })
  await page.waitForSelector('.todo-module', { timeout: 10_000 })
  assert(
    await page.locator('.workspace-pane').count() === 2 &&
      await page.locator('.editor-column').isVisible() &&
      await page.locator('.todo-module').isVisible(),
    'workspace split layout persists across reload',
  )
  await page.locator('button', { hasText: 'Single' }).click()
  await page.waitForTimeout(150)
  assert(
    await page.locator('.workspace-pane').count() === 1 &&
      await page.locator('.editor-column').isVisible(),
    'workspace returns to single-pane layout',
  )

  const heading = await page.locator('.editor-column .ProseMirror h1').first().textContent()
  assert(heading?.includes('P0 structured Markdown prototype'), 'hybrid heading renders')

  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  const initialSource = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.source-editor .cm-line'))
      .map((line) => line.textContent)
      .join('\n'),
  )
  assert(
    initialSource?.includes('P0 structured Markdown prototype\n================================'),
    'untouched setext heading survives hybrid serialization byte-for-byte',
  )

  await page.locator('.source-editor .cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n\nsource-mode-probe')
  await page.getByRole('button', { name: 'hybrid' }).click()
  await page.waitForTimeout(700)

  const hybridAfterSourceEdit = await page.locator('.editor-column .ProseMirror').textContent()
  assert(
    hybridAfterSourceEdit?.includes('source-mode-probe'),
    'source edit is committed back into hybrid tree',
  )

  await page.locator('.editor-column .ProseMirror').click()
  await page.keyboard.press('Meta+Z')
  await page.waitForTimeout(500)
  let hybridAfterUndo = await page.locator('.editor-column .ProseMirror').textContent()
  let undoRemovedSourceEdit = !hybridAfterUndo?.includes('source-mode-probe')

  if (!undoRemovedSourceEdit) {
    await page.keyboard.press('Control+Z')
    await page.waitForTimeout(500)
    hybridAfterUndo = await page.locator('.editor-column .ProseMirror').textContent()
    undoRemovedSourceEdit = !hybridAfterUndo?.includes('source-mode-probe')
  }

  assert(
    undoRemovedSourceEdit,
    'hybrid undo removes the source-mode replace transaction',
  )
  const roundTripCases = [
    { name: 'mode-sync-valid.md', expectedReuse: '11/11' },
    { name: 'mode-sync-malformed.md', expectedReuse: '6/6' },
    { name: 'mode-sync-inline.md', expectedReuse: '5/5' },
    { name: 'mode-sync-longline.md', expectedReuse: '1/1' },
  ]

  for (const roundTripCase of roundTripCases) {
    const fixtureMarkdown = readFixture(roundTripCase.name)
    await loadFixtureInFreshPage(page, url, roundTripCase.name, fixtureMarkdown)
    await page.getByRole('button', { name: 'source' }).click()
    await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
    const fixtureSource = await readSourceText(page)
    assert(
      fixtureSource === fixtureMarkdown,
      `${roundTripCase.name} round-trips byte-for-byte without edits`,
    )
    const untouchedInspector = await readInspectorText(page)
    assert(
      untouchedInspector.includes('Structured nodes') &&
        !untouchedInspector.includes('Structured nodes—') &&
        untouchedInspector.includes('Dirtyno'),
      `${roundTripCase.name} initializes as a structured token document`,
    )
  }

  await gotoHarnessPage(page, url, '.editor-column .ProseMirror')
  await page.waitForTimeout(700)
  await page.locator('.editor-column .ProseMirror p').first().click()
  await page.keyboard.type('X')
  await page.waitForTimeout(700)
  const localizedInspector = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.inspector dl div'))
      .map((row) => row.textContent)
      .join(' | '),
  )
  assert(
    localizedInspector.includes('Dirtyyes') &&
      localizedInspector.includes('Structured nodes') &&
      !localizedInspector.includes('Structured nodes—'),
    'localized hybrid edit keeps a structured token document dirty state',
  )

  const editedFixtureCases = [
    {
      name: 'mode-sync-valid.md',
      expectedReuse: '10/11',
      unchangedSnippets: ['| - | - |', '![示例图片](assets/pixel.png)', '```python'],
    },
    {
      name: 'mode-sync-malformed.md',
      expectedReuse: '5/6',
      unchangedSnippets: ['[unclosed link](docs/guide.md', '```python'],
    },
    {
      name: 'mode-sync-inline.md',
      expectedReuse: '4/5',
      unchangedSnippets: [
        'This is [a **bold** link](docs/guide.md) and `inline *code*`.',
        '> quote with *italic*',
      ],
    },
    {
      name: 'mode-sync-longline.md',
      expectedReuse: '0/1',
      unchangedSnippets: [],
    },
  ]

  for (const editCase of editedFixtureCases) {
    const fixtureMarkdown = readFixture(editCase.name)
    await loadFixtureInFreshPage(page, url, editCase.name, fixtureMarkdown)
    await page.locator('.editor-column .ProseMirror p').first().click()
    await page.keyboard.type('X')
    await page.waitForTimeout(800)
    const editedInspector = await readInspectorText(page)
    assert(
      editedInspector.includes('Dirtyyes') &&
        editedInspector.includes('Structured nodes') &&
        !editedInspector.includes('Structured nodes—'),
      `${editCase.name} remains a structured token document after a localized edit`,
    )

    await page.getByRole('button', { name: 'source' }).click()
    await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
    const editedSource = await readSourceText(page)
    for (const snippet of editCase.unchangedSnippets) {
      assert(
        editedSource.includes(snippet),
        `${editCase.name} preserves an untouched source snippet after edit`,
      )
    }
    if (!editCase.unchangedSnippets.length) {
      assert(
        editedSource.includes('X'),
        `${editCase.name} exposes the single-block edit in source mode`,
      )
    }
  }

  await loadFixtureInFreshPage(page, url, 'empty.md', '')
  await page.locator('.editor-column .ProseMirror').click()
  await page.keyboard.type('# test', { delay: 15 })
  await page.waitForTimeout(400)
  assert(
    (await page.locator('.editor-column .ProseMirror h1').count()) === 0 &&
      (await page.locator('.editor-column .ProseMirror').textContent())?.includes('# test'),
    'typed ATX heading remains literal before Enter',
  )
  await page.keyboard.press('Enter')
  await page.waitForTimeout(500)
  assert(
    (await page.locator('.editor-column .ProseMirror h1').first().textContent()) === 'test',
    'typed ATX heading converts on Enter',
  )

  await loadFixtureInFreshPage(page, url, 'empty.md', '')
  await page.locator('.editor-column .ProseMirror').click()
  await page.keyboard.type('abc [link](docs/x.md) and ![alt](img.png) end', { delay: 10 })
  await page.waitForTimeout(500)
  assert(
    (await page.locator('.editor-column .ProseMirror a[href="docs/x.md"]').textContent()) === 'link' &&
      (await page.locator('.editor-column .ProseMirror .token-spike-image').count()) === 1,
    'typed Markdown link and image become structured inline objects',
  )
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  assert(
    (await readSourceText(page)) === 'abc [link](docs/x.md) and ![alt](img.png) end',
    'typed link and image serialize with exact Markdown delimiters',
  )

  await loadFixtureInFreshPage(page, url, 'empty.md', '')
  const imageDropEditor = page.locator('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
  const imageDropData = await page.evaluateHandle(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 12
    canvas.height = 12
    const context = canvas.getContext('2d')
    context.fillStyle = '#3366cc'
    context.fillRect(0, 0, 12, 12)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    const file = new File([blob], 'dropped test.png', { type: 'image/png' })
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(file)
    return dataTransfer
  })
  await imageDropEditor.dispatchEvent('drop', { clientX: 360, clientY: 180, dataTransfer: imageDropData })
  await page.waitForTimeout(600)
  assert(
    (await page.locator('.editor-column .token-spike-image').getAttribute('data-src')) === 'assets/dropped-test.png' &&
      (await page.locator('.editor-column .token-spike-image').getAttribute('style'))?.includes('blob:'),
    'dropped image imports as a project-relative Markdown reference with a runtime preview URL',
  )
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  assert(
    (await readSourceText(page)) === '![dropped-test](assets/dropped-test.png)',
    'dropped image serializes as clean project-relative Markdown',
  )

  await loadFixtureInFreshPage(page, url, 'images.md', '![ok](assets/pixel.png)\n\n![missing](assets/nope.png)')
  await page.evaluate(() => {
    const files = {
      'pixel.png': { data: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) },
    }
    window.__assetWrites = files
    window.showDirectoryPicker = async () => ({
      name: 'assets',
      getFileHandle: async (name) => ({
        getFile: async () => files[name]?.data,
        createWritable: async () => ({
          write: async (data) => { files[name] = { data, closed: false } },
          close: async () => { files[name].closed = true },
        }),
      }),
    })
  })
  await page.getByRole('button', { name: 'Assets' }).click()
  await page.waitForTimeout(700)
  assert(
    await page.locator('.editor-column .token-spike-image').evaluateAll((elements) => elements.map((element) => element.dataset.imageState)).then((states) => states.length === 2 && states[0] === 'resolved' && states[1] === 'missing'),
    'assets scan marks existing images resolved and missing images broken',
  )

  await loadFixtureInFreshPage(page, url, 'empty.md', '')
  await page.evaluate(() => {
    const files = {}
    window.__assetWrites = files
    window.showDirectoryPicker = async () => ({
      name: 'assets',
      getFileHandle: async (name) => ({
        getFile: async () => files[name]?.data,
        createWritable: async () => ({
          write: async (data) => { files[name] = { data, closed: false } },
          close: async () => { files[name].closed = true },
        }),
      }),
    })
  })
  await page.getByRole('button', { name: 'Assets' }).click()
  await page.waitForTimeout(250)
  const persistDropData = await page.evaluateHandle(async () => {
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
    const file = new File([blob], 'persist.png', { type: 'image/png' })
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(file)
    return dataTransfer
  })
  await page.locator('.editor-column [data-testid=token-hybrid-editor] .ProseMirror').dispatchEvent('drop', { clientX: 360, clientY: 180, dataTransfer: persistDropData })
  await page.waitForTimeout(900)
  assert(
    await page.evaluate(() => window.__assetWrites?.['persist.png']?.closed === true),
    'chosen assets folder receives dropped image bytes through File System Access adapter',
  )

  await loadFixtureInFreshPage(page, url, 'empty.md', '')
  await page.locator('.editor-column .ProseMirror').click()
  await page.keyboard.type('intro', { delay: 10 })
  await page.keyboard.press('Enter')
  await page.keyboard.type('---', { delay: 15 })
  await page.waitForTimeout(400)
  assert(
    (await page.locator('.editor-column .ProseMirror hr').count()) === 0 &&
      (await page.locator('.editor-column .ProseMirror').textContent())?.includes('---'),
    'typed horizontal rule remains literal before Enter',
  )
  await page.keyboard.press('Enter')
  await page.waitForTimeout(500)
  assert(
    (await page.locator('.editor-column .ProseMirror hr').count()) === 1,
    'typed horizontal rule converts on Enter after a paragraph',
  )
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  assert(
    (await readSourceText(page)) === 'intro\n\n---\n\n',
    'typed horizontal rule serializes with hyphen marker',
  )

  await loadFixtureInFreshPage(page, url, 'empty.md', '')
  await page.locator('.editor-column .ProseMirror').click()
  await page.keyboard.type('- item', { delay: 15 })
  await page.waitForTimeout(500)
  await page.getByRole('button', { name: 'source' }).click()
  await page.waitForSelector('.source-editor .cm-editor', { timeout: 5_000 })
  assert(
    (await readSourceText(page)) === '- item',
    'typed bullet list serializes with hyphen marker',
  )

  await loadFixtureInFreshPage(page, url, 'mode-sync-inline.md', readFixture('mode-sync-inline.md'))
  const mainTokenEditor = page.locator('.editor-column [data-testid=token-hybrid-editor] .ProseMirror')
  await mainTokenEditor.locator('strong').first().click()
  await page.waitForTimeout(250)
  let activeSyntax = page.locator('.editor-column [data-testid=token-hybrid-editor] .md-syntax-node.md-syntax-active')
  let activeTexts = await activeSyntax.allTextContents()
  assert(
    activeTexts.length >= 4 && activeTexts.every((text) => text === '*'),
    'caret inside strong expands active bold delimiter atoms',
  )

  await mainTokenEditor.locator('blockquote em').first().click()
  await page.waitForTimeout(250)
  activeSyntax = page.locator('.editor-column [data-testid=token-hybrid-editor] .md-syntax-node.md-syntax-active')
  activeTexts = await activeSyntax.allTextContents()
  assert(
    activeTexts.length === 2 && activeTexts.every((text) => text === '*'),
    'caret inside emphasis expands active italic delimiter atoms',
  )

  await mainTokenEditor.locator('code').first().click()
  await page.waitForTimeout(250)
  activeSyntax = page.locator('.editor-column [data-testid=token-hybrid-editor] .md-syntax-node.md-syntax-active')
  activeTexts = await activeSyntax.allTextContents()
  assert(
    activeTexts.length === 2 && activeTexts.every((text) => text === '`'),
    'caret inside inline code expands active backtick atoms',
  )

  await mainTokenEditor.locator('a[href="docs/guide.md"]').first().click()
  await page.waitForTimeout(250)
  activeSyntax = page.locator('.editor-column [data-testid=token-hybrid-editor] .md-syntax-node.md-syntax-active')
  activeTexts = await activeSyntax.allTextContents()
  assert(
    activeTexts.join('').includes('](docs/guide.md)'),
    'caret inside link expands brackets and destination atoms',
  )

  await mainTokenEditor.locator('p').first().click({ position: { x: 2, y: 4 } })
  await page.waitForTimeout(250)
  assert(
    (await page.locator('.editor-column [data-testid=token-hybrid-editor] .md-syntax-node.md-syntax-active').count()) === 0,
    'active inline expansion collapses after caret leaves',
  )

  await mainTokenEditor.locator('strong').first().dblclick()
  await page.waitForTimeout(250)
  assert(
    (await page.locator('.editor-column [data-testid=token-hybrid-editor] .md-syntax-node.md-syntax-active').count()) > 0,
    'local word selection inside strong expands bold delimiters',
  )
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
  await page.waitForTimeout(250)
  assert(
    (await page.locator('.editor-column [data-testid=token-hybrid-editor] .md-syntax-node.md-syntax-active').count()) === 0,
    'document-wide selection suppresses inline expansion',
  )

  await page.locator('[data-testid=token-spike-editor] .ProseMirror').click()
  await page.waitForTimeout(120)
  await pressTimes(page, 'ArrowLeft', 35)
  assert(
    (await page.locator('[data-testid=token-spike-position]').textContent()) === '1',
    'token spike can reach single-paragraph start',
  )

  await pressTimes(page, 'ArrowRight', 3)
  assert(
    (await page.locator('[data-testid=token-spike-position]').textContent()) === '4' &&
      (await page.locator('[data-testid=token-spike-active]').textContent()) === 'p0-c1' &&
      (await page.locator('[data-testid=token-spike-editor] .md-syntax-node.md-syntax-active').count()) === 4,
    'token spike enters strong delimiter positions and expands four strong syntax nodes',
  )

  await pressTimes(page, 'ArrowRight', 6)
  assert(
    (await page.locator('[data-testid=token-spike-position]').textContent()) === '10' &&
      (await page.locator('[data-testid=token-spike-active]').textContent()) === 'p0-c1',
    'token spike traverses through strong delimiter boundary positions',
  )

  await pressTimes(page, 'ArrowRight', 4)
  assert(
    (await page.locator('[data-testid=token-spike-position]').textContent()) === '14' &&
      (await page.locator('[data-testid=token-spike-active]').textContent()) === 'p0-c2' &&
      (await page.locator('[data-testid=token-spike-editor] .md-syntax-node.md-syntax-active').count()) === 5,
    'token spike enters link metadata positions and expands five link syntax nodes',
  )

  await pressTimes(page, 'ArrowRight', 11)
  assert(
    (await page.locator('[data-testid=token-spike-position]').textContent()) === '25' &&
      (await page.locator('[data-testid=token-spike-active]').textContent()) === 'p0-c3' &&
      (await page.locator('[data-testid=token-spike-editor] .md-syntax-node.md-syntax-active').count()) === 2,
    'token spike enters inline-code backtick positions and expands two syntax nodes',
  )
  assert(
    (await page.locator('[data-testid=token-spike-serialized]').textContent()) === 'aa **bb** cc [x](u) and `code`',
    'token spike serializes exact source from syntax nodes without duplication',
  )

  await pressTimes(page, 'ArrowLeft', 40)
  await page.keyboard.type('X')
  await page.waitForTimeout(100)
  assert(
    (await page.locator('[data-testid=token-spike-serialized]').textContent()) === 'Xaa **bb** cc [x](u) and `code`',
    'token spike inserts plain text at token-aware caret start',
  )
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z')
  await page.waitForTimeout(100)
  assert(
    (await page.locator('[data-testid=token-spike-serialized]').textContent()) === 'aa **bb** cc [x](u) and `code`',
    'token spike undo restores exact initial source',
  )

  await pressTimes(page, 'ArrowRight', 4)
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(100)
  assert(
    (await page.locator('[data-testid=token-spike-serialized]').textContent()) === 'aa *bb** cc [x](u) and `code`' &&
      (await page.locator('[data-testid=token-spike-editor] .md-syntax-node').count()) === 9 &&
      (await page.locator('[data-testid=token-spike-editor] strong').count()) === 0 &&
      (await page.locator('[data-testid=token-spike-editor] em').count()) === 1,
    'token spike retokenizes partial delimiter deletion into the surviving emphasis structure',
  )
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z')
  await page.waitForTimeout(100)
  assert(
    (await page.locator('[data-testid=token-spike-serialized]').textContent()) === 'aa **bb** cc [x](u) and `code`' &&
      (await page.locator('[data-testid=token-spike-editor] .md-syntax-node').count()) === 11,
    'token spike undo restores a partially deleted delimiter',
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


async function pressTimes(page, key, count, delay = 30) {
  for (let index = 0; index < count; index += 1) {
    await page.keyboard.press(key)
    await page.waitForTimeout(delay)
  }
}

function readFixture(name) {
  return readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8')
}

async function loadFixtureInFreshPage(page, url, name, markdown) {
  await gotoHarnessPage(page, url, '.editor-column .ProseMirror')
  await page.waitForTimeout(500)
  await page.locator('input[type=file]').setInputFiles({
    name,
    mimeType: 'text/markdown',
    buffer: Buffer.from(markdown),
  })
  await page.waitForTimeout(1_000)
}

async function readSourceText(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.source-editor .cm-line'))
      .map((line) => line.textContent)
      .join('\n'),
  )
}

async function readInspectorText(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.inspector dl div'))
      .map((row) => row.textContent)
      .join(' | '),
  )
}

function assert(condition, message) {
  if (!condition) throw new Error(`smoke assertion failed: ${message}`)
  console.log(`smoke: ${message}`)
}
