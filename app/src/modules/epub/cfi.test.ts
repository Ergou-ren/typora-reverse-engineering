// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { cfiFromPoint, cfiFromRange, parseEpubCfi, rangeFromEpubCfi } from './cfi'
import { applyEpubHighlight, clearEpubHighlights } from './annotations'

function makeDoc(bodyHtml: string): Document {
  const doc = document.implementation.createHTMLDocument('chapter')
  doc.body.innerHTML = bodyHtml
  return doc
}

describe('EPUB CFI generation and resolution', () => {
  it('round-trips a single text node range for English, CJK, and emoji text', () => {
    const doc = makeDoc('<p>Hello 分布式共识 🚀 protocol world!</p>')
    const text = doc.querySelector('p')!.firstChild as Text

    const start = text.data.indexOf('分布式共识')
    const end = start + '分布式共识 🚀 protocol'.length
    const range = doc.createRange()
    range.setStart(text, start)
    range.setEnd(text, end)

    const cfi = cfiFromRange(3, range, doc)
    expect(cfi).toBe(`epubcfi(/6/8!/4/2,/1:${start},/1:${end})`)

    const resolved = rangeFromEpubCfi(doc, cfi!)
    expect(resolved).not.toBeNull()
    expect(resolved!.toString()).toBe('分布式共识 🚀 protocol')
  })

  it('round-trips ranges crossing inline elements (<em>, <strong>, <a>) and multiple paragraphs', () => {
    const doc = makeDoc(
      '<p>Start <em>italic <strong>bold</strong></em> and <a href="#x">link text</a> end.</p>' +
        '<p>Second paragraph <span>with span</span> finish.</p>',
    )
    const p1 = doc.querySelectorAll('p')[0]
    const p2 = doc.querySelectorAll('p')[1]

    // Cross inline tags within p1: from inside <em> to inside <a>
    const emText = p1.querySelector('em')!.firstChild as Text
    const aText = p1.querySelector('a')!.firstChild as Text
    const inlineRange = doc.createRange()
    inlineRange.setStart(emText, 2) // "alic "
    inlineRange.setEnd(aText, 4) // "link"

    const inlineCfi = cfiFromRange(0, inlineRange, doc)
    expect(inlineCfi).toMatch(/^epubcfi\(\/6\/2!\/4\/2,/)
    const resolvedInline = rangeFromEpubCfi(doc, inlineCfi!)
    expect(resolvedInline!.toString()).toBe('alic bold and link')

    // Cross paragraph range: from p1 text to p2 <span>
    const p1First = p1.firstChild as Text
    const p2SpanText = p2.querySelector('span')!.firstChild as Text
    const crossPara = doc.createRange()
    crossPara.setStart(p1First, 0)
    crossPara.setEnd(p2SpanText, 4)

    const crossCfi = cfiFromRange(2, crossPara, doc)
    expect(crossCfi).toMatch(/^epubcfi\(\/6\/6!\/4,/)
    const resolvedCross = rangeFromEpubCfi(doc, crossCfi!)
    expect(resolvedCross!.toString()).toBe(
      'Start italic bold and link text end.Second paragraph with',
    )
  })

  it('preserves CFI stability across multiple sequential, adjacent, and overlapping highlights in the same paragraph', () => {
    const originalHtml =
      '<p>Distributed consensus protocols tolerate failures while preserving safety and liveness guarantees.</p>'
    const cleanDoc = makeDoc(originalHtml)
    const liveDoc = makeDoc(originalHtml)

    const selectWord = (doc: Document, word: string): Range => {
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
      let n: Node | null
      let full = ''
      const nodes: Array<{ node: Text; start: number; end: number }> = []
      while ((n = walker.nextNode())) {
        const t = n as Text
        nodes.push({ node: t, start: full.length, end: full.length + t.data.length })
        full += t.data
      }
      const idx = full.indexOf(word)
      expect(idx).toBeGreaterThanOrEqual(0)
      const endIdx = idx + word.length
      const r = doc.createRange()
      for (const s of nodes) {
        if (idx >= s.start && idx <= s.end) r.setStart(s.node, idx - s.start)
        if (endIdx >= s.start && endIdx <= s.end) r.setEnd(s.node, endIdx - s.start)
      }
      return r
    }

    // Reference CFIs computed on an untouched DOM.
    const refCfi1 = cfiFromRange(1, selectWord(cleanDoc, 'consensus protocols'), cleanDoc)!
    const refCfi2 = cfiFromRange(1, selectWord(cleanDoc, 'preserving safety'), cleanDoc)!
    const refCfi3 = cfiFromRange(1, selectWord(cleanDoc, 'protocols tolerate'), cleanDoc)! // overlaps #1

    // 1. Apply highlight #1 on liveDoc.
    const r1 = selectWord(liveDoc, 'consensus protocols')
    expect(cfiFromRange(1, r1, liveDoc)).toBe(refCfi1)
    applyEpubHighlight(liveDoc, r1, 'ann-1', 'yellow')

    // 2. Highlight #2 created AFTER #1 is already wrapped in <mark> -> CFI must match untouched DOM!
    const r2 = selectWord(liveDoc, 'preserving safety')
    expect(cfiFromRange(1, r2, liveDoc)).toBe(refCfi2)
    applyEpubHighlight(liveDoc, r2, 'ann-2', 'green')

    // 3. Overlapping highlight #3 created while #1 & #2 are mounted -> CFI still matches untouched DOM!
    const r3 = selectWord(liveDoc, 'protocols tolerate')
    expect(cfiFromRange(1, r3, liveDoc)).toBe(refCfi3)
    applyEpubHighlight(liveDoc, r3, 'ann-3', 'blue')

    // 4. All three CFIs resolve to exact text even with 3 marks in the DOM, and after clearing marks.
    expect(rangeFromEpubCfi(liveDoc, refCfi1)!.toString()).toBe('consensus protocols')
    expect(rangeFromEpubCfi(liveDoc, refCfi2)!.toString()).toBe('preserving safety')
    expect(rangeFromEpubCfi(liveDoc, refCfi3)!.toString()).toBe('protocols tolerate')

    clearEpubHighlights(liveDoc)
    expect(liveDoc.querySelectorAll('mark')).toHaveLength(0)
    expect(rangeFromEpubCfi(liveDoc, refCfi1)!.toString()).toBe('consensus protocols')
    expect(rangeFromEpubCfi(liveDoc, refCfi2)!.toString()).toBe('preserving safety')
    expect(rangeFromEpubCfi(liveDoc, refCfi3)!.toString()).toBe('protocols tolerate')
  })

  it('parses 3-part range, 2-part shorthand range, 1-part point CFI, and optional [id] assertions', () => {
    const p3 = parseEpubCfi('epubcfi(/6/8!/4/12[sec1],/1:14,/1:52)')
    expect(p3).toEqual({
      spineIndex: 3,
      start: { steps: [4, 12, 1], offset: 14 },
      end: { steps: [4, 12, 1], offset: 52 },
      isRange: true,
    })

    const p2 = parseEpubCfi('epubcfi(/6/8!/4/12/1:14,/4/12/1:52)')
    expect(p2).toEqual({
      spineIndex: 3,
      start: { steps: [4, 12, 1], offset: 14 },
      end: { steps: [4, 12, 1], offset: 52 },
      isRange: true,
    })

    const p1 = parseEpubCfi('/6/4!/4/2/1:7')
    expect(p1).toEqual({
      spineIndex: 1,
      start: { steps: [4, 2, 1], offset: 7 },
      end: { steps: [4, 2, 1], offset: 7 },
      isRange: false,
    })

    // Point CFI generation
    const doc = makeDoc('<p>Alpha Beta</p>')
    const ptCfi = cfiFromPoint(0, doc.querySelector('p')!.firstChild!, 6, doc)
    expect(ptCfi).toBe('epubcfi(/6/2!/4/2/1:6)')

    // Reject malformed CFIs
    expect(parseEpubCfi('')).toBeNull()
    expect(parseEpubCfi('epubcfi(/6/3!/4/2/1:0)')).toBeNull() // odd spine step
    expect(parseEpubCfi('epubcfi(/6/8!/4/2/1:abc)')).toBeNull()
    expect(parseEpubCfi('epubcfi(/6/8!/4/2,a,b,c)')).toBeNull()
  })

  it('handles element-container range boundaries cleanly', () => {
    const doc = makeDoc('<p>Whole paragraph text</p>')
    const p = doc.querySelector('p')!
    const range = doc.createRange()
    range.setStart(p, 0)
    range.setEnd(p, p.childNodes.length)

    const cfi = cfiFromRange(0, range, doc)
    expect(cfi).toBe('epubcfi(/6/2!/4/2,/1:0,/1:20)')
    expect(rangeFromEpubCfi(doc, cfi!)!.toString()).toBe('Whole paragraph text')
  })
})
