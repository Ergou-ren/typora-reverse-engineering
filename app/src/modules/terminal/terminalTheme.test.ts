// @vitest-environment jsdom
// Unit tests for 4-theme terminal ANSI 16-color token reader & live theme sync
// (ADR 0010 §2.3 Decision 3A, Issue #162).
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  DEFAULT_LIGHT_THEME,
  DEFAULT_SLATE_THEME,
  readTerminalColorScheme,
  readTerminalSurfaceTone,
  readTerminalTheme,
  resolveTerminalFontFamily,
  subscribeTerminalTheme,
  TERMINAL_FALLBACK_FONT,
} from './terminalTheme'
import { defaultCreateTerminal } from './card'
import { __setSettingsForTest } from '../../settings/store'

const tokensCss = readFileSync(resolve(__dirname, '../../tokens.css'), 'utf8')

describe('terminalTheme (4-theme ANSI 16-color sync)', () => {
  let styleEl: HTMLStyleElement

  beforeEach(() => {
    styleEl = document.createElement('style')
    styleEl.textContent = tokensCss
    document.head.appendChild(styleEl)
    delete document.documentElement.dataset.theme
    delete document.documentElement.dataset.palette
    delete document.documentElement.dataset.termTone
  })

  afterEach(() => {
    styleEl.remove()
    delete document.documentElement.dataset.theme
    delete document.documentElement.dataset.palette
    delete document.documentElement.dataset.termTone
    __setSettingsForTest({})
  })

  it('reads distinct complete ANSI 16-color palettes across all 4 themes', () => {
    // 1. Warm Light (:root)
    const warmLight = readTerminalTheme(document)
    expect(warmLight.background).toBe('#fffdf9')
    expect(warmLight.foreground).toBe('#2e2923')
    expect(warmLight.cursor).toBe('#934c22')
    expect(warmLight.blue).toBe('#2f5b7c')
    expect(warmLight.white).toBe('#e8e0d2')
    expect(warmLight.brightWhite).toBe('#faf7f0')

    // 2. Warm Dark ([data-theme="dark"])
    document.documentElement.dataset.theme = 'dark'
    const warmDark = readTerminalTheme(document)
    expect(warmDark.background).toBe('#231f19')
    expect(warmDark.foreground).toBe('#e8e0d2')
    expect(warmDark.cursor).toBe('#d9955f')
    expect(warmDark.white).toBe('#d6ccbc')
    expect(warmDark.brightWhite).toBe('#f5efe4')

    // 3. Pure White ([data-palette="pure"])
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.palette = 'pure'
    const pureLight = readTerminalTheme(document)
    expect(pureLight.background).toBe('#ffffff')
    expect(pureLight.foreground).toBe('#1c1c21')
    expect(pureLight.cursor).toBe('#3e6387')
    expect(pureLight.selectionBackground).toBe('rgba(62, 99, 135, 0.16)')
    expect(pureLight.brightBlue).toBe('#4a6d8f')
    expect(pureLight.white).toBe('#e4e4e7')
    expect(pureLight.brightWhite).toBe('#ffffff')

    // 3b. Pure White — Mist & Deep Slate surface tones (Issue #301)
    document.documentElement.dataset.termTone = 'mist'
    const pureMist = readTerminalTheme(document)
    expect(pureMist.background).toBe('#f7f8fa')
    expect(pureMist.foreground).toBe('#1c1c21')

    document.documentElement.dataset.termTone = 'slate'
    const pureSlate = readTerminalTheme(document)
    expect(pureSlate.background).toBe('#1e212b')
    expect(pureSlate.foreground).toBe('#e3e7f0')
    expect(pureSlate.cursor).toBe('#7fb2e0')
    expect(pureSlate.selectionBackground).toBe('rgba(122, 174, 224, 0.24)')
    expect(DEFAULT_SLATE_THEME.background).toBe('#1e212b')
    delete document.documentElement.dataset.termTone

    // 4. True Black ([data-palette="pure"][data-theme="dark"])
    document.documentElement.dataset.theme = 'dark'
    const pureDark = readTerminalTheme(document)
    expect(pureDark.background).toBe('#121215')
    expect(pureDark.foreground).toBe('#ededf0')
    expect(pureDark.cursor).toBe('#60a5fa')
    expect(pureDark.brightGreen).toBe('#86efac')
    expect(pureDark.white).toBe('#d4d4d8')
    expect(pureDark.brightWhite).toBe('#fafafa')

    // Fallback light theme keeps semantic light-gray / white for ANSI 7 & 15 (Issue #171).
    expect(DEFAULT_LIGHT_THEME.white).toBe('#e4e4e7')
    expect(DEFAULT_LIGHT_THEME.brightWhite).toBe('#ffffff')

    // Every theme must populate all 16 ANSI colors.
    const ansiKeys = [
      'black',
      'red',
      'green',
      'yellow',
      'blue',
      'magenta',
      'cyan',
      'white',
      'brightBlack',
      'brightRed',
      'brightGreen',
      'brightYellow',
      'brightBlue',
      'brightMagenta',
      'brightCyan',
      'brightWhite',
    ] as const
    for (const theme of [warmLight, warmDark, pureLight, pureDark]) {
      for (const k of ansiKeys) {
        expect(theme[k], `missing ANSI key ${k}`).toMatch(/^#/)
      }
    }
  })

  it('resolves --mono-font with CJK fallback', () => {
    const font = resolveTerminalFontFamily(document)
    expect(font).toContain('PingFang SC')
    expect(font).toContain('monospace')

    styleEl.remove()
    expect(resolveTerminalFontFamily(document)).toBe(TERMINAL_FALLBACK_FONT)
  })

  it('pushes live updates on settings changes and data-theme/data-palette/data-term-tone DOM mutations', async () => {
    const seen: Array<{ bg?: string; tone: string }> = []
    const unsub = subscribeTerminalTheme((theme, tone) => {
      seen.push({ bg: theme.background, tone })
    }, document)

    // Settings store change
    document.documentElement.dataset.theme = 'dark'
    __setSettingsForTest({ theme: 'dark', 'theme.palette': 'warm' })
    expect(seen.at(-1)).toEqual({ bg: '#231f19', tone: 'default' })

    // Direct DOM attribute mutation (e.g. OS prefers-color-scheme change)
    document.documentElement.dataset.palette = 'pure'
    await new Promise((r) => setTimeout(r, 0))
    expect(seen.at(-1)).toEqual({ bg: '#121215', tone: 'default' })

    // Direct data-term-tone DOM mutation in Pure Light (Issue #301)
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.termTone = 'slate'
    await new Promise((r) => setTimeout(r, 0))
    expect(seen.at(-1)).toEqual({ bg: '#1e212b', tone: 'slate' })

    // Settings store terminal.surfaceTone change
    __setSettingsForTest({
      theme: 'light',
      'theme.palette': 'pure',
      'terminal.surfaceTone': 'mist',
    })
    expect(seen.at(-1)).toEqual({ bg: '#f7f8fa', tone: 'mist' })

    const countBeforeUnsub = seen.length
    unsub()
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.termTone = 'default'
    __setSettingsForTest({ theme: 'light', 'theme.palette': 'pure' })
    await new Promise((r) => setTimeout(r, 0))
    expect(seen.length).toBe(countBeforeUnsub)
  })

  it('reads active colorScheme polarity from html[data-theme] and data-term-tone (Issue #301)', () => {
    expect(readTerminalSurfaceTone(document)).toBe('default')
    expect(readTerminalColorScheme(document)).toBe('light')
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.termTone = 'mist'
    expect(readTerminalSurfaceTone(document)).toBe('mist')
    expect(readTerminalColorScheme(document)).toBe('light')
    document.documentElement.dataset.termTone = 'slate'
    expect(readTerminalSurfaceTone(document)).toBe('slate')
    expect(readTerminalColorScheme(document)).toBe('dark')
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.dataset.termTone = 'default'
    expect(readTerminalColorScheme(document)).toBe('dark')
  })

  it('responds to OSC 10/11 queries with exact live RGB once before and after theme switch (real @xterm/xterm)', async () => {
    // jsdom lacks window.matchMedia used by xterm.js DomRenderer; provide a minimal stub.
    const origMatchMedia = window.matchMedia
    if (typeof window.matchMedia !== 'function') {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: (query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }),
      })
    }

    const host = document.createElement('div')
    document.body.appendChild(host)

    try {
      document.documentElement.dataset.palette = 'pure'
      document.documentElement.dataset.theme = 'light'
      const pureLight = readTerminalTheme(document)

      const { term } = defaultCreateTerminal({
        theme: pureLight,
        fontFamily: TERMINAL_FALLBACK_FONT,
        onWebLink: () => {},
      })
      term.open(host)

      const replies: string[] = []
      const sub = term.onData((data) => replies.push(data))

      // Write OSC 10 (fg) and OSC 11 (bg) queries in Pure White (#1c1c21 / #ffffff).
      await new Promise<void>((resolveWrite) => {
        ;(term as unknown as { write(d: string, cb?: () => void): void }).write(
          '\x1b]10;?\x07\x1b]11;?\x07',
          resolveWrite,
        )
      })
      expect(replies).toEqual([
        '\x1b]10;rgb:1c1c/1c1c/2121\x1b\\',
        '\x1b]11;rgb:ffff/ffff/ffff\x1b\\',
      ])

      // Live-switch theme to True Black (#ededf0 / #121215) without recreating Terminal.
      replies.length = 0
      document.documentElement.dataset.theme = 'dark'
      term.options.theme = readTerminalTheme(document)

      await new Promise<void>((resolveWrite) => {
        ;(term as unknown as { write(d: string, cb?: () => void): void }).write(
          '\x1b]10;?\x07\x1b]11;?\x07',
          resolveWrite,
        )
      })
      expect(replies).toEqual([
        '\x1b]10;rgb:eded/eded/f0f0\x1b\\',
        '\x1b]11;rgb:1212/1212/1515\x1b\\',
      ])

      sub.dispose()
      term.dispose()
    } finally {
      host.remove()
      if (origMatchMedia === undefined) {
        Reflect.deleteProperty(window, 'matchMedia')
      } else {
        Object.defineProperty(window, 'matchMedia', {
          configurable: true,
          writable: true,
          value: origMatchMedia,
        })
      }
    }
  })
})
