// Guard test (Issue #70): ensures all business modules use the unified 4-level
// `notify` API rather than re-introducing untyped `showError`/`showStatus`/`showToast`.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

describe('unified notification API guard (Issue #70)', () => {
  it('has migrated all shell and module call sites off showError / showStatus / showToast', () => {
    const files = [
      '../App.tsx',
      '../shell/types.ts',
      '../shell/uiStore.ts',
      '../shell/shellCommands.ts',
      '../shell/cardManager.ts',
      '../shell/workspaceController.ts',
      '../shell/updaterController.ts',
      '../shell/shelf/Shelf.tsx',
      '../shell/stage/Stage.tsx',
      '../modules/markdown/card.ts',
      '../modules/markdown/editor.ts',
      '../modules/markdown/imageImport.ts',
      '../modules/markdown/richPaste.ts',
      '../modules/pdf/card.ts',
    ]
    for (const rel of files) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
      expect(src, `${rel} still references showError/showStatus/showToast`).not.toMatch(
        /\b(showError|showStatus|showToast)\b/,
      )
    }
  })

  it('has migrated the hardcoded image-drop message in imageImport.ts to i18n', () => {
    const src = readFileSync(
      fileURLToPath(new URL('../modules/markdown/imageImport.ts', import.meta.url)),
      'utf8',
    )
    expect(src).not.toContain('Only images can be dropped')
    expect(src).toContain("t('error.imageDropOnly')")
  })
})
