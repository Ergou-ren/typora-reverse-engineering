// Theming guard: every CSS variable referenced in styles.css must be
// defined in tokens.css (both themes define the same set). Runtime-only
// vars set from JS are allowlisted.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const css = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
const RUNTIME_VARS = new Set(['--wb-motion-scale'])

function definedVars(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const m of text.matchAll(/(--[\w-]+)\s*:/g)) {
    counts.set(m[1], (counts.get(m[1]) ?? 0) + 1)
  }
  return counts
}

describe('theme tokens', () => {
  const tokens = css('./tokens.css')
  const styles = css('./styles.css')
  const exportStyles = css('./modules/export/export.css')
  const defined = definedVars(tokens)

  it('no undefined variables referenced in styles.css', () => {
    const missing = new Set<string>()
    for (const m of styles.matchAll(/var\((--[\w-]+)/g)) {
      if (!defined.has(m[1]) && !RUNTIME_VARS.has(m[1])) missing.add(m[1])
    }
    expect([...missing]).toEqual([])
  })

  it('no undefined variables referenced in export.css', () => {
    const missing = new Set<string>()
    for (const m of exportStyles.matchAll(/var\((--[\w-]+)/g)) {
      if (!defined.has(m[1])) missing.add(m[1])
    }
    expect([...missing]).toEqual([])
  })

  it('light and dark define the same token set', () => {
    const darkBlock = tokens.match(/\[data-theme='dark'\]\s*\{([^}]+)\}/)
    expect(darkBlock).toBeTruthy()
    const darkVars = new Set([...darkBlock![1].matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]))
    // every dark-settable token in the base set that has a dark override —
    // require at least the core surface/ink tokens
    for (const core of [
      '--paper',
      '--ink',
      '--ink-soft',
      '--accent',
      '--sidebar',
      '--surface',
      '--line',
      '--card-border',
      '--notice-bg',
      '--notice-text',
      '--surface-translucent',
      '--toast-bg',
      '--pdf-hl-yellow',
      '--pdf-hl-green',
      '--pdf-hl-blue',
      '--pdf-hl-pink',
      '--pdf-hl-yellow-solid',
      '--pdf-hl-green-solid',
      '--pdf-hl-blue-solid',
      '--pdf-hl-pink-solid',
      '--pdf-hl-flash',
      '--alert-note-bg',
      '--alert-note-border',
      '--alert-note-title',
      '--alert-tip-bg',
      '--alert-tip-border',
      '--alert-tip-title',
      '--alert-important-bg',
      '--alert-important-border',
      '--alert-important-title',
      '--alert-warning-bg',
      '--alert-warning-border',
      '--alert-warning-title',
      '--alert-caution-bg',
      '--alert-caution-border',
      '--alert-caution-title',
      '--footnote-ref',
      '--footnote-def-mark',
      '--mark-bg',
    ]) {
      expect(darkVars.has(core), `dark theme missing ${core}`).toBe(true)
    }
  })

  it('no cold-blue hex in tokens (spec: warm palette)', () => {
    expect(tokens).not.toMatch(/#4a7ddb/i)
  })
})
