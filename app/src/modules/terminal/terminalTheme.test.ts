// @vitest-environment jsdom
// Unit tests for 4-theme terminal ANSI 16-color token reader & live theme sync
// (ADR 0010 §2.3 Decision 3A, Issue #162).
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  readTerminalTheme,
  resolveTerminalFontFamily,
  subscribeTerminalTheme,
  TERMINAL_FALLBACK_FONT,
} from './terminalTheme'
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

    // 2. Warm Dark ([data-theme="dark"])
    document.documentElement.dataset.theme = 'dark'
    const warmDark = readTerminalTheme(document)
    expect(warmDark.background).toBe('#231f19')
    expect(warmDark.foreground).toBe('#e8e0d2')
    expect(warmDark.cursor).toBe('#d9955f')
    expect(warmDark.brightWhite).toBe('#f5efe4')

    // 3. Pure White ([data-palette="pure"])
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.palette = 'pure'
    const pureLight = readTerminalTheme(document)
    expect(pureLight.background).toBe('#fafafa')
    expect(pureLight.foreground).toBe('#18181b')
    expect(pureLight.cursor).toBe('#2563eb')
    expect(pureLight.brightBlue).toBe('#2563eb')

    // 4. True Black ([data-palette="pure"][data-theme="dark"])
    document.documentElement.dataset.theme = 'dark'
    const pureDark = readTerminalTheme(document)
    expect(pureDark.background).toBe('#121215')
    expect(pureDark.foreground).toBe('#ededf0')
    expect(pureDark.cursor).toBe('#60a5fa')
    expect(pureDark.brightGreen).toBe('#86efac')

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
})
