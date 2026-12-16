import { describe, it, expect, beforeEach } from 'vitest'
import {
  sanitizeSettings,
  DEFAULT_SETTINGS,
  resolveTheme,
  resolveEditorFontSize,
  resolveEditorLineWidth,
  applyTypographyToDocument,
  motionScale,
  layoutDurations,
  effectiveSwap,
  __setSettingsForTest,
  getSettings,
} from './store'

describe('sanitizeSettings', () => {
  it('returns defaults for junk input', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings('x')).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings({ unknown: 1 })).toEqual(DEFAULT_SETTINGS)
  })
  it('accepts valid values and drops invalid enum values', () => {
    const out = sanitizeSettings({
      theme: 'dark',
      'motion.swap': 'neon',
      'motion.slow': true,
      'export.keepRawHtml': true,
      'editor.focusParagraph': true,
      'editor.typewriterMode': true,
      'editor.fontSize': '18',
      'editor.lineWidth': 'wide',
    })
    expect(out.theme).toBe('dark')
    expect(out['motion.swap']).toBe('stage') // invalid ⇒ default
    expect(out['motion.slow']).toBe(true)
    expect(out['export.keepRawHtml']).toBe(true)
    expect(out['editor.focusParagraph']).toBe(true)
    expect(out['editor.typewriterMode']).toBe(true)
    expect(out['editor.fontSize']).toBe('18')
    expect(out['editor.lineWidth']).toBe('wide')
  })
  it('drops wrong-typed values', () => {
    const out = sanitizeSettings({
      language: 42,
      'motion.slow': 'yes',
      'export.keepRawHtml': 1,
      'editor.focusParagraph': 'true',
      'editor.typewriterMode': 1,
      'editor.fontSize': 18,
      'editor.lineWidth': 'gigantic',
    })
    expect(out.language).toBe('system')
    expect(out['motion.slow']).toBe(false)
    expect(out['export.keepRawHtml']).toBe(false)
    expect(out['editor.focusParagraph']).toBe(false)
    expect(out['editor.typewriterMode']).toBe(false)
    expect(out['editor.fontSize']).toBe('16')
    expect(out['editor.lineWidth']).toBe('standard')
  })
})

describe('resolveTheme', () => {
  it('explicit settings win over the media query', () => {
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('light', true)).toBe('light')
  })
  it('system follows prefers-color-scheme', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })
})

describe('motion helpers', () => {
  it('slow motion triples the scale', () => {
    expect(motionScale(true)).toBe(3)
    expect(motionScale(false)).toBe(1)
  })
  it('reduced motion forces the none variant', () => {
    expect(effectiveSwap('stage', true)).toBe('none')
    expect(effectiveSwap('stage', false)).toBe('stage')
  })
  it('layout durations follow the swap choice (§9.1 table)', () => {
    expect(layoutDurations('fade').rearrange).toBe(220)
    expect(layoutDurations('stage').rearrange).toBe(340)
    expect(layoutDurations('fade').openIn).toBe(200)
    expect(layoutDurations('morph').openIn).toBe(300)
    expect(layoutDurations('flip').closeOut).toBe(200)
  })
})

describe('editor typography helpers (Issue #67)', () => {
  it('resolves font size and line width CSS values', () => {
    expect(resolveEditorFontSize('14')).toBe('14px')
    expect(resolveEditorFontSize('16')).toBe('16px')
    expect(resolveEditorFontSize('20')).toBe('20px')
    expect(resolveEditorLineWidth('narrow')).toBe('620px')
    expect(resolveEditorLineWidth('standard')).toBe('720px')
    expect(resolveEditorLineWidth('wide')).toBe('880px')
    expect(resolveEditorLineWidth('full')).toBe('100%')
  })

  it('writes CSS custom properties to documentElement without touching unrelated styles', () => {
    const props = new Map<string, string>()
    const fakeDoc = {
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => props.set(k, v),
        },
      },
    } as unknown as Document
    applyTypographyToDocument({ 'editor.fontSize': '18', 'editor.lineWidth': 'narrow' }, fakeDoc)
    expect(props.get('--editor-font-size')).toBe('18px')
    expect(props.get('--editor-line-width')).toBe('620px')
  })
})

describe('settings store test hook', () => {
  beforeEach(() => __setSettingsForTest({}))
  it('applies patches over defaults', () => {
    __setSettingsForTest({ theme: 'dark' })
    expect(getSettings().theme).toBe('dark')
    expect(getSettings().language).toBe('system')
  })
})
