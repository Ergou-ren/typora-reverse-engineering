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

function splitPathSegments(filePath: string): string[] {
  return filePath.split(/[\\/]+/).filter(Boolean)
}

function isInI18nDir(filePath: string, rootDir: string): boolean {
  const rootSegs = splitPathSegments(rootDir)
  const fileSegs = splitPathSegments(filePath)
  if (fileSegs.length <= rootSegs.length + 1) return false
  for (let i = 0; i < rootSegs.length; i++) {
    if (fileSegs[i] !== rootSegs[i]) return false
  }
  return fileSegs[rootSegs.length] === 'i18n'
}

function baseFileName(filePath: string): string {
  const segs = splitPathSegments(filePath)
  return segs[segs.length - 1] ?? ''
}

/** Files allowed to contain CJK outside the packs, with reasons. */
const ALLOW: Record<string, string> = {
  // Sample document content for first run — document content is never
  // translated by design.
  'sampleDoc.ts': 'document content',
}

function isAllowedFile(filePath: string): boolean {
  return Boolean(ALLOW[baseFileName(filePath)])
}

const srcDir = join(__dirname, '..')
const files = walk(srcDir).filter((f) => !isInI18nDir(f, srcDir))

function stripCommentsAndBlankStrings(text: string): string {
  return text
    .replace(/\/\*[^]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '')
}

describe('i18n guard', () => {
  it('excludes src/i18n and matches ALLOW on Windows and POSIX paths', () => {
    const winRoot = 'D:\\repo\\app\\src'
    expect(isInI18nDir('D:\\repo\\app\\src\\i18n\\zh.ts', winRoot)).toBe(true)
    expect(isInI18nDir('D:\\repo\\app\\src\\i18n\\en.ts', winRoot)).toBe(true)
    expect(isInI18nDir('D:\\repo\\app\\src\\i18n-extra\\foo.ts', winRoot)).toBe(false)
    expect(isInI18nDir('D:\\repo\\app\\src\\App.tsx', winRoot)).toBe(false)
    expect(isInI18nDir('D:\\repo\\app\\src\\i18n.ts', winRoot)).toBe(false)
    expect(isAllowedFile('D:\\repo\\app\\src\\sampleDoc.ts')).toBe(true)
    expect(isAllowedFile('D:\\repo\\app\\src\\App.tsx')).toBe(false)

    const posixRoot = '/repo/app/src'
    expect(isInI18nDir('/repo/app/src/i18n/zh.ts', posixRoot)).toBe(true)
    expect(isInI18nDir('/repo/app/src/i18n/en.ts', posixRoot)).toBe(true)
    expect(isInI18nDir('/repo/app/src/i18n-extra/foo.ts', posixRoot)).toBe(false)
    expect(isInI18nDir('/repo/app/src/App.tsx', posixRoot)).toBe(false)
    expect(isInI18nDir('/repo/app/src/i18n.ts', posixRoot)).toBe(false)
    expect(isAllowedFile('/repo/app/src/sampleDoc.ts')).toBe(true)
    expect(isAllowedFile('/repo/app/src/App.tsx')).toBe(false)
  })

  it('no CJK string literals outside src/i18n', () => {
    const offenders: string[] = []
    for (const f of files) {
      if (isAllowedFile(f)) continue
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
