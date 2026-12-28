// @vitest-environment jsdom
// Unit & integration tests for Issue #149: EpubCard, ±1 chapter virtualization,
// nested TOC structure() + locate(), 4-theme sync, font scale bounds & commands,
// cross-chapter in-book find (⌘F/⌘G/⇧⌘G), ADR 0005 reading_state persistence,
// suspend()/resume() hibernation, and missing/corrupt/DRM error handling.
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { CardContext } from '../../shell/types'
import type {
  AnnotationAnchorV2,
  AnnotationRecord,
  EpubBookMeta,
  EpubChapterContent,
  Platform,
} from '../../platform/types'
import { browserPlatform } from '../../platform/browser'
import { EpubCard, EPUB_MAX_FONT_SCALE, EPUB_MIN_FONT_SCALE } from './card'
import { epubModuleDefinition } from './module'
import { epubCommands } from './commands'
import { __setSettingsForTest, getSettings } from '../../settings/store'

const activeCards: EpubCard[] = []

afterEach(() => {
  vi.useRealTimers()
  while (activeCards.length > 0) {
    activeCards.pop()!.dispose()
  }
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-palette')
  document.documentElement.removeAttribute('data-epub-tone')
  document.documentElement.style.cssText = ''
  __setSettingsForTest({})
  vi.restoreAllMocks()
})

const SAMPLE_META: EpubBookMeta = {
  path: '/books/guide.epub',
  title: 'Distributed Systems Guide',
  authors: ['Ada Lovelace'],
  language: 'zh-CN',
  identifier: 'urn:uuid:guide-149',
  coverHref: 'OEBPS/images/cover.png',
  spine: [
    {
      spineIndex: 0,
      idref: 'c0',
      href: 'OEBPS/text/ch0.xhtml',
      mediaType: 'application/xhtml+xml',
      title: '第一章 引言',
    },
    {
      spineIndex: 1,
      idref: 'c1',
      href: 'OEBPS/text/ch1.xhtml',
      mediaType: 'application/xhtml+xml',
      title: '第二章 一致性',
    },
    {
      spineIndex: 2,
      idref: 'c2',
      href: 'OEBPS/text/ch2.xhtml',
      mediaType: 'application/xhtml+xml',
      title: '第三章 共识算法',
    },
    {
      spineIndex: 3,
      idref: 'c3',
      href: 'OEBPS/text/ch3.xhtml',
      mediaType: 'application/xhtml+xml',
      title: '第四章 容错实践',
    },
  ],
  toc: [
    {
      title: '第一章 引言',
      href: 'OEBPS/text/ch0.xhtml',
      spineIndex: 0,
      fragment: null,
      children: [
        {
          title: '1.1 背景',
          href: 'OEBPS/text/ch0.xhtml',
          spineIndex: 0,
          fragment: 'sec-bg',
          children: [],
        },
      ],
    },
    {
      title: '第二章 一致性',
      href: 'OEBPS/text/ch1.xhtml',
      spineIndex: 1,
      fragment: null,
      children: [],
    },
    {
      title: '第三章 共识算法',
      href: 'OEBPS/text/ch2.xhtml',
      spineIndex: 2,
      fragment: null,
      children: [],
    },
    {
      title: '第四章 容错实践',
      href: 'OEBPS/text/ch3.xhtml',
      spineIndex: 3,
      fragment: null,
      children: [],
    },
  ],
}

const SAMPLE_CHAPTERS: Record<number, EpubChapterContent> = {
  0: {
    spineIndex: 0,
    href: 'OEBPS/text/ch0.xhtml',
    mediaType: 'application/xhtml+xml',
    xhtml:
      '<html><body><h1 id="sec-bg">第一章 引言</h1><p>共识系统基础介绍，Alpha 关键词。</p><a id="to-ch2" href="ch2.xhtml#raft">跳到共识</a><a id="ext" href="https://example.org">外部链接</a></body></html>',
  },
  1: {
    spineIndex: 1,
    href: 'OEBPS/text/ch1.xhtml',
    mediaType: 'application/xhtml+xml',
    xhtml: '<html><body><h1>第二章 一致性</h1><p>线性一致性与顺序一致性。</p></body></html>',
  },
  2: {
    spineIndex: 2,
    href: 'OEBPS/text/ch2.xhtml',
    mediaType: 'application/xhtml+xml',
    xhtml:
      '<html><body><h1 id="raft">第三章 共识算法</h1><p>Raft 与 Paxos，Alpha 关键词再次出现。</p></body></html>',
  },
  3: {
    spineIndex: 3,
    href: 'OEBPS/text/ch3.xhtml',
    mediaType: 'application/xhtml+xml',
    xhtml: '<html><body><h1>第四章 容错实践</h1><p>故障恢复与持久化。</p></body></html>',
  },
}

function hydrateMountedIframes(root: HTMLElement): void {
  for (const iframe of Array.from(
    root.querySelectorAll<HTMLIFrameElement>('iframe.wb-epub-frame'),
  )) {
    if (iframe.dataset.testHydrated === '1') continue
    iframe.dataset.testHydrated = '1'
    const doc = iframe.contentDocument
    if (!doc) continue
    doc.open()
    doc.write(iframe.srcdoc)
    doc.close()
    iframe.dispatchEvent(new Event('load'))
  }
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve()
  }
}

function makeMockPlatform(overrides: Partial<Platform> = {}): {
  platform: Platform
  savedStates: Array<{ docId: string; state: unknown }>
  emitMetaUpdate: (ev: {
    id: string
    previousId: string | null
    path: string
    possiblyOutdated: boolean
  }) => void
} {
  const savedStates: Array<{ docId: string; state: unknown }> = []
  let metaUpdateCb:
    | ((ev: {
        id: string
        previousId: string | null
        path: string
        possiblyOutdated: boolean
      }) => void)
    | null = null
  const platform: Platform = {
    ...browserPlatform,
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
    metadataResolveDocument: vi.fn(async () => ({ id: 'epub-doc-1', possiblyOutdated: false })),
    onMetadataDocumentUpdated: vi.fn((cb) => {
      metaUpdateCb = cb
      return () => {
        metaUpdateCb = null
      }
    }),
    metadataReadingStateGet: vi.fn(async () => null),
    metadataReadingStateSet: vi.fn(async (docId: string, state: unknown) => {
      savedStates.push({ docId, state })
    }),
    openExternalUrl: vi.fn(async () => {}),
    ...overrides,
  }
  return {
    platform,
    savedStates,
    emitMetaUpdate: (ev) => metaUpdateCb?.(ev),
  }
}

function mountCard(
  platform: Platform,
  path = SAMPLE_META.path,
): {
  card: EpubCard
  host: HTMLDivElement
  bottomBar: HTMLDivElement
} {
  const host = document.createElement('div')
  host.className = 'wb-card focused'
  const bottomBar = document.createElement('div')
  document.body.append(host, bottomBar)
  const ctx: CardContext = {
    platform,
    notify: vi.fn(),
  }
  const card = new EpubCard(ctx, { path })
  activeCards.push(card)
  card.mount(host)
  // jsdom does not parse iframe.srcdoc natively and fires `load` on empty about:blank.
  // Mirror real WKWebView/browser behavior by hydrating srcdoc immediately on attach.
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
  card.mountBottomBar(bottomBar)
  return { card, host, bottomBar }
}

describe('EpubCard lifecycle, ±1 virtualization & navigation (Issue #149)', () => {
  it('mounts only current chapter ±1 window and evicts off-window iframes when turning chapters', async () => {
    const { platform } = makeMockPlatform()
    const { card, host, bottomBar } = mountCard(platform)
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()

    expect(card.title()).toBe('Distributed Systems Guide')
    // At spine 0 -> mounts [0, 1] only
    expect(card.mountedSpineIndices()).toEqual([0, 1])
    expect(bottomBar.textContent).toContain('第一章 引言')
    expect(bottomBar.textContent).toContain('1 / 4')

    // Jump to spine 2 -> mounts [1, 2, 3] and evicts 0!
    card.goToChapter(2)
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()

    expect(card.mountedSpineIndices()).toEqual([1, 2, 3])
    expect(host.querySelector('[data-spine-index="0"]')).toBeNull()
    expect(bottomBar.textContent).toContain('第三章 共识算法')
    expect(bottomBar.textContent).toContain('3 / 4')

    // Jump to spine 3 -> mounts [2, 3] and evicts 1!
    card.nextChapter()
    await flushMicrotasks()
    expect(card.mountedSpineIndices()).toEqual([2, 3])
    expect(host.querySelector('[data-spine-index="1"]')).toBeNull()
  })

  it('builds nested TOC structure() and locates chapters + fragments, and intercepts internal/external links', async () => {
    const { platform } = makeMockPlatform()
    const { card, host } = mountCard(platform)
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()

    const toc = card.structure()
    expect(toc).toHaveLength(4)
    expect(toc[0].title).toBe('第一章 引言')
    expect(toc[0].children?.[0]).toEqual({
      title: '1.1 背景',
      spineIndex: 0,
      fragment: 'sec-bg',
    })

    // Click cross-chapter internal link in ch0 -> navigates to spine 2
    const active = card.getActiveChapter()!
    expect(active.spineIndex).toBe(0)
    const internalLink = active.doc.querySelector<HTMLAnchorElement>('#to-ch2')!
    internalLink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await flushMicrotasks()
    expect(card.getCurrentSpineIndex()).toBe(2)

    // Locate back to spine 0 and click external link -> calls platform.openExternalUrl
    card.locate({ spineIndex: 0, fragment: 'sec-bg' })
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()
    const ch0Doc = card.getActiveChapter()!.doc
    const extLink = ch0Doc.querySelector<HTMLAnchorElement>('#ext')!
    extLink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(platform.openExternalUrl).toHaveBeenCalledWith('https://example.org')
  })

  it('syncs theme variables live into mounted iframes and clamps font scale commands', async () => {
    const { platform } = makeMockPlatform()
    const { card, host, bottomBar } = mountCard(platform)
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()

    // Clamp zoom bounds via ADR 0002 command descriptors
    const { commands } = epubCommands()
    const zoomIn = commands.find((c) => c.id === 'epub.zoomIn')!
    const zoomOut = commands.find((c) => c.id === 'epub.zoomOut')!
    const zoomReset = commands.find((c) => c.id === 'epub.zoomReset')!
    const nextCh = commands.find((c) => c.id === 'epub.nextChapter')!

    for (let i = 0; i < 15; i++) zoomIn.run({ editor: null, card })
    expect(card.getFontScale()).toBe(EPUB_MAX_FONT_SCALE)
    expect(bottomBar.textContent).toContain('180%')

    for (let i = 0; i < 20; i++) zoomOut.run({ editor: null, card })
    expect(card.getFontScale()).toBe(EPUB_MIN_FONT_SCALE)
    expect(bottomBar.textContent).toContain('80%')

    zoomReset.run({ editor: null, card })
    expect(card.getFontScale()).toBe(1.0)

    expect(nextCh.run({ editor: null, card })).toBe(true)
    expect(card.getCurrentSpineIndex()).toBe(1)

    // Theme attribute change triggers MutationObserver -> live-updates iframe style
    document.documentElement.style.setProperty('--epub-bg', '#121215')
    document.documentElement.setAttribute('data-theme', 'dark')
    await flushMicrotasks()
    const active = card.getActiveChapter()
    const themeCss = active?.doc.querySelector('style[data-pica-epub-theme]')?.textContent ?? ''
    expect(themeCss).toContain('--pica-epub-bg: #121215')
  })

  it('persists and restores ADR 0005 reading_state, handles metadata identity merge, and supports suspend/resume', async () => {
    const { platform, savedStates, emitMetaUpdate } = makeMockPlatform({
      metadataReadingStateGet: vi.fn(async () => ({
        v: 1,
        spineIndex: 2,
        cfi: 'epubcfi(/6/6!/4/2/1:0)',
        scrollFraction: 0.45,
        fontScale: 1.2,
      })),
    })

    const { card, host } = mountCard(platform)
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()

    expect(platform.metadataResolveDocument).toHaveBeenCalledWith(SAMPLE_META.path, 'epub')
    expect(card.getCurrentSpineIndex()).toBe(2)
    expect(card.getFontScale()).toBe(1.2)
    expect(card.getDocumentId()).toBe('epub-doc-1')

    // Background SHA-256 reconciliation updates documentId cleanly
    emitMetaUpdate({
      id: 'epub-doc-canonical',
      previousId: 'epub-doc-1',
      path: SAMPLE_META.path,
      possiblyOutdated: false,
    })
    expect(card.getDocumentId()).toBe('epub-doc-canonical')

    // Change chapter & flush -> persists under canonical documentId
    card.goToChapter(3)
    await card.flush()
    expect(savedStates.at(-1)).toEqual({
      docId: 'epub-doc-canonical',
      state: {
        v: 1,
        spineIndex: 3,
        cfi: null,
        scrollFraction: 0,
        fontScale: 1.2,
      },
    })

    // Suspend destroys all iframes; resume restores state & remounts window
    const suspended = card.suspend()
    expect(card.mountedSpineIndices()).toEqual([])
    expect(host.querySelectorAll('iframe')).toHaveLength(0)

    card.resume(suspended)
    await flushMicrotasks()
    expect(card.getCurrentSpineIndex()).toBe(3)
    expect(card.mountedSpineIndices()).toEqual([2, 3])
  })

  it('supports cross-chapter in-book find (⌘F/⌘G/⇧⌘G) with DOM highlights and clean clear', async () => {
    const { platform } = makeMockPlatform()
    const { card, host } = mountCard(platform)
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()

    expect(card.find.open()).toBe(true)
    const input = host.querySelector<HTMLInputElement>('.wb-epub-find-panel .wb-search-input')!
    input.value = 'Alpha'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks(12)

    const countEl = host.querySelector('.wb-epub-find-panel .wb-search-count')!
    expect(countEl.textContent).toBe('1 / 2')
    expect(card.getCurrentSpineIndex()).toBe(0)
    expect(
      card.getActiveChapter()!.doc.querySelectorAll('mark.pica-epub-find-hit.is-active'),
    ).toHaveLength(1)

    // Next match jumps across chapters to spine 2!
    expect(card.find.next()).toBe(true)
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()

    expect(card.getCurrentSpineIndex()).toBe(2)
    expect(countEl.textContent).toBe('2 / 2')
    expect(
      card.getActiveChapter()!.doc.querySelectorAll('mark.pica-epub-find-hit.is-active'),
    ).toHaveLength(1)

    // Previous match jumps back to spine 0
    expect(card.find.previous()).toBe(true)
    await flushMicrotasks()
    expect(card.getCurrentSpineIndex()).toBe(0)
    expect(countEl.textContent).toBe('1 / 2')

    // Close find removes highlights
    host.querySelector<HTMLButtonElement>('.wb-epub-find-panel .wb-search-close')!.click()
    expect(host.querySelector('.wb-epub-find-panel')).toBeNull()
    expect(card.getActiveChapter()!.doc.querySelectorAll('mark.pica-epub-find-hit')).toHaveLength(0)
  })

  it('forwards modifier shortcuts from iframe to host without hijacking native Mod-c copy', async () => {
    const { platform } = makeMockPlatform()
    const { card, host } = mountCard(platform)
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()

    const forwardedKeys: string[] = []
    host.addEventListener('keydown', (e) => {
      forwardedKeys.push(`${e.metaKey ? 'Meta-' : ''}${e.key}`)
      e.preventDefault()
    })

    const doc = card.getActiveChapter()!.doc
    // Native copy Mod-c must NOT be forwarded/hijacked
    const copyEv = new KeyboardEvent('keydown', {
      key: 'c',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    doc.dispatchEvent(copyEv)
    expect(forwardedKeys).toEqual([])
    expect(copyEv.defaultPrevented).toBe(false)

    // Mod-f MUST bubble up to host dispatcher and prevent default
    const findEv = new KeyboardEvent('keydown', {
      key: 'f',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    doc.dispatchEvent(findEv)
    expect(forwardedKeys).toEqual(['Meta-f'])
    expect(findEv.defaultPrevented).toBe(true)
  })

  it('handles missing file fast-fail on restore and renders in-card error for DRM/corrupt EPUBs', async () => {
    const def = epubModuleDefinition()
    const kind = def.cardKinds![0]

    // restore: true + missing file -> throws so restoreSession drops it
    const { platform: missingPlat } = makeMockPlatform({
      epubOpen: vi.fn(async () => {
        throw new Error('not found: /books/gone.epub')
      }),
    })
    await expect(
      kind.create(
        { platform: missingPlat, notify: vi.fn() },
        { path: '/books/gone.epub', restore: true },
      ),
    ).rejects.toThrow(/not found/)

    // DRM file -> creates card and shows explicit DRM error in-card
    const { platform: drmPlat } = makeMockPlatform({
      epubOpen: vi.fn(async () => {
        throw new Error('DRM-encrypted EPUB files are not supported')
      }),
    })
    const { host } = mountCard(drmPlat, '/books/drm.epub')
    await flushMicrotasks()
    const errEl = host.querySelector('.wb-epub-error')
    expect(errEl).not.toBeNull()
    expect(errEl?.textContent).toMatch(/DRM/)
  })

  it('locates target chapter with searchHighlight (global search jump) and saves scrollFraction on scroll', async () => {
    const { platform, savedStates } = makeMockPlatform()
    const { card, host } = mountCard(platform)
    await flushMicrotasks()

    // Global search jump contract (#151): locate({ spineIndex, searchHighlight })
    card.locate({ spineIndex: 2, searchHighlight: { query: 'Alpha' } })
    await flushMicrotasks(12)

    expect(card.getCurrentSpineIndex()).toBe(2)
    expect(
      card.getActiveChapter()!.doc.querySelectorAll('mark.pica-epub-find-hit.is-active'),
    ).toHaveLength(1)
    expect(host.querySelector('.wb-epub-find-panel .wb-search-count')?.textContent).toBe('2 / 2')

    // Simulate iframe scroll event -> persists normalized scrollFraction via flush()
    const doc = card.getActiveChapter()!.doc
    const el = doc.documentElement
    Object.defineProperty(el, 'scrollHeight', { value: 1200, configurable: true })
    Object.defineProperty(el, 'clientHeight', { value: 400, configurable: true })
    Object.defineProperty(el, 'scrollTop', { value: 400, configurable: true })
    doc.dispatchEvent(new Event('scroll'))
    await card.flush()

    const latest = savedStates[savedStates.length - 1]
    expect(latest.state).toMatchObject({ spineIndex: 2, scrollFraction: 0.5 })
  })

  it('creates multiple 4-color highlights & notes from iframe selection, edits/deletes via click popover, restores on reopen, and locates from sidebar (#150)', async () => {
    const stored: AnnotationRecord<AnnotationAnchorV2>[] = []
    let seq = 0
    const { platform } = makeMockPlatform({
      metadataEpubAnnotationsList: vi.fn(async () => [...stored]),
      metadataEpubAnnotationUpsert: vi.fn(async (input) => {
        const id = input.id ?? `epub-ann-${++seq}`
        const rec: AnnotationRecord<AnnotationAnchorV2> = {
          id,
          documentId: input.documentId,
          kind: input.kind,
          color: input.color,
          pageIndex: input.pageIndex,
          anchorJson: input.anchorJson,
          note: input.note,
          unlocated: input.unlocated ?? false,
          createdAt: seq * 10,
          updatedAt: seq * 10,
        }
        const idx = stored.findIndex((x) => x.id === id)
        if (idx >= 0) stored[idx] = rec
        else stored.push(rec)
        return rec
      }),
      metadataAnnotationDelete: vi.fn(async (id: string) => {
        const idx = stored.findIndex((x) => x.id === id)
        if (idx >= 0) stored.splice(idx, 1)
      }),
    })

    const { card, host } = mountCard(platform)
    const events: string[] = []
    card.onChange((ev) => events.push(ev.type))
    await flushMicrotasks()
    hydrateMountedIframes(host)
    await flushMicrotasks()

    const doc = card.getActiveChapter()!.doc
    const p = doc.querySelector('p')!
    const textNode = p.firstChild as Text

    const selectSubstring = (needle: string) => {
      const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT)
      const segs: Array<{ node: Text; start: number; end: number }> = []
      let full = ''
      let cur: Node | null
      while ((cur = walker.nextNode())) {
        const tn = cur as Text
        segs.push({ node: tn, start: full.length, end: full.length + tn.data.length })
        full += tn.data
      }
      const start = full.indexOf(needle)
      const end = start + needle.length
      const range = doc.createRange()
      for (const s of segs) {
        if (start >= s.start && start <= s.end) range.setStart(s.node, start - s.start)
        if (end >= s.start && end <= s.end) range.setEnd(s.node, end - s.start)
      }
      range.getBoundingClientRect = () =>
        ({
          left: 40,
          top: 60,
          right: 120,
          bottom: 80,
          width: 80,
          height: 20,
          x: 40,
          y: 60,
          toJSON: () => ({}),
        }) as DOMRect
      const sel = doc.defaultView!.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    }

    expect(textNode.data).toContain('共识系统基础介绍')
    // 1. Select first phrase -> selection toolbar appears -> click yellow swatch
    selectSubstring('共识系统')
    const toolbar = host.querySelector('.wb-epub-selbar')
    expect(toolbar).not.toBeNull()
    toolbar!.querySelector<HTMLButtonElement>('.wb-pdf-swatch[data-color="yellow"]')!.click()
    await flushMicrotasks()

    expect(stored).toHaveLength(1)
    expect(stored[0].anchorJson.v).toBe(2)
    expect(stored[0].anchorJson.kind).toBe('epub')
    expect(stored[0].anchorJson.cfi).toMatch(/^epubcfi\(/)
    expect(doc.querySelectorAll('mark[data-wb-epub-hl="epub-ann-1"]')).toHaveLength(1)
    expect(card.annotations()).toHaveLength(1)
    expect(events).toContain('annotations')

    // 2. Select second phrase in the SAME paragraph -> Add Note -> save blue note
    selectSubstring('Alpha')
    host.querySelector<HTMLButtonElement>('.wb-epub-selbar [data-action="add-note"]')!.click()
    host
      .querySelector<HTMLButtonElement>('.wb-epub-annot-popover .wb-pdf-swatch[data-color="blue"]')!
      .click()
    const textarea = host.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')!
    textarea.value = '核心术语笔记'
    host.querySelector<HTMLButtonElement>('.wb-epub-annot-popover [data-action="save"]')!.click()
    await flushMicrotasks()

    expect(stored).toHaveLength(2)
    expect(stored[1].kind).toBe('note')
    expect(stored[1].color).toBe('blue')
    expect(stored[1].note).toBe('核心术语笔记')
    expect(doc.querySelectorAll('mark[data-wb-epub-hl]')).toHaveLength(2)

    // 3. Click existing highlight -> edit color to green & update note
    const mark2 = doc.querySelector<HTMLElement>('mark[data-wb-epub-hl="epub-ann-2"]')!
    doc.defaultView!.getSelection()!.removeAllRanges()
    mark2.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(host.querySelector('.wb-epub-annot-popover')).not.toBeNull()
    host
      .querySelector<HTMLButtonElement>(
        '.wb-epub-annot-popover .wb-pdf-swatch[data-color="green"]',
      )!
      .click()
    host.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')!.value = '更新后的批注'
    host.querySelector<HTMLButtonElement>('.wb-epub-annot-popover [data-action="save"]')!.click()
    await flushMicrotasks()

    expect(stored[1].color).toBe('green')
    expect(stored[1].note).toBe('更新后的批注')
    expect(mark2.getAttribute('data-color')).toBe('green')

    // 4. Click highlight #1 -> delete -> removed from DOM and sidecar
    const mark1 = doc.querySelector<HTMLElement>('mark[data-wb-epub-hl="epub-ann-1"]')!
    mark1.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    host.querySelector<HTMLButtonElement>('.wb-epub-annot-popover [data-action="delete"]')!.click()
    await flushMicrotasks()

    expect(stored).toHaveLength(1)
    expect(doc.querySelectorAll('mark[data-wb-epub-hl="epub-ann-1"]')).toHaveLength(0)

    // 5. Reopen card -> restores persisted annotation #2 into DOM and locates from sidebar
    card.dispose()
    const reopened = mountCard(platform)
    await flushMicrotasks()
    hydrateMountedIframes(reopened.host)
    await flushMicrotasks()

    expect(reopened.card.annotations()).toHaveLength(1)
    expect(reopened.card.annotations()[0].note).toBe('更新后的批注')
    const restoredMark = reopened.card
      .getActiveChapter()!
      .doc.querySelector<HTMLElement>('mark[data-wb-epub-hl="epub-ann-2"]')
    expect(restoredMark).not.toBeNull()
    expect(restoredMark!.textContent).toBe('Alpha')

    // Jump away to chapter 2, then locate annotation #2 back on chapter 0
    reopened.card.goToChapter(2)
    await flushMicrotasks()
    hydrateMountedIframes(reopened.host)
    await flushMicrotasks()
    expect(reopened.card.getCurrentSpineIndex()).toBe(2)

    reopened.card.locate({
      spineIndex: 0,
      cfi: stored[0].anchorJson.cfi,
      annotationId: stored[0].id,
    })
    await flushMicrotasks()
    hydrateMountedIframes(reopened.host)
    await flushMicrotasks()
    expect(reopened.card.getCurrentSpineIndex()).toBe(0)
    expect(
      reopened.card
        .getActiveChapter()!
        .doc.querySelector('mark[data-wb-epub-hl="epub-ann-2"]')
        ?.classList.contains('wb-epub-hl-flash'),
    ).toBe(true)
  })

  it('relocates outdated EPUB annotations via quote fallback and persists unlocated=true for deleted passages (#150)', async () => {
    const persisted: AnnotationRecord<AnnotationAnchorV2>[] = [
      {
        id: 'ann-moved',
        documentId: 'epub-doc-1',
        kind: 'highlight',
        color: 'yellow',
        pageIndex: 0,
        anchorJson: {
          v: 2,
          kind: 'epub',
          spineIndex: 0,
          chapterTitle: '第一章 引言',
          cfi: 'epubcfi(/6/2!/4/99,/1:0,/1:5)', // broken CFI after content revision
          quote: { exact: '共识系统基础介绍', prefix: '', suffix: '，Alpha' },
        },
        note: '',
        unlocated: false,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'ann-gone',
        documentId: 'epub-doc-1',
        kind: 'note',
        color: 'pink',
        pageIndex: 0,
        anchorJson: {
          v: 2,
          kind: 'epub',
          spineIndex: 0,
          chapterTitle: '第一章 引言',
          cfi: 'epubcfi(/6/2!/4/99,/1:0,/1:5)',
          quote: { exact: '这段已被删除的原文', prefix: '', suffix: '' },
        },
        note: '保留笔记',
        unlocated: false,
        createdAt: 2,
        updatedAt: 2,
      },
    ]

    const upserts: Array<{ id?: string; cfi: string; unlocated?: boolean }> = []
    const notifySpy = vi.fn()
    const { platform } = makeMockPlatform({
      metadataResolveDocument: vi.fn(async () => ({ id: 'epub-doc-1', possiblyOutdated: true })),
      metadataEpubAnnotationsList: vi.fn(async () => [...persisted]),
      metadataEpubAnnotationUpsert: vi.fn(async (input) => {
        upserts.push({ id: input.id, cfi: input.anchorJson.cfi, unlocated: input.unlocated })
        const idx = persisted.findIndex((a) => a.id === input.id)
        const updated: AnnotationRecord<AnnotationAnchorV2> = {
          id: input.id ?? 'new',
          documentId: input.documentId,
          kind: input.kind,
          color: input.color,
          pageIndex: input.pageIndex,
          anchorJson: input.anchorJson,
          note: input.note,
          unlocated: input.unlocated ?? false,
          createdAt: idx >= 0 ? persisted[idx].createdAt : 10,
          updatedAt: 20,
        }
        if (idx >= 0) persisted[idx] = updated
        return updated
      }),
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const card = new EpubCard({ platform, notify: notifySpy }, { path: '/books/guide.epub' })
    activeCards.push(card)
    card.mount(host)
    await flushMicrotasks(10)
    hydrateMountedIframes(host)
    await flushMicrotasks(12)

    const doc = card.getActiveChapter()!.doc
    // ann-moved relocated via quote and painted with fresh CFI
    expect(doc.querySelector('mark[data-wb-epub-hl="ann-moved"]')?.textContent).toBe(
      '共识系统基础介绍',
    )
    expect(
      upserts.some(
        (u) =>
          u.id === 'ann-moved' &&
          u.unlocated === false &&
          u.cfi !== 'epubcfi(/6/2!/4/99,/1:0,/1:5)',
      ),
    ).toBe(true)

    // ann-gone marked unlocated=true and NOT painted in DOM
    expect(doc.querySelector('mark[data-wb-epub-hl="ann-gone"]')).toBeNull()
    expect(upserts.some((u) => u.id === 'ann-gone' && u.unlocated === true)).toBe(true)
    expect(card.annotations().find((a) => a.id === 'ann-gone')?.unlocated).toBe(true)

    // Clicking unlocated annotation from sidebar still allows editing/deleting via popover + toast
    card.locate({ spineIndex: 0, annotationId: 'ann-gone' })
    expect(notifySpy).toHaveBeenCalledWith('info', expect.any(String))
    expect(host.querySelector('.wb-epub-annot-popover')).not.toBeNull()
  })

  it('mounts chapter 0 immediately on cold-open locate({ spineIndex: 0, cfi }) without needing nextChapter (#202)', async () => {
    const { platform } = makeMockPlatform()
    const { card, host } = mountCard(platform)

    // Simulate CardManager.openLink calling locate() immediately while loadBook() is still pending.
    const cfi = 'epubcfi(/6/2!/4/4,/1:0,/1:6)'
    card.locate({ spineIndex: 0, cfi })

    await flushMicrotasks(12)
    hydrateMountedIframes(host)
    await flushMicrotasks(8)

    expect(card.getCurrentSpineIndex()).toBe(0)
    expect(card.mountedSpineIndices()).toContain(0)
    const slot0 = host.querySelector<HTMLElement>('.wb-epub-chapter-slot[data-spine-index="0"]')
    expect(slot0).not.toBeNull()
    expect(slot0!.classList.contains('is-active')).toBe(true)
    expect(host.querySelector<HTMLElement>('.wb-epub-status')?.hidden).toBe(true)

    const active = card.getActiveChapter()
    expect(active).not.toBeNull()
    expect(active!.doc.body.textContent).toContain('共识系统基础介绍')
    expect(active!.doc.querySelector('p')?.classList.contains('wb-epub-jump-flash')).toBe(true)
  })

  it('mounts target non-zero chapter on cold-open locate() regardless of matching or differing persisted reading_state (#202)', async () => {
    for (const savedSpine of [2, 1]) {
      const { platform } = makeMockPlatform({
        metadataReadingStateGet: vi.fn(async () => ({
          v: 1,
          spineIndex: savedSpine,
          cfi: null,
          scrollFraction: 0.4,
          fontScale: 1,
        })),
      })
      const { card, host } = mountCard(platform)

      const cfi = 'epubcfi(/6/6!/4/4,/1:0,/1:4)'
      card.locate({ spineIndex: 2, cfi })

      await flushMicrotasks(12)
      hydrateMountedIframes(host)
      await flushMicrotasks(8)

      expect(card.getCurrentSpineIndex()).toBe(2)
      expect(card.mountedSpineIndices()).toContain(2)
      const slot2 = host.querySelector<HTMLElement>('.wb-epub-chapter-slot[data-spine-index="2"]')
      expect(slot2?.classList.contains('is-active')).toBe(true)
      expect(host.querySelector<HTMLElement>('.wb-epub-status')?.hidden).toBe(true)
      expect(
        card.getActiveChapter()!.doc.querySelector('p')?.classList.contains('wb-epub-jump-flash'),
      ).toBe(true)
      card.dispose()
    }
  })

  it('queues locate() arriving mid-hydrateMetadataAndReadingState() so old reading_state cannot clobber it (#202)', async () => {
    let resolveReadingState!: (val: unknown) => void
    const readingStatePromise = new Promise<unknown>((resolve) => {
      resolveReadingState = resolve
    })
    const { platform } = makeMockPlatform({
      metadataReadingStateGet: vi.fn(() => readingStatePromise),
    })

    const { card, host } = mountCard(platform)
    // Allow epubOpen + metadataResolveDocument + metadataEpubAnnotationsList to settle,
    // leaving loadBook() suspended inside hydrateMetadataAndReadingState().
    await flushMicrotasks(6)

    // locate() arrives while hydration is still in flight.
    card.locate({ spineIndex: 0, cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:6)' })

    // Now persisted reading_state resolves with an older chapter (spineIndex: 3).
    resolveReadingState({
      v: 1,
      spineIndex: 3,
      cfi: null,
      scrollFraction: 0.65,
      fontScale: 1,
    })
    await flushMicrotasks(12)
    hydrateMountedIframes(host)
    await flushMicrotasks(8)

    expect(card.getCurrentSpineIndex()).toBe(0)
    expect(card.mountedSpineIndices()).toContain(0)
    const slot0 = host.querySelector<HTMLElement>('.wb-epub-chapter-slot[data-spine-index="0"]')
    expect(slot0?.classList.contains('is-active')).toBe(true)
    expect(host.querySelector<HTMLElement>('.wb-epub-status')?.hidden).toBe(true)
    expect(
      card.getActiveChapter()!.doc.querySelector('p')?.classList.contains('wb-epub-jump-flash'),
    ).toBe(true)
  })

  it('remounts chapter cleanly on same-chapter locate() after Shelf suspend/resume (#202)', async () => {
    const { platform } = makeMockPlatform()
    const { card, host } = mountCard(platform)
    await flushMicrotasks(12)
    hydrateMountedIframes(host)
    await flushMicrotasks(8)

    card.goToChapter(1)
    await flushMicrotasks(8)
    hydrateMountedIframes(host)
    await flushMicrotasks(6)
    expect(card.getCurrentSpineIndex()).toBe(1)

    // Suspend tears down all chapter iframes; remove host temporarily as when parked/detached.
    const state = card.suspend()
    expect(card.mountedSpineIndices()).toEqual([])
    host.remove()

    // Re-attach host, resume, and immediately locate the same chapter with a CFI.
    document.body.appendChild(host)
    card.resume(state)
    card.locate({ spineIndex: 1, cfi: 'epubcfi(/6/4!/4/4,/1:0,/1:4)' })
    await flushMicrotasks(10)
    hydrateMountedIframes(host)
    await flushMicrotasks(8)

    expect(card.getCurrentSpineIndex()).toBe(1)
    expect(card.mountedSpineIndices()).toContain(1)
    const slot1 = host.querySelector<HTMLElement>('.wb-epub-chapter-slot[data-spine-index="1"]')
    expect(slot1?.classList.contains('is-active')).toBe(true)
    expect(
      card.getActiveChapter()!.doc.querySelector('p')?.classList.contains('wb-epub-jump-flash'),
    ).toBe(true)
  })

  it('replays CFI jump and flash when WebKit reloads srcdoc iframe after host adoption (#202)', async () => {
    const { platform } = makeMockPlatform()
    const { card, host } = mountCard(platform)
    const cfi = 'epubcfi(/6/2!/4/4,/1:0,/1:6)'
    card.locate({ spineIndex: 0, cfi })
    await flushMicrotasks(12)
    hydrateMountedIframes(host)
    await flushMicrotasks(8)

    const initialActive = card.getActiveChapter()!
    expect(initialActive.doc.querySelector('p')?.classList.contains('wb-epub-jump-flash')).toBe(
      true,
    )

    // Simulate WebKit reloading `<iframe srcdoc>` into a brand-new Document after DOM adoption.
    const iframe = initialActive.iframe
    const reloadedDoc = document.implementation.createHTMLDocument('reloaded')
    reloadedDoc.documentElement.innerHTML =
      '<head><style data-pica-epub-theme="true"></style></head>' +
      '<body><h1 id="sec-bg">第一章 引言</h1><p>共识系统基础介绍，Alpha 关键词。</p></body>'
    const scrollIntoViewSpy = vi.fn()
    reloadedDoc.querySelector('p')!.scrollIntoView = scrollIntoViewSpy
    Object.defineProperty(iframe, 'contentDocument', {
      value: reloadedDoc,
      configurable: true,
    })

    iframe.dispatchEvent(new Event('load'))
    await flushMicrotasks(6)

    expect(card.getActiveChapter()!.doc).toBe(reloadedDoc)
    expect(scrollIntoViewSpy).toHaveBeenCalled()
    expect(reloadedDoc.querySelector('p')?.classList.contains('wb-epub-jump-flash')).toBe(true)
  })

  it('renders 4-dot paper tone radiogroup in bottom bar and hot-switches across open EPUB cards without iframe reload or scroll loss (Issue #292)', async () => {
    const rootStyle = document.documentElement.style
    rootStyle.setProperty('--paper', '#f5f5f7')
    rootStyle.setProperty('--epub-tone-default-bg', '#ffffff')
    rootStyle.setProperty('--epub-tone-default-ink', '#1c1c21')
    rootStyle.setProperty('--epub-tone-ivory-bg', '#fcfcfa')
    rootStyle.setProperty('--epub-tone-ivory-ink', '#1f1f22')
    rootStyle.setProperty('--epub-tone-warm-bg', '#faf7f1')
    rootStyle.setProperty('--epub-tone-warm-ink', '#26231f')
    rootStyle.setProperty('--epub-tone-sage-bg', '#f1f6f1')
    rootStyle.setProperty('--epub-tone-sage-ink', '#1f2922')

    const { platform } = makeMockPlatform()
    const first = mountCard(platform, '/books/guide-a.epub')
    const second = mountCard(platform, '/books/guide-b.epub')
    await flushMicrotasks(12)
    hydrateMountedIframes(first.host)
    hydrateMountedIframes(second.host)
    await flushMicrotasks(8)

    const group1 = first.bottomBar.querySelector<HTMLElement>(
      '.wb-epub-bar-tones[role="radiogroup"]',
    )
    expect(group1).not.toBeNull()
    // Positioned immediately before zoom controls
    expect(group1?.nextElementSibling?.classList.contains('wb-epub-bar-zoom')).toBe(true)

    const dots1 = Array.from(
      first.bottomBar.querySelectorAll<HTMLButtonElement>('.wb-epub-tone-dot[role="radio"]'),
    )
    const dots2 = Array.from(
      second.bottomBar.querySelectorAll<HTMLButtonElement>('.wb-epub-tone-dot[role="radio"]'),
    )
    expect(dots1.map((d) => d.dataset.tone)).toEqual(['default', 'ivory', 'warm', 'sage'])
    expect(dots1[0].getAttribute('aria-checked')).toBe('true')
    expect(dots1[0].tabIndex).toBe(0)
    expect(dots1[2].tabIndex).toBe(-1)

    // Verify default iframe bg is #ffffff (NOT --paper #f5f5f7)
    const active1 = first.card.getActiveChapter()!
    const active2 = second.card.getActiveChapter()!
    const iframeRef1 = active1.iframe
    const docRef1 = active1.doc
    docRef1.documentElement.scrollTop = 240
    expect(docRef1.querySelector('style[data-pica-epub-theme]')?.textContent).toContain(
      '--pica-epub-bg: #ffffff',
    )

    // Click warm tone dot in card 1 -> persists setting, updates BOTH cards without reloading iframe or resetting scroll
    dots1[2].click()
    await flushMicrotasks(8)

    expect(getSettings()['epub.paperTone']).toBe('warm')
    expect(dots1[2].getAttribute('aria-checked')).toBe('true')
    expect(dots1[0].getAttribute('aria-checked')).toBe('false')
    expect(dots2[2].getAttribute('aria-checked')).toBe('true')
    expect(first.host.querySelector<HTMLElement>('.wb-epub-root')?.dataset.epubTone).toBe('warm')
    expect(second.host.querySelector<HTMLElement>('.wb-epub-root')?.dataset.epubTone).toBe('warm')
    expect(first.card.getActiveChapter()!.iframe).toBe(iframeRef1)
    expect(first.card.getActiveChapter()!.doc).toBe(docRef1)
    expect(docRef1.documentElement.scrollTop).toBe(240)
    expect(docRef1.querySelector('style[data-pica-epub-theme]')?.textContent).toContain(
      '--pica-epub-bg: #faf7f1',
    )
    expect(active2.doc.querySelector('style[data-pica-epub-theme]')?.textContent).toContain(
      '--pica-epub-bg: #faf7f1',
    )

    // Keyboard ArrowRight cycles warm -> sage and moves radio state
    dots1[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushMicrotasks(8)
    expect(getSettings()['epub.paperTone']).toBe('sage')
    expect(dots1[3].getAttribute('aria-checked')).toBe('true')
    expect(docRef1.querySelector('style[data-pica-epub-theme]')?.textContent).toContain(
      '--pica-epub-bg: #f1f6f1',
    )
  })
})
