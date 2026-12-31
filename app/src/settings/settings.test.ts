import { describe, it, expect, beforeEach } from 'vitest'
import {
  sanitizeSettings,
  DEFAULT_SETTINGS,
  isValidDailyNotesFolder,
  resolveTheme,
  applyPaletteToDocument,
  applyCodeBlockThemeToDocument,
  applyEpubPaperToneToDocument,
  applyTerminalSurfaceToneToDocument,
  applyThemeToDocument,
  resolveEditorFontSize,
  resolveEditorLineWidth,
  resolveEditorTabSize,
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
  it('defaults missing tab settings to a real Tab and preserves all saved choices', () => {
    expect(sanitizeSettings({})['editor.tabSize']).toBe('tab')
    expect(sanitizeSettings({ theme: 'dark' })['editor.tabSize']).toBe('tab')
    for (const choice of ['2', '4', '8', 'tab']) {
      expect(sanitizeSettings({ 'editor.tabSize': choice })['editor.tabSize']).toBe(choice)
    }
  })
  it('accepts valid values and drops invalid enum values', () => {
    const out = sanitizeSettings({
      theme: 'dark',
      'theme.palette': 'warm',
      'motion.swap': 'neon',
      'motion.slow': true,
      'export.keepRawHtml': true,
      'editor.focusParagraph': true,
      'editor.typewriterMode': true,
      'editor.fontSize': '18',
      'editor.lineWidth': 'wide',
      'editor.tabSize': '4',
      'editor.codeBlockTheme': 'dark',
    })
    expect(out.theme).toBe('dark')
    expect(out['theme.palette']).toBe('warm')
    expect(out['motion.swap']).toBe('stage') // invalid ⇒ default
    expect(out['motion.slow']).toBe(true)
    expect(out['export.keepRawHtml']).toBe(true)
    expect(out['editor.focusParagraph']).toBe(true)
    expect(out['editor.typewriterMode']).toBe(true)
    expect(out['editor.fontSize']).toBe('18')
    expect(out['editor.lineWidth']).toBe('wide')
    expect(out['editor.tabSize']).toBe('4')
    expect(out['editor.codeBlockTheme']).toBe('dark')
    expect(sanitizeSettings({ 'editor.codeBlockTheme': 'midnight' })['editor.codeBlockTheme']).toBe(
      'follow',
    )
    expect(sanitizeSettings({ 'editor.tabSize': '3' })['editor.tabSize']).toBe('tab')

    // Daily notes whitelist & traversal guard (ADR 0017 §2.4, Issue #176)
    expect(sanitizeSettings({ 'dailyNotes.folder': 'journal/2026' })['dailyNotes.folder']).toBe(
      'journal/2026',
    )
    expect(sanitizeSettings({ 'dailyNotes.folder': '' })['dailyNotes.folder']).toBe('')
    expect(sanitizeSettings({ 'dailyNotes.folder': '../escape' })['dailyNotes.folder']).toBe(
      'daily',
    )
    expect(sanitizeSettings({ 'dailyNotes.folder': '/abs/path' })['dailyNotes.folder']).toBe(
      'daily',
    )
    expect(sanitizeSettings({ 'dailyNotes.folder': 'C:/daily' })['dailyNotes.folder']).toBe('daily')
    expect(sanitizeSettings({ 'dailyNotes.folder': 'a\\b' })['dailyNotes.folder']).toBe('daily')
    expect(isValidDailyNotesFolder('notes/daily')).toBe(true)
    expect(isValidDailyNotesFolder('daily/../other')).toBe(false)
    expect(
      sanitizeSettings({ 'dailyNotes.format': 'YYYY/MM/YYYY-MM-DD' })['dailyNotes.format'],
    ).toBe('YYYY/MM/YYYY-MM-DD')
    expect(sanitizeSettings({ 'dailyNotes.format': 'YYYY/YYYY-MM-DD' })['dailyNotes.format']).toBe(
      'YYYY/YYYY-MM-DD',
    )
    expect(sanitizeSettings({ 'dailyNotes.format': 'MM/DD/YYYY' })['dailyNotes.format']).toBe(
      'YYYY-MM-DD',
    )

    // EPUB paper tone whitelist (Issue #292)
    expect(DEFAULT_SETTINGS['epub.paperTone']).toBe('default')
    for (const tone of ['default', 'ivory', 'warm', 'sage']) {
      expect(sanitizeSettings({ 'epub.paperTone': tone })['epub.paperTone']).toBe(tone)
    }
    expect(sanitizeSettings({ 'epub.paperTone': 'sepia' })['epub.paperTone']).toBe('default')
    expect(sanitizeSettings({ 'epub.paperTone': 42 })['epub.paperTone']).toBe('default')

    // Terminal surface tone whitelist (Issue #301)
    expect(DEFAULT_SETTINGS['terminal.surfaceTone']).toBe('default')
    for (const tone of ['default', 'mist', 'slate']) {
      expect(sanitizeSettings({ 'terminal.surfaceTone': tone })['terminal.surfaceTone']).toBe(tone)
    }
    expect(sanitizeSettings({ 'terminal.surfaceTone': 'obsidian' })['terminal.surfaceTone']).toBe(
      'default',
    )
    expect(sanitizeSettings({ 'terminal.surfaceTone': 42 })['terminal.surfaceTone']).toBe('default')

    // Default preferred AI Agent target whitelist (Issue #336)
    expect(DEFAULT_SETTINGS['agent.defaultTarget']).toBe('lastActive')
    for (const target of ['lastActive', 'antigravity', 'codex']) {
      expect(sanitizeSettings({ 'agent.defaultTarget': target })['agent.defaultTarget']).toBe(
        target,
      )
    }
    expect(sanitizeSettings({ 'agent.defaultTarget': 'claude' })['agent.defaultTarget']).toBe(
      'lastActive',
    )
    expect(sanitizeSettings({ 'agent.defaultTarget': 99 })['agent.defaultTarget']).toBe(
      'lastActive',
    )
  })
  it('drops wrong-typed values', () => {
    const out = sanitizeSettings({
      language: 42,
      'theme.palette': 'cyber',
      'motion.slow': 'yes',
      'export.keepRawHtml': 1,
      'editor.focusParagraph': 'true',
      'editor.typewriterMode': 1,
      'editor.fontSize': 18,
      'editor.lineWidth': 'gigantic',
      'editor.tabSize': 4,
    })
    expect(out.language).toBe('system')
    expect(out['theme.palette']).toBe('pure')
    expect(out['motion.slow']).toBe(false)
    expect(out['export.keepRawHtml']).toBe(false)
    expect(out['editor.focusParagraph']).toBe(false)
    expect(out['editor.typewriterMode']).toBe(false)
    expect(out['editor.fontSize']).toBe('14')
    expect(out['editor.lineWidth']).toBe('standard')
    expect(out['editor.tabSize']).toBe('tab')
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

  it('applies orthogonal data-theme and data-palette and pairs system mode live (Issue #132)', () => {
    const dataset: Record<string, string | undefined> = {}
    const fakeDoc = { documentElement: { dataset } } as unknown as Document
    const listeners = new Set<() => void>()
    const fakeMq = {
      matches: false,
      addEventListener: (_type: string, cb: () => void) => {
        listeners.add(cb)
      },
      removeEventListener: (_type: string, cb: () => void) => {
        listeners.delete(cb)
      },
    } as unknown as MediaQueryList

    const changes: string[] = []
    const stop = applyThemeToDocument(
      'system',
      fakeDoc,
      fakeMq,
      (resolved) => changes.push(resolved),
      'pure',
    )
    expect(dataset.theme).toBe('light')
    expect(dataset.palette).toBe('pure')
    expect(changes).toEqual([])

    // Live OS switch to dark pairs pure -> True Black and fires callback
    ;(fakeMq as unknown as { matches: boolean }).matches = true
    for (const cb of listeners) cb()
    expect(dataset.theme).toBe('dark')
    expect(dataset.palette).toBe('pure')
    expect(changes).toEqual(['dark'])

    // Switching palette back to warm preserves current resolved theme
    applyPaletteToDocument('warm', fakeDoc)
    expect(dataset.palette).toBe('warm')
    expect(dataset.theme).toBe('dark')

    stop()
    expect(listeners.size).toBe(0)
  })

  it('writes data-code-theme onto documentElement for live code block theme switching (Issue #280)', () => {
    const dataset: Record<string, string | undefined> = {}
    const fakeDoc = { documentElement: { dataset } } as unknown as Document
    applyCodeBlockThemeToDocument('follow', fakeDoc)
    expect(dataset.codeTheme).toBe('follow')
    applyCodeBlockThemeToDocument('dark', fakeDoc)
    expect(dataset.codeTheme).toBe('dark')
  })

  it('writes data-epub-tone onto documentElement for live EPUB paper tone switching (Issue #292)', () => {
    const dataset: Record<string, string | undefined> = {}
    const fakeDoc = { documentElement: { dataset } } as unknown as Document
    for (const tone of ['default', 'ivory', 'warm', 'sage'] as const) {
      applyEpubPaperToneToDocument(tone, fakeDoc)
      expect(dataset.epubTone).toBe(tone)
    }
  })

  it('writes data-term-tone onto documentElement for live terminal surface tone switching (Issue #301)', () => {
    const dataset: Record<string, string | undefined> = {}
    const fakeDoc = { documentElement: { dataset } } as unknown as Document
    for (const tone of ['default', 'mist', 'slate'] as const) {
      applyTerminalSurfaceToneToDocument(tone, fakeDoc)
      expect(dataset.termTone).toBe(tone)
    }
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
    expect(resolveEditorFontSize('12')).toBe('12px')
    expect(resolveEditorFontSize('13')).toBe('13px')
    expect(resolveEditorFontSize('14')).toBe('14px')
    expect(resolveEditorFontSize('16')).toBe('16px')
    expect(resolveEditorFontSize('20')).toBe('20px')
    expect(resolveEditorLineWidth('narrow')).toBe('620px')
    expect(resolveEditorLineWidth('standard')).toBe('720px')
    expect(resolveEditorLineWidth('wide')).toBe('880px')
    expect(resolveEditorLineWidth('full')).toBe('100%')
  })

  it('resolves editor.tabSize to numeric space counts with safe fallback (Issue #136, #191)', () => {
    expect(DEFAULT_SETTINGS['editor.tabSize']).toBe('tab')
    expect(resolveEditorTabSize('2')).toBe(2)
    expect(resolveEditorTabSize('4')).toBe(4)
    expect(resolveEditorTabSize('8')).toBe(8)
    expect(resolveEditorTabSize('tab')).toBe(4)
    expect(resolveEditorTabSize('invalid' as never)).toBe(2)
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
