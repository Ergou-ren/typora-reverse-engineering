// Regression guards for Issue #95: main window title-bar dragging requires
// least-privilege `core:window:allow-start-dragging` on `main` only, and no
// non-interactive overlay element may block `data-tauri-drag-region` hits.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readCombinedAppStyles } from './testUtils/readCombinedStyles'

interface CapabilityFile {
  identifier: string
  windows: string[]
  permissions: (string | { identifier: string })[]
}

const appDir = join(__dirname, '..')
const capabilitiesDir = join(appDir, 'src-tauri', 'capabilities')

function permissionId(entry: string | { identifier: string }): string {
  return typeof entry === 'string' ? entry : entry.identifier
}

describe('main window titlebar drag regression guards (Issue #95)', () => {
  it('grants core:window:allow-start-dragging exclusively to the main window', () => {
    const files = readdirSync(capabilitiesDir).filter((f) => f.endsWith('.json'))
    const caps = files.map(
      (f) => JSON.parse(readFileSync(join(capabilitiesDir, f), 'utf8')) as CapabilityFile,
    )

    const dragCaps = caps.filter((c) =>
      c.permissions.some((p) => permissionId(p) === 'core:window:allow-start-dragging'),
    )
    expect(dragCaps).toHaveLength(1)
    expect(dragCaps[0].windows).toEqual(['main'])

    // Least privilege: `default.json` (shared with preferences) must not grant start-dragging.
    const defaultCap = caps.find((c) => c.identifier === 'default')
    expect(defaultCap).toBeDefined()
    expect(
      defaultCap!.permissions.some((p) => permissionId(p) === 'core:window:allow-start-dragging'),
    ).toBe(false)
  })

  it('keeps .wb-titlestrip drag region unblocked and non-selectable with no duplicate rules', () => {
    const appTsx = readFileSync(join(appDir, 'src', 'App.tsx'), 'utf8')
    const stripMatch = /<div className="wb-titlestrip"([^>]*)>([\s\S]*?)<\/div>/.exec(appTsx)
    expect(stripMatch).not.toBeNull()
    expect(stripMatch![1]).toContain('data-tauri-drag-region')
    // No unused overlay spacer that intercepts clicks in the left 300px of the title bar.
    expect(stripMatch![2]).not.toContain('wb-titlestrip-leftspace')

    const css = readCombinedAppStyles()
    // Single consolidated `.wb-titlestrip` block (no duplicate definitions).
    const stripBlocks = css.match(/^\.wb-titlestrip\s*\{[\s\S]*?\}/gm) ?? []
    expect(stripBlocks).toHaveLength(1)
    expect(stripBlocks[0]).toContain('user-select: none')
    expect(stripBlocks[0]).toContain('-webkit-user-select: none')
    expect(stripBlocks[0]).not.toContain('-webkit-app-region')

    // `.wb-titlestrip-name` must stay click-through so dragging over the title works.
    const nameBlock = /^\.wb-titlestrip-name\s*\{[\s\S]*?\}/m.exec(css)
    expect(nameBlock).not.toBeNull()
    expect(nameBlock![0]).toContain('pointer-events: none')

    // Removed legacy blocking left-spacer CSS rule.
    expect(css).not.toContain('.wb-titlestrip-leftspace')
  })
})
