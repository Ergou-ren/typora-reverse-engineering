// Shared test helper that recursively resolves CSS `@import` directives so
// every style/token/redline guard test covers modular `app/src/styles/*.css`
// shards with zero reduction in coverage (Issue #360).
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const IMPORT_RE = /^\s*@import\s+(?:url\(\s*)?(['"])([^'"]+)\1\s*\)?\s*;\s*$/gm

/**
 * Recursively reads a CSS entry file and expands relative `@import` statements
 * in exact cascade order.
 */
export function readCombinedCssFile(
  entryFilePath: string,
  visited: Set<string> = new Set(),
): string {
  const absPath = resolve(entryFilePath)
  if (visited.has(absPath)) {
    throw new Error(`Circular CSS @import detected: ${absPath}`)
  }
  visited.add(absPath)
  const dir = dirname(absPath)
  const raw = readFileSync(absPath, 'utf8')
  const expanded = raw.replace(IMPORT_RE, (fullMatch: string, _quote: string, target: string) => {
    if (!target.startsWith('.')) return fullMatch
    const childPath = resolve(dir, target)
    return readCombinedCssFile(childPath, visited)
  })
  visited.delete(absPath)
  return expanded
}

/**
 * Lists the resolved absolute paths of direct relative `@import` targets inside a CSS file.
 */
export function listDirectCssImports(entryFilePath: string): string[] {
  const absPath = resolve(entryFilePath)
  const dir = dirname(absPath)
  const raw = readFileSync(absPath, 'utf8')
  const results: string[] = []
  for (const m of raw.matchAll(IMPORT_RE)) {
    const target = m[2]
    if (target.startsWith('.')) {
      results.push(resolve(dir, target))
    }
  }
  return results
}

const APP_STYLES_ENTRY = resolve(__dirname, '../styles.css')

/**
 * Reads `app/src/styles.css` with all `@import './styles/*.css'` shards
 * concatenated in exact cascade order.
 */
export function readCombinedAppStyles(): string {
  return readCombinedCssFile(APP_STYLES_ENTRY)
}
