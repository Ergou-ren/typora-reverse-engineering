import { describe, it, expect } from 'vitest'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import zh from './i18n/zh'
import en from './i18n/en'

const APP_DIR = resolve(__dirname, '..')
const TAURI_DIR = resolve(APP_DIR, 'src-tauri')

describe('Pica branding, icon assets, and identifier boundary (Issue #123)', () => {
  const tauriConf = JSON.parse(readFileSync(resolve(TAURI_DIR, 'tauri.conf.json'), 'utf8')) as {
    productName: string
    identifier: string
    app: { windows: Array<{ title: string }> }
    bundle: { icon: string[] }
  }

  it('sets user-facing productName and window title to Pica while preserving dev.workbench.app identifier', () => {
    expect(tauriConf.productName).toBe('Pica')
    expect(tauriConf.app.windows[0]?.title).toBe('Pica')
    expect(tauriConf.identifier).toBe('dev.workbench.app')
  })

  it('declares icon.icns and all required desktop icons, and every declared asset exists and is non-empty', () => {
    const icons = tauriConf.bundle.icon
    expect(icons).toContain('icons/icon.icns')
    expect(icons).toContain('icons/icon.ico')
    expect(icons).toContain('icons/32x32.png')
    expect(icons).toContain('icons/128x128.png')
    expect(icons).toContain('icons/128x128@2x.png')
    expect(icons).toContain('icons/icon.png')

    for (const rel of icons) {
      const full = resolve(TAURI_DIR, rel)
      expect(statSync(full).size).toBeGreaterThan(0)
    }

    // Clean-room vector master and browser favicon must also exist and be valid SVGs.
    const masterSvg = readFileSync(resolve(TAURI_DIR, 'icons/pica-icon.svg'), 'utf8')
    expect(masterSvg).toContain('<svg')
    expect(masterSvg).toContain('#a65a2e')

    const faviconSvg = readFileSync(resolve(APP_DIR, 'public/favicon.svg'), 'utf8')
    expect(faviconSvg).toContain('<svg')

    const indexHtml = readFileSync(resolve(APP_DIR, 'index.html'), 'utf8')
    expect(indexHtml).toContain('<title>Pica</title>')
    expect(indexHtml).toContain('/favicon.svg')
  })

  it('uses Pica in localized zh/en menu, quit, recovery, and updater strings', () => {
    expect(zh['menu.app']).toBe('Pica')
    expect(zh['menu.about']).toContain('Pica')
    expect(zh['menu.hide']).toContain('Pica')
    expect(zh['cmd.app.quit']).toContain('Pica')
    expect(zh['dialog.recovery.message']).toContain('Pica')

    expect(en['menu.app']).toBe('Pica')
    expect(en['menu.about']).toBe('About Pica')
    expect(en['menu.hide']).toBe('Hide Pica')
    expect(en['cmd.app.quit']).toBe('Quit Pica')
    expect(en['dialog.recovery.message']).toContain('Pica')
    expect(en['updater.upToDate']).toBe('Pica is up to date')
  })

  it('preserves internal package and Cargo crate names (zero migration boundary)', () => {
    const pkg = JSON.parse(readFileSync(resolve(APP_DIR, 'package.json'), 'utf8')) as {
      name: string
    }
    expect(pkg.name).toBe('workbench')

    const cargoToml = readFileSync(resolve(TAURI_DIR, 'Cargo.toml'), 'utf8')
    expect(cargoToml).toMatch(/^name\s*=\s*"workbench"/m)
  })
})
