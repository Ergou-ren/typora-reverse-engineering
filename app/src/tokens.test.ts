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

function stripCssComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '')
}

function findHardcodedColors(text: string): string[] {
  const clean = stripCssComments(text)
  const hits: string[] = []
  for (const m of clean.matchAll(/(#(?:[0-9a-fA-F]{3,8})\b|rgba?\([^)]*\)|hsla?\([^)]*\))/g)) {
    hits.push(m[1])
  }
  return hits
}

function findLiteralFontSizes(text: string): string[] {
  const clean = stripCssComments(text)
  const hits: string[] = []
  for (const m of clean.matchAll(/font-size\s*:\s*([^;}\n]+)/g)) {
    const val = m[1].trim()
    // Allow token references and Markdown-relative `em` font sizes (e.g. 1.55em).
    if (
      val.startsWith('var(--text-') ||
      val.startsWith('var(--editor-') ||
      /^\d+(?:\.\d+)?em$/.test(val) ||
      val === 'inherit'
    ) {
      continue
    }
    hits.push(val)
  }
  return hits
}

const ALLOWED_LITERAL_RADII = new Set(['0', '50%', '9999px', '6px 12px', '6px 18px'])

function findLiteralBorderRadii(text: string): string[] {
  const clean = stripCssComments(text)
  const hits: string[] = []
  for (const m of clean.matchAll(
    /border(?:-(?:top|bottom)-(?:left|right))?-radius\s*:\s*([^;}\n]+)/g,
  )) {
    const val = m[1].trim()
    if (ALLOWED_LITERAL_RADII.has(val) || /^\d+(?:\.\d+)?em$/.test(val)) continue
    // Disallow any literal px/rem token in border-radius (must use var(--radius...)).
    if (/\b\d+(?:\.\d+)?(?:px|rem)\b/.test(val)) {
      hits.push(val)
    }
  }
  return hits
}

function findLiteralDurations(text: string): string[] {
  const clean = stripCssComments(text)
  const hits: string[] = []
  for (const m of clean.matchAll(/\b(\d+(?:\.\d+)?ms)\b/g)) {
    hits.push(m[1])
  }
  for (const decl of clean.matchAll(/(?:transition|animation)\s*:[^;}\n]+/g)) {
    for (const m of decl[0].matchAll(/\b(\d+(?:\.\d+)?s)\b/g)) {
      hits.push(m[1])
    }
  }
  return hits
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

  it('all four theme blocks define the complete core token set (Issue #132)', () => {
    const pureDarkMatch = tokens.match(/\[data-palette='pure'\]\[data-theme='dark'\]\s*\{([^}]+)\}/)
    const pureLightMatch = tokens.match(/(?:^|\n)\[data-palette='pure'\]\s*\{([^}]+)\}/)
    const warmDarkMatch = tokens.match(/(?:^|\n)\[data-theme='dark'\]\s*\{([^}]+)\}/)
    const warmLightSrc = tokens
      .replace(/\[data-palette='pure'\]\[data-theme='dark'\]\s*\{[^}]+\}/, '')
      .replace(/\[data-palette='pure'\]\s*\{[^}]+\}/, '')
      .replace(/\[data-theme='dark'\]\s*\{[^}]+\}/, '')

    expect(warmDarkMatch).toBeTruthy()
    expect(pureLightMatch).toBeTruthy()
    expect(pureDarkMatch).toBeTruthy()

    const varsOf = (body: string) =>
      new Set([...stripCssComments(body).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]))

    const blocks: readonly [string, Set<string>][] = [
      ['warm-light', varsOf(warmLightSrc)],
      ['warm-dark', varsOf(warmDarkMatch![1])],
      ['pure-light', varsOf(pureLightMatch![1])],
      ['pure-dark', varsOf(pureDarkMatch![1])],
    ]

    const requiredCore = [
      '--paper',
      '--paper-raised',
      '--ink',
      '--ink-soft',
      '--ink-faint',
      '--accent',
      '--accent-soft',
      '--rule',
      '--code-bg',
      '--code-keyword',
      '--code-string',
      '--code-comment',
      '--code-number',
      '--code-type',
      '--code-invalid',
      '--sidebar',
      '--surface',
      '--surface-2',
      '--ink-2',
      '--ink-3',
      '--ink-4',
      '--line',
      '--line-2',
      '--accent-soft-panel',
      '--hover',
      '--card-border',
      '--notice-bg',
      '--notice-text',
      '--surface-translucent',
      '--surface-translucent-strong',
      '--toast-bg',
      '--toast-text',
      '--pdf-page-bg',
      '--pdf-page-shadow',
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
      '--codeblock-bg',
      '--codeblock-btn-bg',
      '--codeblock-btn-hover-bg',
      '--codeblock-btn-fg',
      '--dialog-backdrop',
      '--ok',
      '--danger',
      '--selection-bg',
      '--selection-bg-unfocused',
      '--search-match-bg',
      '--search-match-selected-bg',
      '--search-hit-bg',
      '--search-flash-bg',
      '--active-line-bg',
      '--shadow',
      '--shadow-focus',
      '--shadow-card-focus',
      '--shadow-sm',
      '--shadow-md',
      '--shadow-popover',
      '--shadow-modal',
      '--shadow-lift',
    ]

    for (const [themeName, varSet] of blocks) {
      for (const core of requiredCore) {
        expect(varSet.has(core), `${themeName} theme missing ${core}`).toBe(true)
      }
    }
  })

  it('no cold-blue hex in warm palette blocks while pure palette uses cobalt accents (Issue #132)', () => {
    const warmOnly = tokens
      .replace(/\[data-palette='pure'\]\[data-theme='dark'\]\s*\{[^}]+\}/g, '')
      .replace(/\[data-palette='pure'\]\s*\{[^}]+\}/g, '')
    expect(warmOnly).not.toMatch(/#4a7ddb/i)
    expect(warmOnly).not.toMatch(/#2563eb/i)
    expect(tokens).toMatch(/\[data-palette='pure'\]\s*\{[^}]*--accent:\s*#2563eb/i)
    expect(tokens).toMatch(
      /\[data-palette='pure'\]\[data-theme='dark'\]\s*\{[^}]*--accent:\s*#60a5fa/i,
    )
  })

  it('codeblock preview styles follow Issue #112 (lighter bg, header divider kept, no bottom rule, lang pill & transparent copy)', () => {
    // Light & dark themes both define all 4 codeblock preview tokens (count >= 2)
    for (const v of [
      '--codeblock-bg',
      '--codeblock-btn-bg',
      '--codeblock-btn-hover-bg',
      '--codeblock-btn-fg',
      '--ok',
      '--danger',
      '--selection-bg',
      '--selection-bg-unfocused',
      '--search-match-bg',
      '--search-match-selected-bg',
      '--search-hit-bg',
      '--search-flash-bg',
      '--active-line-bg',
      '--shadow-card-focus',
      '--shadow-sm',
      '--shadow-md',
      '--shadow-popover',
      '--shadow-modal',
      '--shadow-lift',
    ]) {
      expect(defined.get(v), `expected light + dark definition for ${v}`).toBeGreaterThanOrEqual(2)
    }

    const blockRule = styles.match(/\.wb-codeblock\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(blockRule).toContain('var(--codeblock-bg)')

    const headerRule = styles.match(/\.wb-fence-header\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(headerRule).toMatch(/border-bottom\s*:\s*1px solid var\(--rule\)/)
    expect(headerRule).toMatch(/margin-top\s*:\s*[1-9]\d*(?:\.\d+)?px/)

    const btnSharedRule =
      styles.match(/\.wb-fence-header-lang,\s*\.wb-fence-copy-btn\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(btnSharedRule).toContain('var(--codeblock-btn-fg)')

    const langBtnRule = styles.match(/\}\s*\.wb-fence-header-lang\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(langBtnRule).toContain('var(--codeblock-btn-bg)')

    const copyBtnRule = styles.match(/\}\s*\.wb-fence-copy-btn\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(copyBtnRule).toMatch(/background\s*:\s*transparent/)

    const btnHoverRule =
      styles.match(
        /\.wb-fence-header-lang:hover,\s*\.wb-fence-copy-btn:hover\s*\{([^}]+)\}/,
      )?.[1] ?? ''
    expect(btnHoverRule).toContain('var(--codeblock-btn-hover-bg)')

    const closeRule = styles.match(/\.wb-fence-close\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(closeRule).not.toContain('linear-gradient')
    expect(closeRule).not.toContain('border-bottom')
  })

  it('adjacent code blocks use CM6-safe transparent border-top gap without vertical margin (Issue #114)', () => {
    const blockRule = styles.match(/(?:^|\n)\.wb-codeblock\s*\{([^}]+)\}/)?.[1] ?? ''
    const firstRule = styles.match(/(?:^|\n)\.wb-codeblock-first\s*\{([^}]+)\}/)?.[1] ?? ''
    const adjacentRule =
      styles.match(/\.wb-codeblock-last\s*\+\s*\.wb-codeblock-first\s*\{([^}]+)\}/)?.[1] ?? ''
    const lastRule = styles.match(/(?:^|\n)\.wb-codeblock-last\s*\{([^}]+)\}/)?.[1] ?? ''

    // Transparent border-top + padding-box clip on first line, widened when adjacent
    expect(firstRule).toMatch(/border-top\s*:\s*[1-9]\d*(?:\.\d+)?px\s+solid\s+transparent/)
    expect(firstRule).toMatch(/background-clip\s*:\s*padding-box/)
    expect(firstRule).toMatch(/border-top-left-radius\s*:\s*6px\s+12px/)
    expect(firstRule).toMatch(/border-top-right-radius\s*:\s*6px\s+12px/)

    expect(adjacentRule).toMatch(/border-top(?:-width)?\s*:\s*12px/)
    expect(adjacentRule).toMatch(/border-top-left-radius\s*:\s*6px\s+18px/)
    expect(adjacentRule).toMatch(/border-top-right-radius\s*:\s*6px\s+18px/)

    // Never add vertical margin on .cm-line codeblock classes (breaks CM6 HeightMap)
    for (const [name, rule] of [
      ['.wb-codeblock', blockRule],
      ['.wb-codeblock-first', firstRule],
      ['.wb-codeblock-last + .wb-codeblock-first', adjacentRule],
      ['.wb-codeblock-last', lastRule],
    ]) {
      expect(rule, `${name} must not set margin`).not.toMatch(/\bmargin(?:-top|-bottom)?\s*:/)
    }

    // Never add border-bottom on .wb-codeblock-last (compresses .wb-fence-close under border-box)
    expect(lastRule).not.toMatch(/\bborder-bottom(?:-width|-style|-color)?\s*:/)
  })

  it('wide table styles keep horizontal scroll inside .wb-table and wrap cells cleanly (Issue #62)', () => {
    const cmContent = styles.match(/(?:^|\n)\.cm-content\s*\{([^}]+)\}/)?.[1] ?? ''
    const tableWrap = styles.match(/(?:^|\n)\.wb-table\s*\{([^}]+)\}/)?.[1] ?? ''
    const tableGrid = styles.match(/(?:^|\n)\.wb-table-grid\s*\{([^}]+)\}/)?.[1] ?? ''
    const tableCell = styles.match(/(?:^|\n)\.wb-table-cell\s*\{([^}]+)\}/)?.[1] ?? ''

    expect(cmContent).toMatch(/min-width\s*:\s*0/)
    expect(tableWrap).toMatch(/overflow-x\s*:\s*auto/)
    expect(tableWrap).toMatch(/max-width\s*:\s*100%/)
    expect(tableGrid).toMatch(/table-layout\s*:\s*fixed/)
    expect(tableGrid).not.toMatch(/max-width\s*:\s*100%/)
    expect(tableCell).toMatch(/overflow-wrap\s*:\s*break-word/)
  })

  it('focus mode CSS keeps hidden split branches mounted without display:none and uses spec margins (Issue #63)', () => {
    const stageRule = styles.match(/\.wb-focus-mode\s+\.wb-stage\s*\{([^}]+)\}/)?.[1] ?? ''
    const hiddenRule =
      styles.match(
        /\.wb-focus-mode\s+\.wb-split-a\.wb-focus-hidden,\s*\.wb-focus-mode\s+\.wb-split-b\.wb-focus-hidden\s*\{([^}]+)\}/,
      )?.[1] ?? ''
    const cardRule =
      styles.match(
        /\.wb-focus-mode\s+\.wb-card,\s*\.wb-focus-mode\s+\.wb-card\.focused\s*\{([^}]+)\}/,
      )?.[1] ?? ''

    expect(stageRule).toContain('max(24px, 12vw)')
    expect(hiddenRule).toMatch(/visibility\s*:\s*hidden/)
    expect(hiddenRule).not.toMatch(/display\s*:\s*none/)
    expect(cardRule).toMatch(/border-color\s*:\s*transparent/)
    expect(cardRule).toMatch(/box-shadow\s*:\s*none/)
  })

  it('forbids hardcoded colors, literal px/rem font sizes, border radii, and motion durations in styles.css (Issue #66)', () => {
    expect(findHardcodedColors(styles)).toEqual([])
    expect(findLiteralFontSizes(styles)).toEqual([])
    expect(findLiteralBorderRadii(styles)).toEqual([])
    expect(findLiteralDurations(styles)).toEqual([])
  })

  it('style rule guards reject newly introduced hardcoded values while allowing documented exceptions (Issue #66)', () => {
    expect(findHardcodedColors('.x { color: #b33; background: rgba(0, 0, 0, 0.2); }')).toEqual([
      '#b33',
      'rgba(0, 0, 0, 0.2)',
    ])
    expect(findHardcodedColors('/* #fff rgba(1,2,3,0.4) */ .x { color: var(--ink); }')).toEqual([])

    expect(findLiteralFontSizes('.a { font-size: 13px; } .b { font-size: 0.78rem; }')).toEqual([
      '13px',
      '0.78rem',
    ])
    expect(
      findLiteralFontSizes('.h1 { font-size: 1.55em; } .ui { font-size: var(--text-ui); }'),
    ).toEqual([])

    expect(
      findLiteralBorderRadii('.a { border-radius: 6px; } .b { border-top-left-radius: 4px; }'),
    ).toEqual(['6px', '4px'])
    expect(
      findLiteralBorderRadii(
        '.dot { border-radius: 50%; } .pill { border-radius: 9999px; } .code { border-top-left-radius: 6px 12px; border-top-right-radius: 6px 18px; } .card { border-radius: var(--radius-card); }',
      ),
    ).toEqual([])

    expect(
      findLiteralDurations('.a { transition: opacity 150ms ease; animation: x 0.4s linear; }'),
    ).toEqual(['150ms', '0.4s'])
    expect(findLiteralDurations('.a { transition: opacity var(--dur-fast) ease; }')).toEqual([])
  })

  it('block HTML container resets white-space to normal while raw editing keeps pre-wrap (Issue #66)', () => {
    const containerRule = styles.match(/(?:^|\n)\.wb-blockhtml\s*\{([^}]+)\}/)?.[1] ?? ''
    const rawRule = styles.match(/(?:^|\n)\.wb-blockhtml-raw\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(containerRule).toMatch(/white-space\s*:\s*normal/)
    expect(rawRule).toMatch(/white-space\s*:\s*pre-wrap/)
  })

  it('editor typography uses tokens, keeps export.css aligned, and avoids vertical margin on heading .cm-line rules (Issue #67)', () => {
    for (const v of [
      '--editor-font-size',
      '--editor-line-height',
      '--editor-line-width',
      '--editor-source-font-size',
      '--editor-source-line-height',
    ]) {
      expect(defined.has(v), `missing token ${v}`).toBe(true)
    }

    const cardCol = styles.match(/\.wb-card-content\s+\.wb-editor-column\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(cardCol).toContain('var(--editor-line-width)')

    // Headings on .cm-line must never use vertical margin (breaks CM6 HeightMap)
    for (const h of ['.wb-h1', '.wb-h2', '.wb-h3', '.wb-h4', '.wb-h5', '.wb-h6']) {
      const rule = styles.match(new RegExp(`(?:^|\\n)\\${h}\\s*\\{([^}]+)\\}`))?.[1] ?? ''
      expect(rule, `${h} must not set margin`).not.toMatch(/\bmargin(?:-top|-bottom)?\s*:/)
    }

    // Export CSS consumes the same editor typography tokens (ADR 0006)
    const exportRoot = exportStyles.match(/(?:^|\n)\.wb-export\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(exportRoot).toContain('var(--editor-line-width)')
    expect(exportRoot).toContain('var(--editor-font-size)')
    expect(exportRoot).toContain('var(--editor-line-height)')
  })

  it('dark theme declares color-scheme, token-based CM6 selection/search highlights, and dialog backdrop (Issue #71)', () => {
    expect(styles).toMatch(/:root\s*\{[^}]*color-scheme\s*:\s*light/)
    expect(styles).toMatch(/\[data-theme='dark'\]\s*\{[^}]*color-scheme\s*:\s*dark/)
    expect(styles).toMatch(
      /\.cm-editor\s+\.cm-selectionBackground\s*\{[^}]*var\(--selection-bg-unfocused\)/,
    )
    expect(styles).toMatch(
      /\.cm-selectionLayer\s+\.cm-selectionBackground\s*\{[^}]*var\(--selection-bg\)/,
    )
    expect(styles).toMatch(/\.cm-editor\s+\.cm-searchMatch\s*\{[^}]*var\(--search-match-bg\)/)
    expect(styles).toMatch(
      /\.cm-editor\s+\.cm-searchMatch\.cm-searchMatch-selected\s*\{[^}]*var\(--search-match-selected-bg\)/,
    )
    expect(styles).toMatch(/\.cm-editor\s+\.cm-panels\s*\{[^}]*var\(--paper-raised\)/)
    expect(styles).toMatch(/\.cm-editor\s+\.cm-panels-top\s*\{[^}]*border-bottom\s*:\s*none/)
    expect(styles).toMatch(/\.wb-palbackdrop\s*\{[^}]*background\s*:\s*var\(--dialog-backdrop\)/)
    expect(styles).toMatch(/\.wb-alert-header\s*\{[^}]*display\s*:\s*inline-flex/)
    expect(styles).not.toMatch(/\.wb-checkbox:checked\s*\{[^}]*stroke='white'/)
    expect(exportStyles).toMatch(/::selection\s*\{[^}]*var\(--selection-bg\)/)
    const indexHtml = css('../index.html')
    expect(indexHtml).toMatch(/<html[^>]*data-palette="pure"[^>]*data-theme="light"/)
  })

  it('meets WCAG 2.1 AA contrast ratios across all 4 theme blocks (4 × 64 = 256 pairs, Issues #71 & #132)', () => {
    type Rgba = [number, number, number, number]

    const parseThemeMap = (block: string): Map<string, string> => {
      const map = new Map<string, string>()
      for (const m of stripCssComments(block).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
        map.set(m[1], m[2].trim())
      }
      return map
    }

    const pureDarkMatch = tokens.match(/\[data-palette='pure'\]\[data-theme='dark'\]\s*\{([^}]+)\}/)
    const pureLightMatch = tokens.match(/(?:^|\n)\[data-palette='pure'\]\s*\{([^}]+)\}/)
    const warmDarkMatch = tokens.match(/(?:^|\n)\[data-theme='dark'\]\s*\{([^}]+)\}/)
    expect(warmDarkMatch).toBeTruthy()
    expect(pureLightMatch).toBeTruthy()
    expect(pureDarkMatch).toBeTruthy()

    const warmLightSrc = tokens
      .replace(/\[data-palette='pure'\]\[data-theme='dark'\]\s*\{[^}]+\}/, '')
      .replace(/\[data-palette='pure'\]\s*\{[^}]+\}/, '')
      .replace(/\[data-theme='dark'\]\s*\{[^}]+\}/, '')
    const warmLightVars = parseThemeMap(warmLightSrc)
    const warmDarkVars = new Map([...warmLightVars, ...parseThemeMap(warmDarkMatch![1])])
    const pureLightVars = new Map([...warmLightVars, ...parseThemeMap(pureLightMatch![1])])
    const pureDarkVars = new Map([...pureLightVars, ...parseThemeMap(pureDarkMatch![1])])

    const parseColor = (raw: string): Rgba => {
      const s = raw.trim()
      if (s.startsWith('#')) {
        let hex = s.slice(1)
        if (hex.length === 3) {
          hex = hex
            .split('')
            .map((c) => c + c)
            .join('')
        }
        return [
          parseInt(hex.slice(0, 2), 16),
          parseInt(hex.slice(2, 4), 16),
          parseInt(hex.slice(4, 6), 16),
          1,
        ]
      }
      const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/)
      if (!m) throw new Error(`Unsupported color token format: ${raw}`)
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1]
    }

    const composite = (fg: Rgba, bg: Rgba): Rgba => {
      const a = fg[3]
      return [
        fg[0] * a + bg[0] * (1 - a),
        fg[1] * a + bg[1] * (1 - a),
        fg[2] * a + bg[2] * (1 - a),
        1,
      ]
    }

    const relLuminance = ([r, g, b]: Rgba): number => {
      const linear = (c: number) => {
        const s = c / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }

    const contrastRatio = (
      vars: Map<string, string>,
      fgToken: string,
      bgToken: string,
      baseBgToken?: string,
    ): number => {
      const rawFg = vars.get(fgToken)
      const rawBg = vars.get(bgToken)
      if (!rawFg) throw new Error(`Missing fg token ${fgToken}`)
      if (!rawBg) throw new Error(`Missing bg token ${bgToken}`)
      let bg = parseColor(rawBg)
      if (bg[3] < 1) {
        const rawBase = baseBgToken ? vars.get(baseBgToken) : undefined
        if (!rawBase) throw new Error(`Translucent bg ${bgToken} requires baseBgToken`)
        bg = composite(bg, parseColor(rawBase))
      }
      let fg = parseColor(rawFg)
      if (fg[3] < 1) fg = composite(fg, bg)
      const l1 = relLuminance(fg)
      const l2 = relLuminance(bg)
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
    }

    // [fgToken, bgToken, minRatio, optionalBaseBgForTranslucentBg]
    const pairs: readonly [string, string, number, string?][] = [
      // Body & primary text across all surfaces (WCAG AA >= 4.5:1)
      ['--ink', '--surface', 4.5],
      ['--ink', '--paper', 4.5],
      ['--ink', '--paper-raised', 4.5],
      ['--ink', '--sidebar', 4.5],
      ['--ink', '--code-bg', 4.5],
      ['--ink', '--codeblock-bg', 4.5],
      ['--ink', '--mark-bg', 4.5],
      ['--ink', '--selection-bg', 4.5, '--surface'],
      ['--ink', '--search-match-bg', 4.5, '--surface'],
      ['--ink', '--search-match-selected-bg', 4.5, '--surface'],
      ['--ink', '--search-hit-bg', 4.5, '--sidebar'],
      ['--ink', '--accent-soft-panel', 4.5],
      // Secondary & muted UI text (WCAG AA >= 4.5:1)
      ['--ink-2', '--surface', 4.5],
      ['--ink-2', '--sidebar', 4.5],
      ['--ink-2', '--paper', 4.5],
      ['--ink-2', '--paper-raised', 4.5],
      ['--ink-soft', '--surface', 4.5],
      ['--ink-soft', '--paper', 4.5],
      ['--ink-soft', '--paper-raised', 4.5],
      ['--ink-3', '--surface', 4.5],
      ['--ink-3', '--sidebar', 4.5],
      ['--ink-3', '--paper', 4.5],
      ['--ink-3', '--paper-raised', 4.5],
      ['--ink-3', '--surface-2', 4.5],
      // Syntax marks & subtle UI boundaries (WCAG AA non-text / large >= 3.0:1)
      ['--ink-faint', '--surface', 3.0],
      ['--ink-faint', '--paper', 3.0],
      ['--ink-faint', '--code-bg', 3.0],
      ['--ink-faint', '--codeblock-bg', 3.0],
      // Links, active states, primary & danger buttons (WCAG AA >= 4.5:1)
      ['--accent', '--surface', 4.5],
      ['--accent', '--paper', 4.5],
      ['--accent', '--paper-raised', 4.5],
      ['--accent', '--sidebar', 4.5],
      ['--accent', '--accent-soft-panel', 4.5],
      ['--surface', '--accent', 4.5],
      ['--surface', '--danger', 4.5],
      ['--accent-soft', '--surface', 3.0],
      ['--ok', '--paper-raised', 3.0],
      ['--danger', '--surface', 4.5],
      ['--danger', '--sidebar', 4.5],
      ['--danger', '--paper-raised', 4.5],
      // Syntax highlighting & codeblock chrome (WCAG AA >= 4.5:1)
      ['--code-keyword', '--codeblock-bg', 4.5],
      ['--code-string', '--codeblock-bg', 4.5],
      ['--code-comment', '--codeblock-bg', 4.5],
      ['--code-number', '--codeblock-bg', 4.5],
      ['--code-type', '--codeblock-bg', 4.5],
      ['--code-invalid', '--codeblock-bg', 4.5],
      ['--code-invalid', '--surface', 4.5],
      ['--code-invalid', '--paper', 4.5],
      ['--codeblock-btn-fg', '--codeblock-bg', 4.5],
      ['--codeblock-btn-fg', '--codeblock-btn-bg', 4.5, '--codeblock-bg'],
      // Notice bars, toasts, GFM alerts (editor & export), footnotes (WCAG AA >= 4.5:1)
      ['--notice-text', '--notice-bg', 4.5],
      ['--toast-text', '--toast-bg', 4.5, '--paper'],
      ['--alert-note-title', '--alert-note-bg', 4.5, '--surface'],
      ['--alert-tip-title', '--alert-tip-bg', 4.5, '--surface'],
      ['--alert-important-title', '--alert-important-bg', 4.5, '--surface'],
      ['--alert-warning-title', '--alert-warning-bg', 4.5, '--surface'],
      ['--alert-caution-title', '--alert-caution-bg', 4.5, '--surface'],
      ['--alert-note-title', '--alert-note-bg', 4.5, '--paper'],
      ['--alert-tip-title', '--alert-tip-bg', 4.5, '--paper'],
      ['--alert-important-title', '--alert-important-bg', 4.5, '--paper'],
      ['--alert-warning-title', '--alert-warning-bg', 4.5, '--paper'],
      ['--alert-caution-title', '--alert-caution-bg', 4.5, '--paper'],
      ['--footnote-ref', '--surface', 4.5],
      ['--footnote-ref', '--paper', 4.5],
    ]

    for (const [themeName, vars] of [
      ['warm-light', warmLightVars],
      ['warm-dark', warmDarkVars],
      ['pure-light', pureLightVars],
      ['pure-dark', pureDarkVars],
    ] as const) {
      for (const [fg, bg, min, base] of pairs) {
        const ratio = contrastRatio(vars, fg, bg, base)
        expect(
          ratio,
          `${themeName}: ${fg} (${vars.get(fg)}) on ${bg} (${vars.get(bg)}${base ? ` over ${base}` : ''}) = ${ratio.toFixed(2)}:1 < ${min}:1`,
        ).toBeGreaterThanOrEqual(min)
      }
    }
  })
})
