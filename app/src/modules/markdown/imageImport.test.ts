import { describe, it, expect } from 'vitest'
import { imageMarkdown, altFromFileName, pasteDecision, pastedImageName } from './imageImport'

describe('imageMarkdown', () => {
  it('plain relative path needs no angle brackets', () => {
    expect(imageMarkdown('assets/shot.png', 'shot')).toBe('![shot](assets/shot.png)')
  })

  it('spaces wrap the destination in angle brackets', () => {
    expect(imageMarkdown('assets/my photo.png', 'my photo')).toBe(
      '![my photo](<assets/my photo.png>)',
    )
  })

  it('parentheses wrap the destination', () => {
    expect(imageMarkdown('assets/a(1).png', 'a(1)')).toBe('![a(1)](<assets/a(1).png>)')
  })

  it('angle brackets in path wrap the destination', () => {
    expect(imageMarkdown('assets/a<b>.png', 'x')).toBe('![x](<assets/a<b>.png>)')
  })

  it('empty alt for pasted data', () => {
    expect(imageMarkdown('assets/image-20261205-120000.png', '')).toBe(
      '![](assets/image-20261205-120000.png)',
    )
  })

  it('escapes square brackets in alt', () => {
    expect(imageMarkdown('assets/x.png', 'a[b]c')).toBe('![a\\[b\\]c](assets/x.png)')
  })
})

describe('altFromFileName', () => {
  it('strips the extension', () => {
    expect(altFromFileName('photo.png')).toBe('photo')
  })
  it('keeps dots in the stem', () => {
    expect(altFromFileName('my.photo.final.png')).toBe('my.photo.final')
  })
})

describe('pasteDecision', () => {
  it('image-only clipboard is handled as image', () => {
    expect(pasteDecision([{ type: 'image/png' }], false)).toBe(true)
  })

  it('non-empty text lets the text win (Word/Excel copies)', () => {
    expect(pasteDecision([{ type: 'image/png' }], true)).toBe(false)
  })

  it('no image files is not handled', () => {
    expect(pasteDecision([], false)).toBe(false)
  })

  it('non-image files only is not handled', () => {
    expect(pasteDecision([{ type: 'application/pdf' }], false)).toBe(false)
  })
})

describe('pastedImageName', () => {
  it('formats local time with zero padding', () => {
    const d = new Date(2026, 0, 5, 9, 7, 3) // Jan 5 2026 09:07:03 local
    expect(pastedImageName(d, 'image/png')).toBe('image-20260105-090703.png')
  })

  it('maps all supported mime types', () => {
    const d = new Date(2026, 11, 31, 23, 59, 58)
    expect(pastedImageName(d, 'image/jpeg')).toBe('image-20261231-235958.jpg')
    expect(pastedImageName(d, 'image/gif')).toBe('image-20261231-235958.gif')
    expect(pastedImageName(d, 'image/webp')).toBe('image-20261231-235958.webp')
    expect(pastedImageName(d, 'image/svg+xml')).toBe('image-20261231-235958.svg')
    expect(pastedImageName(d, 'image/avif')).toBe('image-20261231-235958.avif')
    expect(pastedImageName(d, 'image/bmp')).toBe('image-20261231-235958.bmp')
  })

  it('returns null for unknown mime', () => {
    expect(pastedImageName(new Date(), 'image/tiff')).toBeNull()
  })
})
