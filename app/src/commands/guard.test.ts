// Guard test: the dispatcher must stay the ONLY window keydown listener, and
// literal CM keymaps must not appear outside the commands system.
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

function isInCommandsDir(filePath: string, rootDir: string): boolean {
  const rootSegs = splitPathSegments(rootDir)
  const fileSegs = splitPathSegments(filePath)
  if (fileSegs.length <= rootSegs.length + 1) return false
  for (let i = 0; i < rootSegs.length; i++) {
    if (fileSegs[i] !== rootSegs[i]) return false
  }
  return fileSegs[rootSegs.length] === 'commands'
}

const srcDir = join(__dirname, '..')
const files = walk(srcDir)

describe('architecture guard', () => {
  it('excludes src/commands on Windows and POSIX paths without false matches', () => {
    const winRoot = 'D:\\repo\\app\\src'
    expect(isInCommandsDir('D:\\repo\\app\\src\\commands\\defaults.ts', winRoot)).toBe(true)
    expect(isInCommandsDir('D:\\repo\\app\\src\\commands\\sub\\helper.ts', winRoot)).toBe(true)
    expect(isInCommandsDir('D:\\repo\\app\\src\\commands-extra\\foo.ts', winRoot)).toBe(false)
    expect(isInCommandsDir('D:\\repo\\app\\src\\commands-helper.ts', winRoot)).toBe(false)
    expect(isInCommandsDir('D:\\repo\\app\\src\\modules\\commands\\foo.ts', winRoot)).toBe(false)

    const posixRoot = '/repo/app/src'
    expect(isInCommandsDir('/repo/app/src/commands/defaults.ts', posixRoot)).toBe(true)
    expect(isInCommandsDir('/repo/app/src/commands/sub/helper.ts', posixRoot)).toBe(true)
    expect(isInCommandsDir('/repo/app/src/commands-extra/foo.ts', posixRoot)).toBe(false)
    expect(isInCommandsDir('/repo/app/src/commands-helper.ts', posixRoot)).toBe(false)
    expect(isInCommandsDir('/repo/app/src/modules/commands/foo.ts', posixRoot)).toBe(false)
  })

  it('no window keydown listeners outside commands/dispatcher.ts', () => {
    const offenders: string[] = []
    for (const f of files) {
      if (f.endsWith(join('commands', 'dispatcher.ts'))) continue
      const text = readFileSync(f, 'utf8')
      // Window/document-level listeners only. Element-scoped keydown
      // listeners (e.g. the search panel's Enter/Escape handling on its own
      // inputs) are local widget keyboard UX, not keybinding paths, and do
      // not compete with the dispatcher.
      if (/(window|document)\.addEventListener\(\s*['"]keydown['"]/.test(text)) offenders.push(f)
    }
    expect(offenders).toEqual([])
  })

  it('no literal key bindings in keymap.of outside the commands system', () => {
    const offenders: string[] = []
    for (const f of files) {
      if (isInCommandsDir(f, srcDir)) continue
      const text = readFileSync(f, 'utf8')
      // ADR 0002 §2.6: the fixed base editing layer (standardKeymap, and the
      // markdown input-behavior keys Enter/Backspace) is not part of the
      // keybinding table; those keymap.of uses are sanctioned, as is the
      // block-entry arrow-key layer (blocks/arrowKeys.ts). closeBrackets'
      // keymap is referenced by name, not as a literal binding, so it never
      // matches the pattern below.
      const stripped = text
        .replace(/keymap\.of\(standardKeymap\)/g, '')
        .replace(/keymap\.of\(\[\{ key: 'Enter', run: hybridEnter \}\]\)/g, '')
        .replace(/keymap\.of\(\[[^]*?ArrowDown[^]*?\]\)/g, '')
      if (/keymap\.of\(\s*\[?\s*\{[^}]*key:/s.test(stripped)) offenders.push(f)
    }
    expect(offenders).toEqual([])
  })
})
