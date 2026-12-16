// @vitest-environment jsdom
// Unit + DOM integration + export parity tests for image resize & captions
// (Issue #61, ADR 0012 §2.4, ADR 0013 §2.4).
import { describe, it, expect, beforeEach } from 'vitest'
import { EditorState, EditorSelection } from '@codemirror/state'
import { history, undo, redo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { sharedMarkdownExtensions } from './parserConfig'
import { docPathField, setDocPath } from './docState'
import { linkDefinitionsPlugin } from './linkRefs'
import { hybridModeView } from './hybridView'
import { computeHybridDecorations } from './hybrid'
import { blockField } from './blocks/field'
import { loadBlockHtmlRenderer } from './blocks/blockHtmlMatch'
import { clearBlockHtmlCache } from './blocks/blockHtmlRender'
import './blocks/blockHtml'
import { loadInlineHtmlRenderer } from './inlineHtml'
import { clearInlineHtmlCache } from './inlineHtmlRender'
import { fullyParsed } from './testSupport'
import {
  MIN_IMAGE_WIDTH_PX,
  computeImageResizeChange,
  findImageAt,
  formatOriginalMarkdownImg,
  formatResizedHtmlImg,
  parseStandaloneImgTag,
  closeActiveImageResizeMenu,
} from './imageResize'
import { renderHtml } from '../export/renderHtml'
import { runPipeline } from '../export/pipeline'
import { sanitizeForHtmlExport } from '../export/sanitize'
import { setLocale } from '../../i18n'

function makeState(doc: string, docPath = '/docs/note.md'): EditorState {
  let state = EditorState.create({
    doc,
    extensions: [
      docPathField,
      markdown({ extensions: sharedMarkdownExtensions }),
      linkDefinitionsPlugin,
    ],
  })
  state = state.update({ effects: setDocPath.of(docPath) }).state
  return fullyParsed(state)
}

function mountView(doc: string, opts: { readOnly?: boolean; docPath?: string } = {}): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(0),
      extensions: [
        history(),
        docPathField,
        markdown({ extensions: sharedMarkdownExtensions }),
        linkDefinitionsPlugin,
        blockField,
        hybridModeView(),
        ...(opts.readOnly ? [EditorState.readOnly.of(true)] : []),
      ],
    }),
    parent,
  })
  view.dispatch({ effects: setDocPath.of(opts.docPath ?? '/docs/note.md') })
  return view
}

beforeEach(async () => {
  document.body.innerHTML = ''
  closeActiveImageResizeMenu()
  clearBlockHtmlCache()
  clearInlineHtmlCache()
  setLocale('zh')
  await Promise.all([loadBlockHtmlRenderer(), loadInlineHtmlRenderer()])
})

describe('pure HTML <img> parsing and ADR 0013 §2.4 formatting', () => {
  it('parses standalone <img> tags and rejects multi-tag / missing-src snippets', () => {
    expect(
      parseStandaloneImgTag(
        '<img src="assets/a.png" alt="Diagram" title="Fig 1 &amp; 2" width="320">',
      ),
    ).toEqual({
      src: 'assets/a.png',
      alt: 'Diagram',
      title: 'Fig 1 & 2',
      width: '320',
    })

    expect(parseStandaloneImgTag("  <IMG src='pic.jpg' width='50%' />  ")).toEqual({
      src: 'pic.jpg',
      alt: '',
      title: null,
      width: '50%',
    })

    expect(parseStandaloneImgTag('<img alt="no src" width="100">')).toBeNull()
    expect(parseStandaloneImgTag('<img src="a.png"><img src="b.png">')).toBeNull()
    expect(parseStandaloneImgTag('<img src="a.png"> trailing')).toBeNull()
    expect(parseStandaloneImgTag('<div><img src="a.png"></div>')).toBeNull()
  })

  it('formats resized HTML <img> with width only (no height) and restores Markdown', () => {
    expect(
      formatResizedHtmlImg({ src: 'assets/a.png', alt: 'Arch', title: 'System "A"' }, '360'),
    ).toBe('<img src="assets/a.png" alt="Arch" title="System &quot;A&quot;" width="360">')

    expect(formatResizedHtmlImg({ src: 'assets/a.png', alt: '', title: null }, '50%')).toBe(
      '<img src="assets/a.png" width="50%">',
    )

    expect(
      formatOriginalMarkdownImg({ src: 'assets/a.png', alt: 'Arch', title: 'System "A"' }),
    ).toBe('![Arch](assets/a.png "System \\"A\\"")')

    expect(
      formatOriginalMarkdownImg({ src: 'assets/my photo (1).png', alt: 'a[1]', title: null }),
    ).toBe('![a\\[1\\]](<assets/my photo (1).png>)')
  })
})

describe('computeImageResizeChange (write-back unit tests)', () => {
  it('rewrites Markdown inline image to pixel and percent HTML <img>, clamping minimum width', () => {
    const doc = 'Intro\n\n![Arch](assets/a.png "System Overview")\n\nOutro'
    const state = makeState(doc)
    const imgPos = doc.indexOf('![Arch]')

    const pxChange = computeImageResizeChange(state, imgPos, { kind: 'px', width: 320.6 })
    expect(pxChange).toEqual({
      from: imgPos,
      to: imgPos + '![Arch](assets/a.png "System Overview")'.length,
      insert: '<img src="assets/a.png" alt="Arch" title="System Overview" width="321">',
    })

    const minChange = computeImageResizeChange(state, imgPos, { kind: 'px', width: 4 })
    expect(minChange?.insert).toContain(`width="${MIN_IMAGE_WIDTH_PX}"`)

    const pctChange = computeImageResizeChange(state, imgPos, { kind: 'percent', percent: 50 })
    expect(pctChange?.insert).toBe(
      '<img src="assets/a.png" alt="Arch" title="System Overview" width="50%">',
    )

    // Already Markdown -> selecting original size is a no-op (no phantom undo step).
    expect(computeImageResizeChange(state, imgPos, { kind: 'original' })).toBeNull()
  })

  it('rewrites reference images and space-path images cleanly', () => {
    const doc = '![Logo][id]\n\n[id]: <assets/my logo.png> "Brand Mark"\n'
    const state = makeState(doc)
    const change = computeImageResizeChange(state, 0, { kind: 'percent', percent: 25 })
    expect(change).toEqual({
      from: 0,
      to: '![Logo][id]'.length,
      insert: '<img src="assets/my logo.png" alt="Logo" title="Brand Mark" width="25%">',
    })
  })

  it('rewrites standalone HTML <img> width (stripping height) and restores original Markdown', () => {
    const doc =
      'Top\n\n<img src="assets/my img.png" alt="Cap" title="Fig 1" width="200" height="100">\n\nBot'
    const state = makeState(doc)
    const imgPos = doc.indexOf('<img')
    expect(findImageAt(state, imgPos)?.currentWidth).toBe('200')

    const toPct = computeImageResizeChange(state, imgPos, { kind: 'percent', percent: 50 })
    expect(toPct?.insert).toBe('<img src="assets/my img.png" alt="Cap" title="Fig 1" width="50%">')
    expect(toPct?.insert).not.toContain('height=')

    const toOriginal = computeImageResizeChange(state, imgPos, { kind: 'original' })
    expect(toOriginal?.insert).toBe('![Cap](<assets/my img.png> "Fig 1")')
  })

  it('rewrites inline HTML <img> inside a paragraph without disturbing surrounding text', () => {
    const doc = 'Before <img src="assets/icon.png" alt="ic" width="40"> after'
    const state = makeState(doc)
    const imgPos = doc.indexOf('<img')

    const to100 = computeImageResizeChange(state, imgPos, { kind: 'percent', percent: 100 })
    expect(to100).toEqual({
      from: imgPos,
      to: imgPos + '<img src="assets/icon.png" alt="ic" width="40">'.length,
      insert: '<img src="assets/icon.png" alt="ic" width="100%">',
    })

    const toOrig = computeImageResizeChange(state, imgPos, { kind: 'original' })
    expect(toOrig?.insert).toBe('![ic](assets/icon.png)')
  })
})

describe('standalone caption rules (ADR 0012 §2.4)', () => {
  it('marks standalone paragraph images vs inline images in hybrid decorations', () => {
    const doc = [
      'top',
      '',
      '![Solo](assets/a.png "Standalone Caption")',
      '',
      'Text before ![Inline](assets/b.png "Hover Only") text after',
      '',
      '![MultiLine](assets/c.png "Not Standalone")',
      'still same paragraph',
      '',
      '![RefSolo][r]',
      '',
      '[r]: assets/d.png "Ref Caption"',
    ].join('\n')
    const state = makeState(doc)
    const decos = computeHybridDecorations(state, [{ from: 0, to: doc.length }], {
      docPath: '/docs/note.md',
    })
    const imgs = decos.widgets.filter((w) => w.kind === 'image')
    expect(imgs).toHaveLength(4)

    expect(imgs[0].data.standalone).toBe(true)
    expect(imgs[0].data.title).toBe('Standalone Caption')

    expect(imgs[1].data.standalone).toBe(false)
    expect(imgs[1].data.title).toBe('Hover Only')

    expect(imgs[2].data.standalone).toBe(false)
    expect(imgs[2].data.title).toBe('Not Standalone')

    expect(imgs[3].data.standalone).toBe(true)
    expect(imgs[3].data.title).toBe('Ref Caption')
  })
})

describe('EditorView DOM integration: drag resize, context menu, captions, and single-step undo', () => {
  it('shows caption only for standalone titled images and supports drag-resize with single-step undo', () => {
    const doc = [
      'top',
      '',
      '![Arch](https://example.com/a.png "System Diagram")',
      '',
      'Inline ![Mini](https://example.com/b.png "Tooltip Only") text',
    ].join('\n')
    const view = mountView(doc)
    try {
      const captions = Array.from(view.dom.querySelectorAll('.wb-image-caption'))
      expect(captions).toHaveLength(1)
      expect(captions[0].textContent).toBe('System Diagram')

      // Inline image keeps native title hover tooltip without rendering a caption.
      const imgs = Array.from(view.dom.querySelectorAll('img.wb-image')) as HTMLImageElement[]
      expect(imgs).toHaveLength(2)
      expect(imgs[1].title).toBe('Tooltip Only')

      // Mock rendered width and drag the bottom-right handle by +80px.
      Object.defineProperty(imgs[0], 'getBoundingClientRect', {
        value: () => ({ width: 240, height: 120, top: 0, left: 0, right: 240, bottom: 120 }),
      })
      const handle = view.dom.querySelector('.wb-image-resize-handle') as HTMLElement
      expect(handle).not.toBeNull()

      handle.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 240 }),
      )
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 320 }))
      // Mid-drag: document has not been mutated yet (single undo step).
      expect(view.state.doc.toString()).toContain(
        '![Arch](https://example.com/a.png "System Diagram")',
      )
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 320 }))

      expect(view.state.doc.toString()).toContain(
        '<img src="https://example.com/a.png" alt="Arch" title="System Diagram" width="320">',
      )

      // Resized standalone <img> still displays its caption in BlockHtmlWidget!
      const afterCaptions = Array.from(view.dom.querySelectorAll('.wb-image-caption'))
      expect(afterCaptions).toHaveLength(1)
      expect(afterCaptions[0].textContent).toBe('System Diagram')

      // Single undo reverts back to the exact original Markdown image.
      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe(doc)

      // Redo restores the resized HTML <img>.
      expect(redo(view)).toBe(true)
      expect(view.state.doc.toString()).toContain('width="320"')
    } finally {
      view.destroy()
    }
  })

  it('right-click menu switches 50% -> 25% -> original size (Markdown) with single-step undo', () => {
    const doc = 'top\n\n![Photo](https://example.com/p.png "Sunset")\n\nend'
    const view = mountView(doc)
    try {
      const frame = view.dom.querySelector('.wb-image-frame') as HTMLElement
      expect(frame).not.toBeNull()

      // Right-click Markdown image -> pick 50%
      frame.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 140,
        }),
      )
      const menu1 = document.querySelector('.wb-image-menu')
      expect(menu1).not.toBeNull()
      const items1 = Array.from(
        menu1!.querySelectorAll('.wb-image-menu-item'),
      ) as HTMLButtonElement[]
      expect(items1.map((b) => b.textContent?.replace('✓', '').trim())).toEqual([
        '25%',
        '50%',
        '100%',
        '原始大小',
      ])
      items1[1].click() // 50%

      expect(view.state.doc.toString()).toContain(
        '<img src="https://example.com/p.png" alt="Photo" title="Sunset" width="50%">',
      )

      // Rendered BlockHtmlWidget applies width: 50% on frame & keeps caption.
      const htmlFrame = view.dom.querySelector('.wb-blockhtml .wb-image-frame') as HTMLElement
      expect(htmlFrame).not.toBeNull()
      expect(htmlFrame.style.width).toBe('50%')
      expect(view.dom.querySelector('.wb-blockhtml .wb-image-caption')?.textContent).toBe('Sunset')

      // Right-click resized HTML image -> pick 25%
      htmlFrame.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 140,
        }),
      )
      const items2 = Array.from(
        document.querySelectorAll('.wb-image-menu-item'),
      ) as HTMLButtonElement[]
      expect(items2[1].getAttribute('aria-checked')).toBe('true') // 50% is currently active
      items2[0].click() // 25%
      expect(view.state.doc.toString()).toContain('width="25%"')

      // Right-click again -> pick 原始大小 -> converts back to Markdown!
      const htmlFrame2 = view.dom.querySelector('.wb-blockhtml .wb-image-frame') as HTMLElement
      htmlFrame2.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 140,
        }),
      )
      const items3 = Array.from(
        document.querySelectorAll('.wb-image-menu-item'),
      ) as HTMLButtonElement[]
      items3[3].click() // 原始大小
      expect(view.state.doc.toString()).toBe(doc)

      // Single undo brings back width="25%".
      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toContain('width="25%"')
    } finally {
      view.destroy()
    }
  })

  it('hides resize controls and suppresses context menu when editor is readOnly', () => {
    const view = mountView('top\n\n![Pic](https://example.com/a.png "Cap")\n', { readOnly: true })
    try {
      const handle = view.dom.querySelector('.wb-image-resize-handle') as HTMLElement
      expect(handle.style.display).toBe('none')
      const frame = view.dom.querySelector('.wb-image-frame') as HTMLElement
      frame.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 50,
          clientY: 50,
        }),
      )
      expect(document.querySelector('.wb-image-menu')).toBeNull()
    } finally {
      view.destroy()
    }
  })
})

describe('HTML export parity for captions and resized images (ADR 0012 / 0013)', () => {
  it('exports standalone titled Markdown image as <figure><img ...><figcaption>', () => {
    const r = renderHtml('![Arch](assets/a.png "System Architecture")\n')
    expect(r.body).toBe(
      '<figure><img src="assets/a.png" alt="Arch" title="System Architecture" /><figcaption>System Architecture</figcaption></figure>\n',
    )
  })

  it('keeps inline titled image inside <p> without <figure>', () => {
    const r = renderHtml('See ![Arch](assets/a.png "Hover Tip") here.\n')
    expect(r.body).toBe(
      '<p>See <img src="assets/a.png" alt="Arch" title="Hover Tip" /> here.</p>\n',
    )
  })

  it('preserves resized pixel/percent width and standalone caption through full sanitized runPipeline', async () => {
    const md = [
      '<img src="assets/a.png" alt="Arch" title="Resized Caption" width="320">',
      '',
      '<img src="assets/b.png" alt="Half" width="50%">',
      '',
      '![Original](assets/c.png "Markdown Caption")',
    ].join('\n')

    const res = await runPipeline(md, 'html', {
      highlight: () => null,
      renderMath: (tex) => tex,
      docPath: '/docs/note.md',
      localImageUrl: (p) => `wbimg://localhost/${encodeURIComponent(p)}`,
      readLocalImage: async () => null,
      sanitizeBody: sanitizeForHtmlExport,
      renderMermaid: async () => ({ ok: false, error: 'unused' }),
    })

    const container = document.createElement('div')
    container.innerHTML = res.body
    const figures = Array.from(container.querySelectorAll('figure'))
    expect(figures).toHaveLength(2)

    const fig0Img = figures[0].querySelector('img')
    expect(fig0Img?.getAttribute('src')).toBe('assets/a.png')
    expect(fig0Img?.getAttribute('width')).toBe('320')
    expect(fig0Img?.getAttribute('height')).toBeNull()
    expect(figures[0].querySelector('figcaption')?.textContent).toBe('Resized Caption')

    const fig1Img = figures[1].querySelector('img')
    expect(fig1Img?.getAttribute('src')).toBe('assets/c.png')
    expect(figures[1].querySelector('figcaption')?.textContent).toBe('Markdown Caption')

    // Standalone <img> without title keeps width="50%" without <figure>.
    const allImgs = Array.from(container.querySelectorAll('img'))
    expect(allImgs).toHaveLength(3)
    const halfImg = allImgs.find((el) => el.getAttribute('src') === 'assets/b.png')
    expect(halfImg?.getAttribute('width')).toBe('50%')
    expect(halfImg?.closest('figure')).toBeNull()
  })
})
