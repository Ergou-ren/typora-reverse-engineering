// @vitest-environment jsdom
// Unit tests for 4-theme terminal ANSI 16-color token reader & live theme sync
// (ADR 0010 §2.3 Decision 3A, Issue #162).
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  DEFAULT_LIGHT_THEME,
  readTerminalColorScheme,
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
  })

  afterEach(() => {
    styleEl.remove()
    delete document.documentElement.dataset.theme
    delete document.documentElement.dataset.palette
    __setSettingsForTest({})
  })

  it('reads distinct complete ANSI 16-color palettes across all 4 themes', () => {
    // 1. Warm Light (:root)
    const warmLight = readTerminalTheme(document)
    expect(warmLight.background).toBe('#faf7f0')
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
    expect(pureLight.background).toBe('#fafafa')
    expect(pureLight.foreground).toBe('#18181b')
    expect(pureLight.cursor).toBe('#2563eb')
    expect(pureLight.brightBlue).toBe('#2563eb')
    expect(pureLight.white).toBe('#e4e4e7')
    expect(pureLight.brightWhite).toBe('#ffffff')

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

  it('pushes live updates on settings changes and data-theme/data-palette DOM mutations', async () => {
    const seen: string[] = []
    const unsub = subscribeTerminalTheme((theme) => {
      if (theme.background) seen.push(theme.background)
    }, document)

    // Settings store change
    document.documentElement.dataset.theme = 'dark'
    __setSettingsForTest({ theme: 'dark', 'theme.palette': 'warm' })
    expect(seen.at(-1)).toBe('#231f19')

    // Direct DOM attribute mutation (e.g. OS prefers-color-scheme change)
    document.documentElement.dataset.palette = 'pure'
    await new Promise((r) => setTimeout(r, 0))
    expect(seen.at(-1)).toBe('#121215')

    const countBeforeUnsub = seen.length
    unsub()
    document.documentElement.dataset.theme = 'light'
    __setSettingsForTest({ theme: 'light', 'theme.palette': 'pure' })
    await new Promise((r) => setTimeout(r, 0))
    expect(seen.length).toBe(countBeforeUnsub)
  })

  it('reads active colorScheme polarity from html[data-theme]', () => {
    expect(readTerminalColorScheme(document)).toBe('light')
    document.documentElement.dataset.theme = 'light'
    expect(readTerminalColorScheme(document)).toBe('light')
    document.documentElement.dataset.theme = 'dark'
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

      // Write OSC 10 (fg) and OSC 11 (bg) queries in Pure White (#18181b / #fafafa).
      await new Promise<void>((resolveWrite) => {
        ;(term as unknown as { write(d: string, cb?: () => void): void }).write(
          '\x1b]10;?\x07\x1b]11;?\x07',
          resolveWrite,
        )
      })
      expect(replies).toEqual([
        '\x1b]10;rgb:1818/1818/1b1b\x1b\\',
        '\x1b]11;rgb:fafa/fafa/fafa\x1b\\',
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
