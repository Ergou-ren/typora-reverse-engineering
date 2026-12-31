// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createDomIcon, type DomIconName } from './domIcons'

describe('DOM SVG icon builder (Issue #68)', () => {
  const ALL_NAMES: DomIconName[] = [
    'arrow-up',
    'arrow-down',
    'arrow-up-right',
    'x',
    'chevron-down',
    'image-off',
    'check',
    'minus',
    'plus',
    'align-left',
    'align-center',
    'align-right',
    'rows-2-plus-bottom',
    'columns-2-plus-right',
    'panel-bottom-close',
    'panel-right-close',
    'table-properties',
    'copy',
    'trash',
    'sparkles',
    'clipboard-paste',
  ]

  it('creates CSP-safe SVG elements with unified viewBox, currentColor, and 1.75 strokeWidth', () => {
    for (const name of ALL_NAMES) {
      const svg = createDomIcon(name)
      expect(svg.tagName.toLowerCase()).toBe('svg')
      expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg')
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
      expect(svg.getAttribute('stroke')).toBe('currentColor')
      expect(svg.getAttribute('stroke-width')).toBe('1.75')
      expect(svg.getAttribute('aria-hidden')).toBe('true')
      expect(svg.getAttribute('data-icon')).toBe(name)
      expect(svg.children.length).toBeGreaterThan(0)
      expect(svg.outerHTML).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
    }
  })

  it('has removed legacy Unicode icon placeholders across UI components', () => {
    const files = [
      '../shell/Sidebar.tsx',
      '../shell/FileTreePanel.tsx',
      '../shell/stage/Stage.tsx',
      '../shell/shelf/Shelf.tsx',
      '../modules/markdown/find.ts',
      '../modules/markdown/hybridView.ts',
      '../modules/pdf/findPanel.ts',
    ]
    const legacyGlyphs = /[⌂⌕◫▤⇥🖻]/u
    for (const rel of files) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
      expect(src, `${rel} still contains legacy Unicode icon glyph`).not.toMatch(legacyGlyphs)
    }
  })
})
