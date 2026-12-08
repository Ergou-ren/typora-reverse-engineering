import { describe, it, expect } from 'vitest'
import {
  computeRelativePath,
  escapeMarkdownExcerpt,
  formatMarkdownLinkDest,
  formatPdfExcerpt,
  normalizeExcerptText,
} from './excerpt'

describe('PDF excerpt relative path calculation', () => {
  it('computes relative paths for same dir, child dir, parent dir, sibling dir, and untitled', () => {
    expect(computeRelativePath('/ws/notes/doc.md', '/ws/notes/paper.pdf')).toEqual({
      path: 'paper.pdf',
      isRelative: true,
    })
    expect(computeRelativePath('/ws/doc.md', '/ws/pdfs/sub/paper.pdf')).toEqual({
      path: 'pdfs/sub/paper.pdf',
      isRelative: true,
    })
    expect(computeRelativePath('/ws/notes/ch1/doc.md', '/ws/paper.pdf')).toEqual({
      path: '../../paper.pdf',
      isRelative: true,
    })
    expect(computeRelativePath('/ws/notes/doc.md', '/ws/papers/论文名.pdf')).toEqual({
      path: '../papers/论文名.pdf',
      isRelative: true,
    })
    expect(computeRelativePath(null, '/ws/papers/论文名.pdf')).toEqual({
      path: '/ws/papers/论文名.pdf',
      isRelative: false,
    })
  })

  it('produces identical relative paths before and after moving a whole folder', () => {
    const before = computeRelativePath('/old/project/notes/review.md', '/old/project/refs/a.pdf')
    const after = computeRelativePath('/new/archive/notes/review.md', '/new/archive/refs/a.pdf')
    expect(before).toEqual({ path: '../refs/a.pdf', isRelative: true })
    expect(after).toEqual(before)
  })

  it('preserves literal backslashes on POSIX and handles Windows drive and UNC roots', () => {
    expect(computeRelativePath('/tmp/doc.md', '/tmp/a\\b.pdf', 'mac')).toEqual({
      path: 'a\\b.pdf',
      isRelative: true,
    })
    expect(
      computeRelativePath(
        'C:\\Users\\Alice\\notes\\doc.md',
        'C:\\Users\\Alice\\papers\\a.pdf',
        'windows',
      ),
    ).toEqual({
      path: '../papers/a.pdf',
      isRelative: true,
    })
    // Rust canonicalize() on Windows can return verbatim drive/UNC paths while Save As returns ordinary paths.
    expect(
      computeRelativePath(
        'C:\\Users\\Alice\\notes\\reading.md',
        '\\\\?\\C:\\Users\\Alice\\papers\\paper.pdf',
        'windows',
      ),
    ).toEqual({
      path: '../papers/paper.pdf',
      isRelative: true,
    })
    expect(
      computeRelativePath(
        '\\\\server\\share\\notes\\doc.md',
        '\\\\?\\UNC\\server\\share\\papers\\a.pdf',
        'windows',
      ),
    ).toEqual({
      path: '../papers/a.pdf',
      isRelative: true,
    })
    expect(
      computeRelativePath(
        '\\\\server\\share\\notes\\doc.md',
        '\\\\server\\share\\..\\x.pdf',
        'windows',
      ),
    ).toEqual({
      path: '../x.pdf',
      isRelative: true,
    })
  })
})

describe('PDF excerpt NFKC normalization and Markdown escaping', () => {
  it('normalizes Kangxi radicals and Latin ligatures while preserving fullwidth CJK punctuation', () => {
    // U+2F64 ⽤ -> 用, U+2F47 ⽇ -> 日, U+2F42 ⽂ -> 文, U+FB01 ﬁ -> fi
    expect(normalizeExcerptText('使\u2F64\u2F47\u2F42，测试：\uFB01le（示例）')).toBe(
      '使用日文，测试：file（示例）',
    )
  })

  it('collapses line breaks to spaces and escapes Markdown-special characters', () => {
    expect(escapeMarkdownExcerpt('first line\nsecond line\r\nthird   line')).toBe(
      'first line second line third line',
    )
    expect(escapeMarkdownExcerpt('*bold* _italic_ `code` [link] <tag> ~del~ $x$ a|b \\end')).toBe(
      '\\*bold\\* \\_italic\\_ \\`code\\` \\[link\\] \\<tag\\> \\~del\\~ \\$x\\$ a\\|b \\\\end',
    )
    expect(escapeMarkdownExcerpt('# Heading start')).toBe('\\# Heading start')
    expect(escapeMarkdownExcerpt('- list item')).toBe('\\- list item')
    expect(escapeMarkdownExcerpt('1. ordered item')).toBe('1\\. ordered item')
    expect(escapeMarkdownExcerpt('> nested quote')).toBe('\\> nested quote')
  })
})

describe('formatMarkdownLinkDest and formatPdfExcerpt', () => {
  it('wraps paths with spaces or parentheses in angle brackets per CommonMark', () => {
    expect(formatMarkdownLinkDest('../refs/paper.pdf', 'page=12')).toBe('../refs/paper.pdf#page=12')
    expect(formatMarkdownLinkDest('../refs/my paper (v2).pdf', 'page=3')).toBe(
      '<../refs/my paper (v2).pdf#page=3>',
    )
  })

  it('percent-encodes literal %, #, <, >, and control characters in the path portion before #page=N', () => {
    expect(formatMarkdownLinkDest('../refs/100% pass #1.pdf', 'page=7')).toBe(
      '<../refs/100%25 pass %231.pdf#page=7>',
    )
    expect(formatMarkdownLinkDest('50%20rate#v2.pdf', 'page=3')).toBe('50%2520rate%23v2.pdf#page=3')
    expect(formatMarkdownLinkDest('ctrl\t\x07<x>.pdf', 'page=2')).toBe(
      'ctrl%09%07%3Cx%3E.pdf#page=2',
    )
  })

  it('formats zh and en excerpts in the exact ADR 0009 §2.5 blockquote shape', () => {
    const zh = formatPdfExcerpt({
      text: '选中的\u2F42字\n跨行 *重点*',
      pdfPath: '/ws/refs/论文名.pdf',
      page: 12,
      targetMarkdownPath: '/ws/notes/reading.md',
      linkLabel: (file, page) => `${file}，第 ${page} 页`,
    })
    expect(zh).toEqual({
      markdown:
        '> 选中的文字 跨行 \\*重点\\*\n>\n> —— [论文名.pdf，第 12 页](../refs/论文名.pdf#page=12)',
      usedAbsolutePath: false,
    })

    const en = formatPdfExcerpt({
      text: 'A selected quote\nacross lines.',
      pdfPath: '/ws/paper.pdf',
      page: 4,
      targetMarkdownPath: null,
      linkLabel: (file, page) => `${file}, p. ${page}`,
    })
    expect(en).toEqual({
      markdown: '> A selected quote across lines.\n>\n> —— [paper.pdf, p. 4](/ws/paper.pdf#page=4)',
      usedAbsolutePath: true,
    })
  })
})
