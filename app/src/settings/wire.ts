// Wires the settings store into the app shell: loads settings.json,
// migrates the pre-7b localStorage language override once, then keeps the
// theme attribute and the locale in sync with every settings change
// (including edits made in the preferences window). Called by both the
// main window and the preferences window.

import {
  startSettings,
  subscribeSettings,
  getSettings,
  setSettings,
  applyThemeToDocument,
  applyCodeBlockThemeToDocument,
  applyEpubPaperToneToDocument,
  applyTerminalSurfaceToneToDocument,
  applyTypographyToDocument,
} from './store'
import { applyLocaleSetting } from '../i18n'
let stop: (() => void) | null = null

export async function wireSettings(): Promise<void> {
  if (stop) return
  await startSettings()

  // one-time migration of the 7a localStorage override
  try {
    const legacy = globalThis.localStorage?.getItem('workbench.lang')
    if (legacy) {
      const lang = legacy.startsWith('zh') ? 'zh' : 'en'
      globalThis.localStorage?.removeItem('workbench.lang')
      void setSettings({ language: lang })
    }
  } catch {
    // non-persistent contexts
  }

  const refreshMermaid = () => {
    // diagrams re-render with the new palette (no-op when never loaded)
    void import('../modules/markdown/mermaidrender')
      .then((m) => m.reinitializeMermaidTheme())
      .catch(() => {})
  }

  const applyAppearance = () => {
    const s = getSettings()
    applyCodeBlockThemeToDocument(s['editor.codeBlockTheme'])
    applyEpubPaperToneToDocument(s['epub.paperTone'])
    applyTerminalSurfaceToneToDocument(s['terminal.surfaceTone'])
    return applyThemeToDocument(s.theme, document, undefined, refreshMermaid, s['theme.palette'])
  }

  let stopTheme = applyAppearance()
  applyLocaleSetting(getSettings().language)
  applyTypographyToDocument(getSettings())
  const unsub = subscribeSettings(() => {
    stopTheme()
    stopTheme = applyAppearance()
    applyLocaleSetting(getSettings().language)
    applyTypographyToDocument(getSettings())
    refreshMermaid()
  })
  stop = () => {
    unsub()
    stopTheme()
  }
}
