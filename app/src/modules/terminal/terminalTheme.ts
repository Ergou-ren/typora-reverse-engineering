// Live 4-theme × 3-surface-tone ANSI 16-color palette reader & subscription for xterm.js
// (ADR 0010 §2.3 Decision 3A, Issues #162 & #301).
import type { ITheme } from '@xterm/xterm'
import { getSettings, subscribeSettings, type TerminalSurfaceTone } from '../../settings/store'

export const TERMINAL_FALLBACK_FONT =
  "ui-monospace, 'SF Mono', Menlo, Monaco, Consolas, 'PingFang SC', 'Hiragino Sans GB', monospace"

export type TerminalColorScheme = 'light' | 'dark'

type RequiredTerminalPalette = Required<
  Pick<
    ITheme,
    | 'background'
    | 'foreground'
    | 'cursor'
    | 'cursorAccent'
    | 'selectionBackground'
    | 'black'
    | 'red'
    | 'green'
    | 'yellow'
    | 'blue'
    | 'magenta'
    | 'cyan'
    | 'white'
    | 'brightBlack'
    | 'brightRed'
    | 'brightGreen'
    | 'brightYellow'
    | 'brightBlue'
    | 'brightMagenta'
    | 'brightCyan'
    | 'brightWhite'
  >
>

export const DEFAULT_LIGHT_THEME: RequiredTerminalPalette = {
  background: '#ffffff',
  foreground: '#1c1c21',
  cursor: '#3e6387',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(62, 99, 135, 0.16)',
  black: '#1c1c21',
  red: '#b91c1c',
  green: '#15803d',
  yellow: '#854d0e',
  blue: '#2f5275',
  magenta: '#7e22ce',
  cyan: '#0e7490',
  white: '#e4e4e7',
  brightBlack: '#52525b',
  brightRed: '#c81e1e',
  brightGreen: '#166534',
  brightYellow: '#713f12',
  brightBlue: '#4a6d8f',
  brightMagenta: '#6b21a8',
  brightCyan: '#155e75',
  brightWhite: '#ffffff',
}

export const DEFAULT_SLATE_THEME: RequiredTerminalPalette = {
  background: '#1e212b',
  foreground: '#e3e7f0',
  cursor: '#7fb2e0',
  cursorAccent: '#1e212b',
  selectionBackground: 'rgba(122, 174, 224, 0.24)',
  black: '#2b3040',
  red: '#f08a8a',
  green: '#7fd49b',
  yellow: '#e8c474',
  blue: '#84b4e0',
  magenta: '#c9a0e8',
  cyan: '#76ccd4',
  white: '#d5dbe8',
  brightBlack: '#969fb5',
  brightRed: '#f7a6a6',
  brightGreen: '#9ce3b4',
  brightYellow: '#f2d594',
  brightBlue: '#a3c8eb',
  brightMagenta: '#dabbf2',
  brightCyan: '#96dce3',
  brightWhite: '#f4f6fb',
}

function readVar(styles: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const val = styles?.getPropertyValue(name)?.trim()
  return val || fallback
}

function isSurfaceTone(value: string | undefined): value is TerminalSurfaceTone {
  return value === 'default' || value === 'mist' || value === 'slate'
}

/** Resolves the active terminal surface tone from `html[data-term-tone]` or settings store. */
export function readTerminalSurfaceTone(doc: Document = document): TerminalSurfaceTone {
  const domTone = doc.documentElement?.dataset.termTone
  if (isSurfaceTone(domTone)) return domTone
  return getSettings()['terminal.surfaceTone']
}

/**
 * Resolves active light/dark polarity (`COLORFGBG`) from `html[data-theme]`
 * and the active surface tone (`slate` is always a dark canvas even on light themes).
 */
export function readTerminalColorScheme(
  doc: Document = document,
  explicitTone?: TerminalSurfaceTone,
): TerminalColorScheme {
  const tone = explicitTone ?? readTerminalSurfaceTone(doc)
  if (tone === 'slate') return 'dark'
  return doc.documentElement?.dataset.theme === 'dark' ? 'dark' : 'light'
}

/** Reads the active `--term-*` tokens for the resolved theme & surface tone into an xterm `ITheme`. */
export function readTerminalTheme(
  doc: Document = document,
  explicitTone?: TerminalSurfaceTone,
): ITheme {
  const styles =
    typeof getComputedStyle === 'function' ? getComputedStyle(doc.documentElement) : null
  const tone = explicitTone ?? readTerminalSurfaceTone(doc)

  if (tone === 'slate') {
    return {
      background: readVar(styles, '--term-tone-slate-bg', DEFAULT_SLATE_THEME.background),
      foreground: readVar(styles, '--term-tone-slate-fg', DEFAULT_SLATE_THEME.foreground),
      cursor: readVar(styles, '--term-tone-slate-cursor', DEFAULT_SLATE_THEME.cursor),
      cursorAccent: readVar(
        styles,
        '--term-tone-slate-cursor-accent',
        DEFAULT_SLATE_THEME.cursorAccent,
      ),
      selectionBackground: readVar(
        styles,
        '--term-tone-slate-selection',
        DEFAULT_SLATE_THEME.selectionBackground,
      ),
      black: readVar(styles, '--term-slate-ansi-black', DEFAULT_SLATE_THEME.black),
      red: readVar(styles, '--term-slate-ansi-red', DEFAULT_SLATE_THEME.red),
      green: readVar(styles, '--term-slate-ansi-green', DEFAULT_SLATE_THEME.green),
      yellow: readVar(styles, '--term-slate-ansi-yellow', DEFAULT_SLATE_THEME.yellow),
      blue: readVar(styles, '--term-slate-ansi-blue', DEFAULT_SLATE_THEME.blue),
      magenta: readVar(styles, '--term-slate-ansi-magenta', DEFAULT_SLATE_THEME.magenta),
      cyan: readVar(styles, '--term-slate-ansi-cyan', DEFAULT_SLATE_THEME.cyan),
      white: readVar(styles, '--term-slate-ansi-white', DEFAULT_SLATE_THEME.white),
      brightBlack: readVar(
        styles,
        '--term-slate-ansi-bright-black',
        DEFAULT_SLATE_THEME.brightBlack,
      ),
      brightRed: readVar(styles, '--term-slate-ansi-bright-red', DEFAULT_SLATE_THEME.brightRed),
      brightGreen: readVar(
        styles,
        '--term-slate-ansi-bright-green',
        DEFAULT_SLATE_THEME.brightGreen,
      ),
      brightYellow: readVar(
        styles,
        '--term-slate-ansi-bright-yellow',
        DEFAULT_SLATE_THEME.brightYellow,
      ),
      brightBlue: readVar(styles, '--term-slate-ansi-bright-blue', DEFAULT_SLATE_THEME.brightBlue),
      brightMagenta: readVar(
        styles,
        '--term-slate-ansi-bright-magenta',
        DEFAULT_SLATE_THEME.brightMagenta,
      ),
      brightCyan: readVar(styles, '--term-slate-ansi-bright-cyan', DEFAULT_SLATE_THEME.brightCyan),
      brightWhite: readVar(
        styles,
        '--term-slate-ansi-bright-white',
        DEFAULT_SLATE_THEME.brightWhite,
      ),
    }
  }

  const bgVar = tone === 'mist' ? '--term-tone-mist-bg' : '--term-bg'
  const fgVar = tone === 'mist' ? '--term-tone-mist-fg' : '--term-fg'
  const cursorVar = tone === 'mist' ? '--term-tone-mist-cursor' : '--term-cursor'
  const cursorAccentVar =
    tone === 'mist' ? '--term-tone-mist-cursor-accent' : '--term-cursor-accent'
  const selectionVar = tone === 'mist' ? '--term-tone-mist-selection' : '--term-selection'

  return {
    background: readVar(styles, bgVar, DEFAULT_LIGHT_THEME.background),
    foreground: readVar(styles, fgVar, DEFAULT_LIGHT_THEME.foreground),
    cursor: readVar(styles, cursorVar, DEFAULT_LIGHT_THEME.cursor),
    cursorAccent: readVar(styles, cursorAccentVar, DEFAULT_LIGHT_THEME.cursorAccent),
    selectionBackground: readVar(styles, selectionVar, DEFAULT_LIGHT_THEME.selectionBackground),
    black: readVar(styles, '--term-ansi-black', DEFAULT_LIGHT_THEME.black),
    red: readVar(styles, '--term-ansi-red', DEFAULT_LIGHT_THEME.red),
    green: readVar(styles, '--term-ansi-green', DEFAULT_LIGHT_THEME.green),
    yellow: readVar(styles, '--term-ansi-yellow', DEFAULT_LIGHT_THEME.yellow),
    blue: readVar(styles, '--term-ansi-blue', DEFAULT_LIGHT_THEME.blue),
    magenta: readVar(styles, '--term-ansi-magenta', DEFAULT_LIGHT_THEME.magenta),
    cyan: readVar(styles, '--term-ansi-cyan', DEFAULT_LIGHT_THEME.cyan),
    white: readVar(styles, '--term-ansi-white', DEFAULT_LIGHT_THEME.white),
    brightBlack: readVar(styles, '--term-ansi-bright-black', DEFAULT_LIGHT_THEME.brightBlack),
    brightRed: readVar(styles, '--term-ansi-bright-red', DEFAULT_LIGHT_THEME.brightRed),
    brightGreen: readVar(styles, '--term-ansi-bright-green', DEFAULT_LIGHT_THEME.brightGreen),
    brightYellow: readVar(styles, '--term-ansi-bright-yellow', DEFAULT_LIGHT_THEME.brightYellow),
    brightBlue: readVar(styles, '--term-ansi-bright-blue', DEFAULT_LIGHT_THEME.brightBlue),
    brightMagenta: readVar(styles, '--term-ansi-bright-magenta', DEFAULT_LIGHT_THEME.brightMagenta),
    brightCyan: readVar(styles, '--term-ansi-bright-cyan', DEFAULT_LIGHT_THEME.brightCyan),
    brightWhite: readVar(styles, '--term-ansi-bright-white', DEFAULT_LIGHT_THEME.brightWhite),
  }
}

/** Resolves the monospace + CJK fallback font stack from `--mono-font`. */
export function resolveTerminalFontFamily(doc: Document = document): string {
  const styles =
    typeof getComputedStyle === 'function' ? getComputedStyle(doc.documentElement) : null
  return readVar(styles, '--mono-font', TERMINAL_FALLBACK_FONT)
}

/**
 * Subscribes to all 4-theme, system dark-mode, and 3-tone terminal surface changes
 * (both `settings/store` updates and `data-theme` / `data-palette` / `data-term-tone`
 * mutations on `<html>`).
 */
export function subscribeTerminalTheme(
  onThemeChange: (theme: ITheme, tone: TerminalSurfaceTone) => void,
  doc: Document = document,
): () => void {
  const notifyFromSettings = () => {
    const tone = getSettings()['terminal.surfaceTone']
    onThemeChange(readTerminalTheme(doc, tone), tone)
  }
  const notifyFromDom = () => {
    const tone = readTerminalSurfaceTone(doc)
    onThemeChange(readTerminalTheme(doc, tone), tone)
  }
  const unsubSettings = subscribeSettings(notifyFromSettings)

  let observer: MutationObserver | null = null
  if (typeof MutationObserver !== 'undefined' && doc.documentElement) {
    observer = new MutationObserver(() => notifyFromDom())
    observer.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette', 'data-term-tone'],
    })
  }

  return () => {
    unsubSettings()
    observer?.disconnect()
  }
}
