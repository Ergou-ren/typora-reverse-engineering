// Live 4-theme ANSI 16-color palette reader & subscription for xterm.js
// (ADR 0010 §2.3 Decision 3A, Issue #162).
import type { ITheme } from '@xterm/xterm'
import { subscribeSettings } from '../../settings/store'

export const TERMINAL_FALLBACK_FONT =
  "ui-monospace, 'SF Mono', Menlo, Monaco, Consolas, 'PingFang SC', 'Hiragino Sans GB', monospace"

export type TerminalColorScheme = 'light' | 'dark'

export const DEFAULT_LIGHT_THEME: Required<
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
> = {
  background: '#fafafa',
  foreground: '#18181b',
  cursor: '#2563eb',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(37, 99, 235, 0.18)',
  black: '#18181b',
  red: '#b91c1c',
  green: '#15803d',
  yellow: '#854d0e',
  blue: '#1d4ed8',
  magenta: '#7e22ce',
  cyan: '#0e7490',
  white: '#e4e4e7',
  brightBlack: '#52525b',
  brightRed: '#c81e1e',
  brightGreen: '#166534',
  brightYellow: '#713f12',
  brightBlue: '#2563eb',
  brightMagenta: '#6b21a8',
  brightCyan: '#155e75',
  brightWhite: '#ffffff',
}

function readVar(styles: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const val = styles?.getPropertyValue(name)?.trim()
  return val || fallback
}

/** Resolves active light/dark polarity from `doc.documentElement.dataset.theme`. */
export function readTerminalColorScheme(doc: Document = document): TerminalColorScheme {
  return doc.documentElement?.dataset.theme === 'dark' ? 'dark' : 'light'
}

/** Reads the active `--term-*` tokens from `doc.documentElement` into an xterm `ITheme`. */
export function readTerminalTheme(doc: Document = document): ITheme {
  const styles =
    typeof getComputedStyle === 'function' ? getComputedStyle(doc.documentElement) : null
  return {
    background: readVar(styles, '--term-bg', DEFAULT_LIGHT_THEME.background),
    foreground: readVar(styles, '--term-fg', DEFAULT_LIGHT_THEME.foreground),
    cursor: readVar(styles, '--term-cursor', DEFAULT_LIGHT_THEME.cursor),
    cursorAccent: readVar(styles, '--term-cursor-accent', DEFAULT_LIGHT_THEME.cursorAccent),
    selectionBackground: readVar(
      styles,
      '--term-selection',
      DEFAULT_LIGHT_THEME.selectionBackground,
    ),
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
 * Subscribes to all 4-theme & system dark-mode changes (both `settings/store`
 * updates and `data-theme` / `data-palette` mutations on `<html>`).
 */
export function subscribeTerminalTheme(
  onThemeChange: (theme: ITheme) => void,
  doc: Document = document,
): () => void {
  const notify = () => onThemeChange(readTerminalTheme(doc))
  const unsubSettings = subscribeSettings(notify)

  let observer: MutationObserver | null = null
  if (typeof MutationObserver !== 'undefined' && doc.documentElement) {
    observer = new MutationObserver(() => notify())
    observer.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette'],
    })
  }

  return () => {
    unsubSettings()
    observer?.disconnect()
  }
}
