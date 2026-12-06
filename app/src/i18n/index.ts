// Locale resolution + lookup. No i18n library: zh is the key source of
// truth, en is type-checked against it. `t` interpolates `{name}` params;
// `tn` picks a `.one`/`.other` plural pair by count.

import zh from './zh'
import en from './en'

export type Locale = 'zh' | 'en'
export type Key = keyof typeof zh

const packs: Record<Locale, typeof zh> = { zh, en }

let current: Locale | null = null
const listeners = new Set<() => void>()

/** localStorage wins over navigator.language. The WORKBENCH_LANG dev
 * override arrives asynchronously via devConfig and is applied with
 * overrideLocale (never persisted). */
export function detectLocale(): Locale {
  try {
    const stored = globalThis.localStorage?.getItem('workbench.lang') ?? ''
    if (stored.startsWith('zh')) return 'zh'
    if (stored.startsWith('en')) return 'en'
  } catch {
    // no localStorage (tests) — fall through
  }
  const nav = globalThis.navigator?.language ?? 'en'
  return nav.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function getLocale(): Locale {
  if (current === null) current = detectLocale()
  return current
}

export function setLocale(locale: Locale): void {
  current = locale
  try {
    globalThis.localStorage?.setItem('workbench.lang', locale)
  } catch {
    // non-persistent contexts (tests) are fine
  }
  for (const fn of listeners) fn()
}

/** Applies the `language` setting: `system` re-detects from the
 * navigator; an explicit language pins it. Never persists (settings.json
 * is the store). */
export function applyLocaleSetting(lang: 'system' | 'zh' | 'en'): void {
  const locale: Locale = lang === 'system' ? detectLocale() : lang
  if (locale === current) return
  current = locale
  for (const fn of listeners) fn()
}

/** Dev override (WORKBENCH_LANG): applies without persisting. */
export function overrideLocale(lang: string | null): void {
  if (!lang) return
  const locale: Locale = lang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
  if (locale === current) return
  current = locale
  for (const fn of listeners) fn()
}

export function onLocaleChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Test hook: forget the cached locale so detectLocale runs again. */
export function resetLocaleForTests(): void {
  current = null
  listeners.clear()
}

export function t(key: Key, params?: Record<string, string | number>): string {
  let out: string = packs[getLocale()][key] ?? zh[key] ?? key
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      out = out.replaceAll(`{${name}}`, String(value))
    }
  }
  return out
}

/** Count-sensitive lookup: `tn('unit.files', 3)` uses `unit.files.other`;
 * count === 1 uses `unit.files.one`. The count is interpolated as `{count}`. */
export function tn(base: string, count: number, params?: Record<string, string | number>): string {
  const key = `${base}.${count === 1 ? 'one' : 'other'}` as Key
  return t(key, { ...params, count })
}

/** Active locale's Intl tag for date/time formatting. */
export function intlLocale(): string {
  return getLocale() === 'zh' ? 'zh-CN' : 'en-US'
}
