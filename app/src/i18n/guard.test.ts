// Guard test: user-visible text lives in the language packs. Flags CJK
// string literals in src/**/*.tsx? outside src/i18n/ and test files.
// Allowlisted: comments, pinyin keyword arrays (ASCII anyway), and files
// listed in ALLOW — each with a reason.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

const srcDir = join(__dirname, '..')
const files = walk(srcDir).filter((f) => !f.includes(join('i18n') + '/'))

/** Files allowed to contain CJK outside the packs, with reasons. */
const ALLOW: Record<string, string> = {
  // Sample document content for first run — document content is never
  // translated by design.
  'sampleDoc.ts': 'document content',
}

function stripCommentsAndBlankStrings(text: string): string {
  return text
    .replace(/\/\*[^]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '')
}

describe('i18n guard', () => {
  it('no CJK string literals outside src/i18n', () => {
    const offenders: string[] = []
    for (const f of files) {
      const base = f.split('/').pop() ?? ''
      if (ALLOW[base]) continue
      const text = stripCommentsAndBlankStrings(readFileSync(f, 'utf8'))
      const lines = text.split('\n')
      lines.forEach((line, i) => {
        // CJK inside a string literal or JSX text — but not inside comments
        // (stripped above). Pinyin keyword arrays are ASCII so never match.
        if (/[一-鿿]/.test(line)) {
          offenders.push(`${f}:${i + 1}: ${line.trim().slice(0, 80)}`)
        }
      })
    }
    expect(offenders).toEqual([])
  })
})
