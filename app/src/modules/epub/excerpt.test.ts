// @vitest-environment jsdom
// Unit & shell closed-loop integration tests for Issue #153 (ADR 0016 §2.3):
// EPUB excerpt formatting, Markdown escaping, cross-OS relative path resolution,
// special-character round-trip with `parseMarkdownLinkTarget`, single-undoable
// insertion into last focused Markdown card (including shelf restore & empty
// guidance), and `CardManager.openLink` authorization + CFI jump & flash.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { undo } from '@codemirror/commands'
import type { EpubBookMeta, EpubChapterContent, Platform } from '../../platform/types'
import { browserPlatform } from '../../platform/browser'
import { parseMarkdownLinkTarget } from '../markdown/links'
import { CardManager } from '../../shell/cardManager'
import { registerModule, resetModulesForTests } from '../../shell/modules'
import { markdownModuleDefinition } from '../markdown/module'
import { epubModuleDefinition } from './module'
import { EpubCard } from './card'
import { MarkdownCard } from '../markdown/card'
import { buildEpubLocationFragment, encodeEpubCfiParam, formatEpubExcerpt } from './excerpt'

const cardsToDispose: Array<{ dispose(): void }> = []

afterEach(() => {
  while (cardsToDispose.length > 0) {
    cardsToDispose.pop()!.dispose()
  }
  resetModulesForTests()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function extractLinkDest(excerptMarkdown: string): string {
  const m = /—— \[(?:\\.|[^\]])+\]\((<[^>\n]+>|[^)\n]+)\)/m.exec(excerptMarkdown)
  if (!m) throw new Error(`No attribution link found in:\n${excerptMarkdown}`)
  return m[1]
}

describe('EPUB excerpt formatting & round-trip with parseMarkdownLinkTarget (Issue #153)', () => {
  it('escapes Markdown-special characters, normalizes selective NFKC, and formats chapter label + fallback', () => {
    const cfi = 'epubcfi(/6/6!/4/4,/1:0,/1:18)'
    const res = formatEpubExcerpt({
      text: '# Heading\n*bold* _italic_ `code` [link] ﬂow \u2F00，中文。',
      epubPath: '/ws/books/guide.epub',
      spineIndex: 2,
      chapterTitle: '第三章 [架构] 设计',
      cfi,
      targetMarkdownPath: '/ws/notes/reading.md',
      chapterFallback: (n) => `第 ${n} 章`,
      linkLabel: (file, chapter) => `${file}，${chapter}`,
    })

    expect(res.usedAbsolutePath).toBe(false)
    expect(res.markdown).toContain(
      '> \\# Heading \\*bold\\* \\_italic\\_ \\`code\\` \\[link\\] flow 一，中文。',
    )
    expect(res.markdown).toContain('—— [guide.epub，第三章 \\[架构\\] 设计]')
    const dest = extractLinkDest(res.markdown)
    expect(dest).toBe(`../books/guide.epub#spine=2&cfi=${encodeEpubCfiParam(cfi)}`)
    // Parens inside CFI are percent-encoded so plain paths need no `<...>`.
    expect(dest.startsWith('<')).toBe(false)

    // Blank chapterTitle falls back to 1-based chapterFallback.
    const fallbackRes = formatEpubExcerpt({
      text: 'Plain excerpt',
      epubPath: '/ws/books/guide.epub',
      spineIndex: 2,
      chapterTitle: '   ',
      cfi: null,
      targetMarkdownPath: '/ws/books/notes.md',
      chapterFallback: (n) => `Chapter ${n}`,
      linkLabel: (file, chapter) => `${file}, ${chapter}`,
    })
    expect(fallbackRes.markdown).toContain('—— [guide.epub, Chapter 3](guide.epub#spine=2)')
    expect(buildEpubLocationFragment(2)).toBe('spine=2')
  })

  it('round-trips paths with spaces, CJK, parentheses, #, and % across macOS and Windows/UNC', async () => {
    const cfi = 'epubcfi(/6/8!/4/6/2,/1:4,/1:26)'

    // macOS: nested CJK + spaces + parens + # + %
    const macEpub = '/Users/alice/书库/分布式 (2026) #1 50%.epub'
    const macMd = '/Users/alice/笔记/专题/notes.md'
    const macExcerpt = formatEpubExcerpt({
      text: '共识算法核心不变量',
      epubPath: macEpub,
      spineIndex: 3,
      chapterTitle: '第四章 容错',
      cfi,
      targetMarkdownPath: macMd,
      chapterFallback: (n) => `第 ${n} 章`,
      linkLabel: (file, chapter) => `${file}，${chapter}`,
      os: 'mac',
    })
    expect(macExcerpt.usedAbsolutePath).toBe(false)
    const macDest = extractLinkDest(macExcerpt.markdown)
    expect(macDest.startsWith('<')).toBe(true)
    expect(macDest.endsWith('>')).toBe(true)
    const macParsed = await parseMarkdownLinkTarget(macDest, macMd, 'mac')
    expect(macParsed).toEqual({
      kind: 'epub',
      path: macEpub,
      spineIndex: 3,
      cfi,
    })

    // Untitled Markdown document -> falls back to absolute path with usedAbsolutePath: true
    const untitledExcerpt = formatEpubExcerpt({
      text: 'Untitled note excerpt',
      epubPath: macEpub,
      spineIndex: 3,
      chapterTitle: '第四章 容错',
      cfi,
      targetMarkdownPath: null,
      chapterFallback: (n) => `第 ${n} 章`,
      linkLabel: (file, chapter) => `${file}，${chapter}`,
      os: 'mac',
    })
    expect(untitledExcerpt.usedAbsolutePath).toBe(true)
    const untitledParsed = await parseMarkdownLinkTarget(
      extractLinkDest(untitledExcerpt.markdown),
      null,
      'mac',
    )
    expect(untitledParsed).toEqual({
      kind: 'epub',
      path: macEpub,
      spineIndex: 3,
      cfi,
    })

    // Windows same drive -> relative POSIX path
    const winEpub = 'C:\\Users\\Alice\\Books\\My Book (v2) #1.epub'
    const winMd = 'C:\\Users\\Alice\\Notes\\study.md'
    const winRel = formatEpubExcerpt({
      text: 'Windows excerpt',
      epubPath: winEpub,
      spineIndex: 1,
      chapterTitle: 'Ch 2',
      cfi,
      targetMarkdownPath: winMd,
      chapterFallback: (n) => `Chapter ${n}`,
      linkLabel: (file, chapter) => `${file}, ${chapter}`,
      os: 'windows',
    })
    expect(winRel.usedAbsolutePath).toBe(false)
    expect(
      await parseMarkdownLinkTarget(extractLinkDest(winRel.markdown), winMd, 'windows'),
    ).toEqual({
      kind: 'epub',
      path: 'C:/Users/Alice/Books/My Book (v2) #1.epub',
      spineIndex: 1,
      cfi,
    })

    // Windows cross-drive -> absolute path
    const winCross = formatEpubExcerpt({
      text: 'Cross drive',
      epubPath: 'D:\\Library\\book.epub',
      spineIndex: 0,
      chapterTitle: 'Intro',
      cfi,
      targetMarkdownPath: winMd,
      chapterFallback: (n) => `Chapter ${n}`,
      linkLabel: (file, chapter) => `${file}, ${chapter}`,
      os: 'windows',
    })
    expect(winCross.usedAbsolutePath).toBe(true)
    expect(
      await parseMarkdownLinkTarget(extractLinkDest(winCross.markdown), winMd, 'windows'),
    ).toEqual({
      kind: 'epub',
      path: 'D:/Library/book.epub',
      spineIndex: 0,
      cfi,
    })

    // Windows UNC same share -> relative POSIX path
    const uncEpub = '\\\\fileserver\\docs\\Books\\分布式 (1).epub'
    const uncMd = '\\\\fileserver\\docs\\Notes\\index.md'
    const uncRel = formatEpubExcerpt({
      text: 'UNC excerpt',
      epubPath: uncEpub,
      spineIndex: 2,
      chapterTitle: 'Ch 3',
      cfi,
      targetMarkdownPath: uncMd,
      chapterFallback: (n) => `Chapter ${n}`,
      linkLabel: (file, chapter) => `${file}, ${chapter}`,
      os: 'windows',
    })
    expect(uncRel.usedAbsolutePath).toBe(false)
    expect(
      await parseMarkdownLinkTarget(extractLinkDest(uncRel.markdown), uncMd, 'windows'),
    ).toEqual({
      kind: 'epub',
      path: '//fileserver/docs/Books/分布式 (1).epub',
      spineIndex: 2,
      cfi,
    })
  })
})

const TEST_EPUB_PATH = '/ws/books/system-design.epub'
const TEST_MD_PATH = '/ws/notes/study.md'

const SAMPLE_META: EpubBookMeta = {
  path: TEST_EPUB_PATH,
  title: 'System Design Notes',
  authors: ['Pica Author'],
  language: 'zh-CN',
  identifier: 'urn:uuid:excerpt-test-153',
  coverHref: null,
  spine: [
    {
      spineIndex: 0,
      idref: 'c0',
      href: 'OEBPS/ch0.xhtml',
      mediaType: 'application/xhtml+xml',
      title: '第一章 引言',
    },
    {
      spineIndex: 1,
      idref: 'c1',
      href: 'OEBPS/ch1.xhtml',
      mediaType: 'application/xhtml+xml',
      title: '第二章 共识算法',
    },
  ],
  toc: [],
}

const SAMPLE_CHAPTERS: Record<number, EpubChapterContent> = {
  0: {
    spineIndex: 0,
    href: 'OEBPS/ch0.xhtml',
    mediaType: 'application/xhtml+xml',
    xhtml: '<html><body><h1>第一章 引言</h1><p>分布式系统基础。</p></body></html>',
  },
  1: {
    spineIndex: 1,
    href: 'OEBPS/ch1.xhtml',
    mediaType: 'application/xhtml+xml',
    xhtml:
      '<html><body><h1>第二章 共识算法</h1><p id="raft-p">Raft 状态机复制保证多数派日志一致性。</p></body></html>',
  },
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve()
  }
}

function attachJsdomSrcdocHydrator(card: EpubCard): void {
  const host = document.createElement('div')
  document.body.appendChild(host)
  card.mount(host)
  const stageEl = host.querySelector('.wb-epub-stage')
  if (stageEl) {
    const origAppend = stageEl.appendChild.bind(stageEl)
    stageEl.appendChild = (<T extends Node>(node: T): T => {
      const res = origAppend(node)
      if (node instanceof HTMLElement) {
        for (const iframe of Array.from(
          node.querySelectorAll<HTMLIFrameElement>('iframe.wb-epub-frame'),
        )) {
          if (iframe.dataset.testHydrated === '1') continue
          iframe.dataset.testHydrated = '1'
          const doc = iframe.contentDocument
          if (doc && iframe.srcdoc) {
            doc.open()
            doc.write(iframe.srcdoc)
            doc.close()
          }
          iframe.dispatchEvent(new Event('load'))
        }
      }
      return res
    }) as typeof stageEl.appendChild
  }
}

function makeShellPlatform(grantedPaths: Set<string>): Platform {
  return {
    ...browserPlatform,
    canonicalizePath: vi.fn(async (p: string) => p),
    readTextFile: vi.fn(async (p: string) => (p === TEST_MD_PATH ? '# 笔记\n\n' : '')),
    isPathGranted: vi.fn(async (p: string) => grantedPaths.has(p)),
    epubOpen: vi.fn(async () => SAMPLE_META),
    epubReadChapter: vi.fn(async (_p: string, idx: number) => {
      const ch = SAMPLE_CHAPTERS[idx]
      if (!ch) throw new Error(`missing chapter ${idx}`)
      return ch
    }),
    epubAssetUrl: vi.fn(
      (epubPath: string, entryPath: string) =>
        `wbepub://localhost/${encodeURIComponent(epubPath)}/${encodeURIComponent(entryPath)}`,
    ),
    metadataResolveDocument: vi.fn(async () => ({ id: 'epub-doc-153', possiblyOutdated: false })),
    metadataReadingStateGet: vi.fn(async () => null),
    metadataReadingStateSet: vi.fn(async () => {}),
    metadataEpubAnnotationsList: vi.fn(async () => []),
    onMetadataDocumentUpdated: vi.fn(() => () => {}),
  }
}

describe('Shell closed-loop integration: EPUB excerpt -> Markdown -> Cmd+click jump (Issue #153)', () => {
  it('inserts EPUB excerpt into last focused Markdown card (including shelf restore), enforces grants, and jumps + flashes CFI target', async () => {
    const granted = new Set<string>([TEST_MD_PATH, TEST_EPUB_PATH])
    const platform = makeShellPlatform(granted)
    const notify = vi.fn()
    resetModulesForTests()
    registerModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })
    registerModule({
      id: 'epub',
      fileExtensions: ['epub'],
      definition: epubModuleDefinition(),
    })

    const manager = new CardManager({
      platform,
      notify,
    })

    // 1. Open EPUB first without any Markdown card -> clicking Excerpt notifies warning.
    const epubCard = (await manager.open(TEST_EPUB_PATH)) as EpubCard
    cardsToDispose.push(epubCard)
    attachJsdomSrcdocHydrator(epubCard)
    await flushMicrotasks(12)

    epubCard.goToChapter(1)
    await flushMicrotasks(10)

    const ch1Doc = epubCard.getActiveChapter()!.doc
    const pText = ch1Doc.querySelector('#raft-p')!.firstChild as Text
    const selRange = ch1Doc.createRange()
    selRange.setStart(pText, 0)
    selRange.setEnd(pText, 10) // "Raft 状态机复制"
    const fakeSel = {
      isCollapsed: false,
      rangeCount: 1,
      getRangeAt: () => selRange,
      toString: () => selRange.toString(),
      removeAllRanges: vi.fn(),
    } as unknown as Selection
    vi.spyOn(ch1Doc.defaultView!, 'getSelection').mockReturnValue(fakeSel)
    selRange.getBoundingClientRect = () =>
      ({ left: 40, top: 60, right: 180, bottom: 80, width: 140, height: 20 }) as DOMRect

    ch1Doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    const excerptBtn1 = document.querySelector<HTMLButtonElement>(
      '.wb-epub-selbar [data-action="excerpt"]',
    )
    expect(excerptBtn1).not.toBeNull()
    excerptBtn1!.click()
    expect(notify).toHaveBeenCalledWith('warning', expect.any(String))

    // 2. Open a Markdown card, stash it to shelf, re-focus EPUB, then click Excerpt -> restores MD card and inserts!
    const mdCard = (await manager.open(TEST_MD_PATH)) as MarkdownCard
    cardsToDispose.push(mdCard)
    const mdHost = document.createElement('div')
    document.body.appendChild(mdHost)
    mdCard.mount(mdHost)
    await manager.collapse(mdCard)
    expect(manager.shelf.includes(manager.cardId(mdCard))).toBe(true)

    manager.focusCard(epubCard)
    ch1Doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    const excerptBtn2 = document.querySelector<HTMLButtonElement>(
      '.wb-epub-selbar [data-action="excerpt"]',
    )!
    excerptBtn2.click()
    await flushMicrotasks()

    // Markdown card was automatically restored from shelf and focused, with the formatted blockquote inserted.
    expect(manager.focused).toBe(mdCard)
    const mdText = mdCard.view.state.doc.toString()
    expect(mdText).toContain('> Raft 状态机复制')
    expect(mdText).toMatch(
      /—— \[system-design\.epub[,，]\s*第二章 共识算法\]\(\.\.\/books\/system-design\.epub#spine=1&cfi=/,
    )

    // Single-step undo reverts the entire excerpt insertion cleanly.
    expect(undo(mdCard.view)).toBe(true)
    expect(mdCard.view.state.doc.toString()).toBe('# 笔记\n\n')

    // 3. Parse the inserted attribution link and jump back via CardManager.openLink!
    const dest = extractLinkDest(mdText)
    const parsed = await parseMarkdownLinkTarget(dest, TEST_MD_PATH, 'mac')
    expect(parsed.kind).toBe('epub')
    if (parsed.kind !== 'epub') throw new Error('expected epub target')
    expect(parsed.path).toBe(TEST_EPUB_PATH)
    expect(parsed.spineIndex).toBe(1)
    expect(parsed.cfi).toBeTruthy()

    // Move EPUB back to chapter 0 first so openLink genuinely switches chapters.
    epubCard.goToChapter(0)
    await flushMicrotasks(8)
    expect(epubCard.getCurrentSpineIndex()).toBe(0)

    // Unauthorized path must be blocked and never opened.
    notify.mockClear()
    await manager.openLink({
      path: '/secret/ungranted.epub',
      spineIndex: 1,
      cfi: parsed.cfi,
    })
    expect(notify).toHaveBeenCalledWith('error', expect.any(String))
    expect(epubCard.getCurrentSpineIndex()).toBe(0)

    // Authorized link jumps to chapter 1 and flashes target paragraph!
    const scrollSpy = vi.fn()
    await manager.openLink({
      path: parsed.path,
      spineIndex: parsed.spineIndex,
      cfi: parsed.cfi,
    })
    await flushMicrotasks(10)
    expect(manager.focused).toBe(epubCard)
    expect(epubCard.getCurrentSpineIndex()).toBe(1)
    const jumpedDoc = epubCard.getActiveChapter()!.doc
    const targetP = jumpedDoc.querySelector('#raft-p')!
    expect(targetP.classList.contains('wb-epub-jump-flash')).toBe(true)

    // Invalid CFI falls back cleanly to chapter top without throwing.
    targetP.scrollIntoView = scrollSpy
    epubCard.locate({ spineIndex: 1, cfi: 'epubcfi(/6/4!/4/999/1:0)' })
    await flushMicrotasks(4)
    expect(epubCard.getCurrentSpineIndex()).toBe(1)
    expect(scrollSpy).not.toHaveBeenCalled()
  })

  it('cold-opens an unopened EPUB from Markdown excerpt link to spine=0 and renders immediately without flipping pages (#202)', async () => {
    const granted = new Set<string>([TEST_MD_PATH, TEST_EPUB_PATH])
    const platform = makeShellPlatform(granted)
    const notify = vi.fn()
    resetModulesForTests()
    registerModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })
    registerModule({
      id: 'epub',
      fileExtensions: ['epub'],
      definition: epubModuleDefinition(),
    })
    const manager = new CardManager({ platform, notify })

    // Only Markdown card is open; target EPUB is NOT open yet.
    const mdCard = (await manager.open(TEST_MD_PATH)) as MarkdownCard
    cardsToDispose.push(mdCard)

    const dest =
      '../books/system-design.epub#spine=0&cfi=epubcfi(%2F6%2F2!%2F4%2F4%2C%2F1%3A0%2C%2F1%3A6)'
    const parsed = await parseMarkdownLinkTarget(dest, TEST_MD_PATH, 'mac')
    expect(parsed.kind).toBe('epub')
    if (parsed.kind !== 'epub') throw new Error('expected epub target')
    expect(parsed.spineIndex).toBe(0)
    expect(parsed.cfi).toBe('epubcfi(/6/2!/4/4,/1:0,/1:6)')

    await manager.openLink({
      path: parsed.path,
      spineIndex: parsed.spineIndex,
      cfi: parsed.cfi,
    })

    const epubCard = manager.cards.find((c): c is EpubCard => c.kind === 'epub')
    expect(epubCard).toBeDefined()
    cardsToDispose.push(epubCard!)

    // Mirror Stage adopting the card's persistent host into the visible DOM
    // WITHOUT calling `card.mount()` a second time.
    const host = manager.hostFor(epubCard!)!
    document.body.appendChild(host)
    const stageEl = host.querySelector('.wb-epub-stage')
    if (stageEl) {
      const origAppend = stageEl.appendChild.bind(stageEl)
      stageEl.appendChild = (<T extends Node>(node: T): T => {
        const res = origAppend(node)
        if (node instanceof HTMLElement) {
          for (const iframe of Array.from(
            node.querySelectorAll<HTMLIFrameElement>('iframe.wb-epub-frame'),
          )) {
            if (iframe.dataset.testHydrated === '1') continue
            iframe.dataset.testHydrated = '1'
            const doc = iframe.contentDocument
            if (doc && iframe.srcdoc) {
              doc.open()
              doc.write(iframe.srcdoc)
              doc.close()
            }
            iframe.dispatchEvent(new Event('load'))
          }
        }
        return res
      }) as typeof stageEl.appendChild
    }
    await flushMicrotasks(12)

    expect(manager.focused).toBe(epubCard)
    expect(epubCard!.getCurrentSpineIndex()).toBe(0)
    expect(epubCard!.mountedSpineIndices()).toContain(0)
    const slot0 = host.querySelector<HTMLElement>('.wb-epub-chapter-slot[data-spine-index="0"]')
    expect(slot0?.classList.contains('is-active')).toBe(true)
    expect(host.querySelector<HTMLElement>('.wb-epub-status')?.hidden).toBe(true)

    const active = epubCard!.getActiveChapter()
    expect(active).not.toBeNull()
    expect(active!.doc.body.textContent).toContain('分布式系统基础')
    expect(active!.doc.querySelector('p')?.classList.contains('wb-epub-jump-flash')).toBe(true)
  })
})
