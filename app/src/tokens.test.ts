// Theming guard: every CSS variable referenced in styles.css must be
// defined in tokens.css (both themes define the same set). Runtime-only
// vars set from JS are allowlisted.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listDirectCssImports, readCombinedAppStyles } from './testUtils/readCombinedStyles'

const css = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
const RUNTIME_VARS = new Set(['--wb-motion-scale', '--sidebar-w', '--sidebar-widgets-h'])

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
  const styles = readCombinedAppStyles()
  const exportStyles = css('./modules/export/export.css')
  const terminalStyles = css('./modules/terminal/styles.css')
  const mindmapStyles = css('./modules/mindmap/styles.css')
  const mermaidStudioStyles = css('./modules/markdown/blocks/mermaidStudio.css')
  const gitDiffStyles = css('./modules/git/styles.css')
  const agentPhase2Styles = css('./shell/agent/styles.css')
  const defined = definedVars(tokens)

  it('no undefined variables referenced in styles.css', () => {
    const missing = new Set<string>()
    for (const m of styles.matchAll(/var\((--[\w-]+)/g)) {
      if (!defined.has(m[1]) && !RUNTIME_VARS.has(m[1])) missing.add(m[1])
    }
    expect([...missing]).toEqual([])
  })

  it('styles.css imports every shard in app/src/styles/*.css without orphans (Issue #360)', () => {
    const entryPath = fileURLToPath(new URL('./styles.css', import.meta.url))
    const shardsDir = fileURLToPath(new URL('./styles', import.meta.url))
    const imported = listDirectCssImports(entryPath)
    const onDisk = readdirSync(shardsDir)
      .filter((f) => f.endsWith('.css'))
      .map((f) => resolve(shardsDir, f))
      .sort()
    expect([...imported].sort()).toEqual(onDisk)
    expect(imported.length).toBeGreaterThanOrEqual(8)
  })

  it('no undefined variables referenced in export.css', () => {
    const missing = new Set<string>()
    for (const m of exportStyles.matchAll(/var\((--[\w-]+)/g)) {
      if (!defined.has(m[1])) missing.add(m[1])
    }
    expect([...missing]).toEqual([])
  })

  it('no undefined variables or hardcoded tokens in modules/terminal/styles.css (Issue #162)', () => {
    const missing = new Set<string>()
    for (const m of terminalStyles.matchAll(/var\((--[\w-]+)/g)) {
      if (!defined.has(m[1])) missing.add(m[1])
    }
    expect([...missing]).toEqual([])
    expect(findHardcodedColors(terminalStyles)).toEqual([])
    expect(findLiteralFontSizes(terminalStyles)).toEqual([])
    expect(findLiteralBorderRadii(terminalStyles)).toEqual([])
    expect(findLiteralDurations(terminalStyles)).toEqual([])
  })

  it('no undefined variables or hardcoded tokens in shell/agent/styles.css (Issue #358)', () => {
    const missing = new Set<string>()
    for (const m of agentPhase2Styles.matchAll(/var\((--[\w-]+)/g)) {
      if (!defined.has(m[1])) missing.add(m[1])
    }
    expect([...missing]).toEqual([])
    expect(findHardcodedColors(agentPhase2Styles)).toEqual([])
    expect(findLiteralFontSizes(agentPhase2Styles)).toEqual([])
    expect(findLiteralBorderRadii(agentPhase2Styles)).toEqual([])
    expect(findLiteralDurations(agentPhase2Styles)).toEqual([])
  })

  it('no undefined variables or hardcoded tokens in modules/mindmap/styles.css (Issue #307)', () => {
    const missing = new Set<string>()
    for (const m of mindmapStyles.matchAll(/var\((--[\w-]+)/g)) {
      if (!defined.has(m[1])) missing.add(m[1])
    }
    expect([...missing]).toEqual([])
    expect(findHardcodedColors(mindmapStyles)).toEqual([])
    expect(findLiteralFontSizes(mindmapStyles)).toEqual([])
    expect(findLiteralBorderRadii(mindmapStyles)).toEqual([])
    expect(findLiteralDurations(mindmapStyles)).toEqual([])
    expect(mindmapStyles).toContain('background: var(--mm-canvas-bg)')
    expect(mindmapStyles).toContain('.wb-mindmap-node-actions::before')
    expect(mindmapStyles).toContain('.wb-mindmap-add-child-btn')
    // Leaf hover must not override higher-priority selected or drop-target C1 borders
    expect(mindmapStyles).toContain(
      ".wb-mindmap-node[data-depth='3']:not(.is-selected):not(.is-drop-target):hover",
    )
    expect(mindmapStyles).not.toMatch(/\.wb-mindmap-node\[data-depth='3'\]:hover\b/)
  })

  it('no undefined variables or hardcoded tokens in modules/markdown/blocks/mermaidStudio.css (Issue #311)', () => {
    const missing = new Set<string>()
    for (const m of mermaidStudioStyles.matchAll(/var\((--[\w-]+)/g)) {
      if (!defined.has(m[1])) missing.add(m[1])
    }
    expect([...missing]).toEqual([])
    expect(findHardcodedColors(mermaidStudioStyles)).toEqual([])
    expect(findLiteralFontSizes(mermaidStudioStyles)).toEqual([])
    expect(findLiteralBorderRadii(mermaidStudioStyles)).toEqual([])
    expect(findLiteralDurations(mermaidStudioStyles)).toEqual([])
    expect(mermaidStudioStyles).toContain('background-color: var(--ms-canvas-bg)')
    expect(mermaidStudioStyles).toContain('radial-gradient(circle, var(--ms-canvas-dot)')
    const worldRule = mermaidStudioStyles.match(/\.wb-ms-world\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(worldRule).not.toMatch(/\bwidth\s*:\s*0\b/)
    expect(worldRule).not.toMatch(/\bheight\s*:\s*0\b/)
    expect(mermaidStudioStyles).toMatch(/\.wb-ms-fallback-svg\s+svg\s*\{[^}]*display\s*:\s*block/)
    expect(styles).toContain('.wb-mermaid-hoverbar')
  })

  it('no undefined variables or hardcoded tokens in modules/git/styles.css and Git commit button stays soft C1 tint (Issue #318)', () => {
    const missing = new Set<string>()
    for (const m of gitDiffStyles.matchAll(/var\((--[\w-]+)/g)) {
      if (!defined.has(m[1])) missing.add(m[1])
    }
    expect([...missing]).toEqual([])
    expect(findHardcodedColors(gitDiffStyles)).toEqual([])
    expect(findLiteralFontSizes(gitDiffStyles)).toEqual([])
    expect(findLiteralBorderRadii(gitDiffStyles)).toEqual([])
    expect(findLiteralDurations(gitDiffStyles)).toEqual([])
    expect(styles).toContain('.wb-git-commit-btn')
    const commitBtnRule = styles.match(/\.wb-git-commit-btn\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(commitBtnRule).toContain('var(--git-commit-bg)')
    expect(commitBtnRule).not.toContain('var(--sb-c1)')
    const genBtnRule = styles.match(/\.wb-git-gen-btn\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(genBtnRule).toContain('var(--git-commit-bg)')
    expect(genBtnRule).not.toContain('var(--sb-c1)')
    const fillBtnRule = styles.match(/\.wb-agent-fill-commit-btn\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(fillBtnRule).toContain('var(--git-commit-bg)')
    expect(fillBtnRule).not.toContain('var(--sb-c1)')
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
      '--code-function',
      '--code-operator',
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
      '--codeblock-header-bg',
      '--codeblock-border',
      '--codeblock-header-rule',
      '--codeblock-lang-fg',
      '--codeblock-btn-bg',
      '--codeblock-btn-hover-bg',
      '--codeblock-btn-fg',
      '--md-h1-rule',
      '--md-link',
      '--md-link-underline',
      '--md-checkbox-accent',
      '--md-inline-code-bg',
      '--md-inline-code-border',
      '--md-inline-code-fg',
      '--md-quote-border',
      '--md-quote-border-d2',
      '--md-quote-border-d3',
      '--md-quote-bg',
      '--md-table-head-bg',
      '--md-table-border',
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
      '--term-bg',
      '--term-fg',
      '--term-cursor',
      '--term-cursor-accent',
      '--term-selection',
      '--term-ansi-black',
      '--term-ansi-red',
      '--term-ansi-green',
      '--term-ansi-yellow',
      '--term-ansi-blue',
      '--term-ansi-magenta',
      '--term-ansi-cyan',
      '--term-ansi-white',
      '--term-ansi-bright-black',
      '--term-ansi-bright-red',
      '--term-ansi-bright-green',
      '--term-ansi-bright-yellow',
      '--term-ansi-bright-blue',
      '--term-ansi-bright-magenta',
      '--term-ansi-bright-cyan',
      '--term-ansi-bright-white',
      '--term-tone-mist-bg',
      '--term-tone-mist-fg',
      '--term-tone-mist-cursor',
      '--term-tone-mist-cursor-accent',
      '--term-tone-mist-selection',
      '--term-tone-slate-bg',
      '--term-tone-slate-fg',
      '--term-tone-slate-cursor',
      '--term-tone-slate-cursor-accent',
      '--term-tone-slate-selection',
      '--term-slate-ansi-black',
      '--term-slate-ansi-red',
      '--term-slate-ansi-green',
      '--term-slate-ansi-yellow',
      '--term-slate-ansi-blue',
      '--term-slate-ansi-magenta',
      '--term-slate-ansi-cyan',
      '--term-slate-ansi-white',
      '--term-slate-ansi-bright-black',
      '--term-slate-ansi-bright-red',
      '--term-slate-ansi-bright-green',
      '--term-slate-ansi-bright-yellow',
      '--term-slate-ansi-bright-blue',
      '--term-slate-ansi-bright-magenta',
      '--term-slate-ansi-bright-cyan',
      '--term-slate-ansi-bright-white',
      '--term-tone-dot-default',
      '--term-tone-dot-mist',
      '--term-tone-dot-slate',
      '--term-inset-border',
      '--term-dot-running',
      '--term-dot-exited',
      '--term-selbar-bg',
      '--term-selbar-border',
      '--term-selbar-divider',
      '--term-selbar-fg',
      '--term-selbar-hover',
      '--term-selbar-primary-bg',
      '--term-selbar-primary-fg',
      '--term-selbar-primary-hover',
      '--term-selbar-dark-bg',
      '--term-selbar-dark-border',
      '--term-selbar-dark-divider',
      '--term-selbar-dark-fg',
      '--term-selbar-dark-hover',
      '--term-selbar-dark-primary-bg',
      '--term-selbar-dark-primary-fg',
      '--term-selbar-dark-primary-hover',
      '--term-exitbar-bg',
      '--term-exitbar-border',
      '--term-exitbar-fg',
      '--term-exitbar-btn-bg',
      '--term-exitbar-btn-border',
      '--term-exitbar-btn-fg',
      '--sb-rail-sep',
      '--sb-divider',
      '--sb-guide',
      '--sb-seg-bg',
      '--sb-card-bg',
      '--sb-card-hdr-bg',
      '--sb-card-border',
      '--sb-card-divider',
      '--sb-item-divider',
      '--sb-card-shadow',
      '--sb-active-shadow',
      '--sb-tab-shadow',
      '--sb-hover',
      '--sb-card-hover',
      '--sb-ink-strong',
      '--sb-ink',
      '--sb-ink-2',
      '--sb-ink-3',
      '--sb-ink-4',
      '--sb-ink-muted',
      '--sb-ink-faint',
      '--sb-ink-outside',
      '--sb-c1',
      '--sb-c1-strong',
      '--sb-c1-icon',
      '--sb-c1-pill-bg',
      '--sb-c1-pill-soft',
      '--sb-c1-pill-hover',
      '--sb-c1-active-fg',
      '--sb-md-stroke',
      '--sb-md-fill',
      '--sb-md-active-stroke',
      '--sb-md-active-fill',
      '--sb-icon-table',
      '--sb-icon-drawing',
      '--sb-icon-mindmap',
      '--sb-icon-reader',
      '--sb-dot-dirty',
      '--sb-dot-open',
      '--sb-dot-done',
      '--sb-dot-term',
      '--sb-pill-neutral-bg',
      '--sb-pill-subtle-bg',
      '--sb-overdue-bar',
      '--sb-overdue-fg',
      '--sb-overdue-bg',
      '--sb-today-bar',
      '--sb-today-fg',
      '--sb-today-bg',
      '--sb-check-border',
      '--sb-check-bg',
      '--sb-input-border',
      '--sb-input-focus-border',
      '--sb-input-focus-ring',
      '--sb-search-hit-bg',
      '--sb-annot-fg',
      '--sb-annot-bg',
      '--sb-session-exit-bar',
      '--stage-bg',
      '--stage-card-bg-unfocused',
      '--stage-card-border',
      '--stage-card-focus-border',
      '--stage-card-focus-shadow',
      '--stage-bar-bg',
      '--stage-bar-border',
      '--stage-kbd-bg',
      '--stage-pill-bg',
      '--stage-pill-border',
      '--stage-pill-shadow',
      '--stage-dirty-fg',
      '--stage-saved-fg',
      '--stage-drop-ring',
      '--shelf-spine-bg',
      '--shelf-spine-bg-back',
      '--shelf-spine-border',
      '--shelf-spine-shadow',
      '--shelf-spine-active-border',
      '--shelf-spine-active-shadow',
      '--shelf-close-bg',
      '--shelf-close-hover-bg',
      '--shelf-preview-shadow',
      '--shelf-fallback-bg',
      '--shelf-float-shadow',
      '--shelf-snap-bg',
      '--shelf-snap-border',
      '--shelf-insert-line',
      '--shelf-handle-dot',
      '--shelf-handle-dot-hover',
      '--prefs-switch-off-bg',
      '--prefs-switch-thumb',
      '--prefs-kbd-bg',
      '--prefs-kbd-border',
      '--prefs-kbd-shadow',
      '--prefs-conflict-bg',
      '--prefs-conflict-border',
      '--pal-surface',
      '--pal-border',
      '--pal-shadow',
      '--pal-row-active',
      '--pal-match-bg',
      '--pal-foot-bg',
      '--annot-card-hover-border',
      '--annot-card-hover-shadow',
      '--annot-unlocated-bg',
      '--annot-unlocated-fg',
      '--annot-unlocated-border',
      '--annot-bar-bg',
      '--annot-bar-border',
      '--annot-pop-shadow',
      '--stage-dock-bg',
      '--stage-dock-head-bg',
      '--stage-dock-skel',
      '--stage-dock-swap-bg',
      '--stage-dock-shadow',
      '--epub-bg',
      '--epub-ink',
      '--epub-ink-soft',
      '--epub-code-bg',
      '--epub-rule',
      '--epub-tone-default-bg',
      '--epub-tone-default-ink',
      '--epub-tone-default-ink-soft',
      '--epub-tone-default-code-bg',
      '--epub-tone-default-rule',
      '--epub-tone-ivory-bg',
      '--epub-tone-ivory-ink',
      '--epub-tone-ivory-ink-soft',
      '--epub-tone-ivory-code-bg',
      '--epub-tone-ivory-rule',
      '--epub-tone-warm-bg',
      '--epub-tone-warm-ink',
      '--epub-tone-warm-ink-soft',
      '--epub-tone-warm-code-bg',
      '--epub-tone-warm-rule',
      '--epub-tone-sage-bg',
      '--epub-tone-sage-ink',
      '--epub-tone-sage-ink-soft',
      '--epub-tone-sage-code-bg',
      '--epub-tone-sage-rule',
      '--epub-tone-default-swatch',
      '--epub-tone-ivory-swatch',
      '--epub-tone-warm-swatch',
      '--epub-tone-sage-swatch',
      '--table-scrollbar-track',
      '--table-scrollbar-thumb',
      '--table-scrollbar-thumb-hover',
      '--table-scrollbar-thumb-active',
      '--mm-canvas-bg',
      '--mm-edge',
      '--mm-edge-soft',
      '--mm-edge-active',
      '--mm-root-bg',
      '--mm-root-border',
      '--mm-root-accent',
      '--mm-root-fg',
      '--mm-root-shadow',
      '--mm-l1-bg',
      '--mm-l1-border',
      '--mm-l1-fg',
      '--mm-l2-bg',
      '--mm-l2-border',
      '--mm-l2-fg',
      '--mm-l2-shadow',
      '--mm-leaf-fg',
      '--mm-leaf-hover-bg',
      '--mm-selected-bg',
      '--mm-selected-border',
      '--mm-selected-ring',
      '--mm-drop-bg',
      '--mm-action-bg',
      '--mm-action-border',
      '--mm-action-fg',
      '--mm-action-hover-bg',
      '--mm-action-hover-fg',
      '--mm-collapse-bg',
      '--mm-collapse-border',
      '--mm-collapse-fg',
      '--mm-float-bg',
      '--mm-float-border',
      '--mm-float-shadow',
      '--ms-backdrop',
      '--ms-surface',
      '--ms-canvas-bg',
      '--ms-canvas-dot',
      '--ms-topbar-bg',
      '--ms-panel-bg',
      '--ms-border',
      '--ms-node-bg',
      '--ms-node-border',
      '--ms-node-fg',
      '--ms-node-diamond-bg',
      '--ms-node-diamond-border',
      '--ms-node-diamond-fg',
      '--ms-node-selected-bg',
      '--ms-node-selected-border',
      '--ms-node-selected-ring',
      '--ms-edge',
      '--ms-edge-active',
      '--ms-source-bg',
      '--ms-source-hl-bg',
      '--ms-pill-bg',
      '--ms-pill-border',
      '--ms-pill-shadow',
      '--ms-banner-bg',
      '--ms-banner-fg',
      '--ms-banner-border',
      '--ms-seq-lifeline',
      '--ms-seq-row-hl',
      '--ms-seq-note-bg',
      '--ms-seq-note-border',
      '--ms-seq-note-fg',
      '--ftmenu-bg',
      '--ftmenu-border',
      '--ftmenu-shadow',
      '--ftmenu-fg',
      '--ftmenu-muted-fg',
      '--ftmenu-hover-bg',
      '--ftmenu-active-bg',
      '--ftmenu-active-fg',
      '--ftmenu-danger-fg',
      '--ftmenu-danger-hover-bg',
      '--ftmenu-sep',
      '--git-commit-bg',
      '--git-commit-hover-bg',
      '--git-commit-border',
      '--git-commit-fg',
      '--git-status-modified',
      '--git-status-added',
      '--git-status-deleted',
      '--git-status-renamed',
      '--git-diff-add-bg',
      '--git-diff-del-bg',
      '--git-diff-add-word',
      '--git-diff-del-word',
      '--git-diff-hunk-bg',
      '--git-diff-hunk-fg',
    ]

    for (const [themeName, varSet] of blocks) {
      for (const core of requiredCore) {
        expect(varSet.has(core), `${themeName} theme missing ${core}`).toBe(true)
      }
    }
  })

  it('no cold-blue hex in warm palette blocks and Pure White light uses C1 steel-blue-gray without legacy bright cobalt (Issues #132 & #286)', () => {
    const warmOnly = tokens
      .replace(/\[data-palette='pure'\]\[data-theme='dark'\]\s*\{[^}]+\}/g, '')
      .replace(/\[data-palette='pure'\]\s*\{[^}]+\}/g, '')
    expect(warmOnly).not.toMatch(/#4a7ddb/i)
    expect(warmOnly).not.toMatch(/#2563eb/i)

    const pureLightBlock = tokens.match(/(?:^|\n)\[data-palette='pure'\]\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(pureLightBlock).toMatch(/--accent:\s*#3e6387/i)
    expect(pureLightBlock).toMatch(/--accent-soft:\s*#5f81a3/i)
    expect(pureLightBlock).toMatch(/--accent-soft-panel:\s*#edf2f7/i)
    expect(pureLightBlock).not.toMatch(
      /#2563eb|#3b82f6|#1d4ed8|#5b82d6|#eff6ff|rgba\(\s*37,\s*99,\s*235/i,
    )
    expect(tokens).toMatch(
      /\[data-palette='pure'\]\[data-theme='dark'\]\s*\{[^}]*--accent:\s*#60a5fa/i,
    )
  })

  it('Pure White & True Black blockquotes and 5 GFM alerts use low-saturation Warm Stone Pastel without legacy neon colors (Issue #309)', () => {
    const pureLightBlock = tokens.match(/(?:^|\n)\[data-palette='pure'\]\s*\{([^}]+)\}/)?.[1] ?? ''
    const pureDarkBlock =
      tokens.match(/\[data-palette='pure'\]\[data-theme='dark'\]\s*\{([^}]+)\}/)?.[1] ?? ''

    // Zero legacy high-saturation Tailwind neon alert hexes in Pure White & True Black.
    const bannedNeon = /#22c55e|#8b5cf6|#a855f7|#eab308|#ef4444/i
    expect(pureLightBlock).not.toMatch(bannedNeon)
    expect(pureDarkBlock).not.toMatch(bannedNeon)
    expect(pureDarkBlock).not.toMatch(/--alert-note-border:\s*#3b82f6/i)

    // Scheme 3 Warm Stone Pastel exact values in Pure White Light.
    expect(pureLightBlock).toMatch(/--md-quote-border:\s*#c6c9d1/i)
    expect(pureLightBlock).toMatch(/--md-quote-border-d2:\s*#dbdde3/i)
    expect(pureLightBlock).toMatch(/--md-quote-border-d3:\s*#e7e8ed/i)
    expect(pureLightBlock).toMatch(/--md-quote-bg:\s*#fafafb/i)
    expect(pureLightBlock).toMatch(/--alert-note-border:\s*#7b95ae/i)
    expect(pureLightBlock).toMatch(/--alert-note-title:\s*#435e79/i)
    expect(pureLightBlock).toMatch(/--alert-note-bg:\s*#f6f8fa/i)
    expect(pureLightBlock).toMatch(/--alert-tip-border:\s*#7a9b87/i)
    expect(pureLightBlock).toMatch(/--alert-tip-title:\s*#436652/i)
    expect(pureLightBlock).toMatch(/--alert-tip-bg:\s*#f5f8f6/i)
    expect(pureLightBlock).toMatch(/--alert-important-border:\s*#9487a8/i)
    expect(pureLightBlock).toMatch(/--alert-important-title:\s*#5f5275/i)
    expect(pureLightBlock).toMatch(/--alert-important-bg:\s*#f8f7fa/i)
    expect(pureLightBlock).toMatch(/--alert-warning-border:\s*#bba06c/i)
    expect(pureLightBlock).toMatch(/--alert-warning-title:\s*#7c612e/i)
    expect(pureLightBlock).toMatch(/--alert-warning-bg:\s*#faf8f4/i)
    expect(pureLightBlock).toMatch(/--alert-caution-border:\s*#bc8282/i)
    expect(pureLightBlock).toMatch(/--alert-caution-title:\s*#854848/i)
    expect(pureLightBlock).toMatch(/--alert-caution-bg:\s*#faf6f6/i)

    // True Black Dark aligned neutral stone blockquotes.
    expect(pureDarkBlock).toMatch(/--md-quote-border:\s*#596778/i)
    expect(pureDarkBlock).toMatch(/--md-quote-border-d2:\s*#475260/i)
    expect(pureDarkBlock).toMatch(/--md-quote-border-d3:\s*#38414d/i)
    expect(pureDarkBlock).toMatch(/--md-quote-bg:\s*#17181d/i)

    // Zero vertical margin on .wb-quote and .wb-alert .cm-line decorations.
    const quoteRule = styles.match(/(?:^|\n)\.wb-quote\s*\{([^}]+)\}/)?.[1] ?? ''
    const alertRule = styles.match(/(?:^|\n)\.wb-alert\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(quoteRule).not.toMatch(/\bmargin(?:-top|-bottom)?\s*:/)
    expect(alertRule).not.toMatch(/\bmargin(?:-top|-bottom)?\s*:/)
    expect(alertRule).toMatch(/border-top-right-radius\s*:\s*var\(--radius-md\)/)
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
      '--term-bg',
      '--term-fg',
      '--term-cursor',
      '--term-cursor-accent',
      '--term-selection',
      '--term-ansi-black',
      '--term-ansi-red',
      '--term-ansi-green',
      '--term-ansi-yellow',
      '--term-ansi-blue',
      '--term-ansi-magenta',
      '--term-ansi-cyan',
      '--term-ansi-white',
      '--term-ansi-bright-black',
      '--term-ansi-bright-red',
      '--term-ansi-bright-green',
      '--term-ansi-bright-yellow',
      '--term-ansi-bright-blue',
      '--term-ansi-bright-magenta',
      '--term-ansi-bright-cyan',
      '--term-ansi-bright-white',
      '--term-tone-mist-bg',
      '--term-tone-mist-fg',
      '--term-tone-mist-cursor',
      '--term-tone-mist-cursor-accent',
      '--term-tone-mist-selection',
      '--term-tone-slate-bg',
      '--term-tone-slate-fg',
      '--term-tone-slate-cursor',
      '--term-tone-slate-cursor-accent',
      '--term-tone-slate-selection',
      '--term-slate-ansi-black',
      '--term-slate-ansi-red',
      '--term-slate-ansi-green',
      '--term-slate-ansi-yellow',
      '--term-slate-ansi-blue',
      '--term-slate-ansi-magenta',
      '--term-slate-ansi-cyan',
      '--term-slate-ansi-white',
      '--term-slate-ansi-bright-black',
      '--term-slate-ansi-bright-red',
      '--term-slate-ansi-bright-green',
      '--term-slate-ansi-bright-yellow',
      '--term-slate-ansi-bright-blue',
      '--term-slate-ansi-bright-magenta',
      '--term-slate-ansi-bright-cyan',
      '--term-slate-ansi-bright-white',
      '--term-tone-dot-default',
      '--term-tone-dot-mist',
      '--term-tone-dot-slate',
      '--term-inset-border',
      '--term-dot-running',
      '--term-dot-exited',
      '--term-selbar-bg',
      '--term-selbar-border',
      '--term-selbar-divider',
      '--term-selbar-fg',
      '--term-selbar-hover',
      '--term-selbar-primary-bg',
      '--term-selbar-primary-fg',
      '--term-selbar-primary-hover',
      '--term-selbar-dark-bg',
      '--term-selbar-dark-border',
      '--term-selbar-dark-divider',
      '--term-selbar-dark-fg',
      '--term-selbar-dark-hover',
      '--term-selbar-dark-primary-bg',
      '--term-selbar-dark-primary-fg',
      '--term-selbar-dark-primary-hover',
      '--term-exitbar-bg',
      '--term-exitbar-border',
      '--term-exitbar-fg',
      '--term-exitbar-btn-bg',
      '--term-exitbar-btn-border',
      '--term-exitbar-btn-fg',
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

  it('wide table styles keep horizontal scroll inside .wb-table-scroll and wrap cells cleanly (Issues #62, #140)', () => {
    const cmContent = styles.match(/(?:^|\n)\.cm-content\s*\{([^}]+)\}/)?.[1] ?? ''
    const tableWrap = styles.match(/(?:^|\n)\.wb-table\s*\{([^}]+)\}/)?.[1] ?? ''
    const tableScroll = styles.match(/(?:^|\n)\.wb-table-scroll\s*\{([^}]+)\}/)?.[1] ?? ''
    const tableGrid = styles.match(/(?:^|\n)\.wb-table-grid\s*\{([^}]+)\}/)?.[1] ?? ''
    const tableCell = styles.match(/(?:^|\n)\.wb-table-cell\s*\{([^}]+)\}/)?.[1] ?? ''

    expect(cmContent).toMatch(/min-width\s*:\s*0/)
    expect(tableWrap).toMatch(/overflow\s*:\s*visible/)
    expect(tableWrap).toMatch(/max-width\s*:\s*100%/)
    expect(tableScroll).toMatch(/overflow-x\s*:\s*auto/)
    expect(tableScroll).toMatch(/max-width\s*:\s*100%/)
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

  it('stage card chrome removes cobalt focus border, uses C1 focus bar, and keeps original bottom mode pill (Issue #276)', () => {
    const focusedCard = styles.match(/(?:^|\n)\.wb-card\.focused\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(focusedCard).toContain('var(--stage-card-focus-border)')
    expect(focusedCard).toContain('var(--stage-card-focus-shadow)')
    expect(focusedCard).not.toContain('var(--accent-soft)')

    const focusBar =
      styles.match(/\.wb-card\.focused\s+\.wb-card-titlebar::before\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(focusBar).toContain('var(--sb-c1)')

    const modeActive = styles.match(/(?:^|\n)\.wb-modebtn\.active\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(modeActive).toMatch(/background\s*:\s*var\(--hover\)/)
    expect(modeActive).toMatch(/color\s*:\s*var\(--ink\)/)
    expect(styles).not.toMatch(/\.wb-modebtn\.active::after/)
  })

  it('EPUB reader containers use semantic --epub-bg (not --paper) and style the 4-tone switcher cleanly (Issue #292)', () => {
    for (const cls of ['.wb-epub-root', '.wb-epub-stage', '.wb-epub-frame', '.wb-epub-status']) {
      const rule = styles.match(new RegExp(`(?:^|\\n)\\${cls}\\s*\\{([^}]+)\\}`))?.[1] ?? ''
      expect(rule, `${cls} must use var(--epub-bg)`).toContain('background: var(--epub-bg)')
      expect(rule, `${cls} must not use var(--paper)`).not.toContain('var(--paper)')
    }
    expect(styles).toMatch(/\.wb-epub-bar-tones\s*\{/)
    expect(styles).toMatch(/\.wb-epub-tone-dot\[aria-checked='true'\]\s*\{[^}]*var\(--sb-c1\)/)
  })

  it('terminal card removes redundant sshbar, uses 3-tone surface tokens, and styles bottom tone dots cleanly (Issue #301)', () => {
    expect(terminalStyles).not.toContain('.wb-terminal-sshbar')
    expect(terminalStyles).toContain('.wb-term-bar-tones')
    expect(terminalStyles).toMatch(/\.wb-term-tone-dot\[aria-checked='true'\]/)
    expect(terminalStyles).toContain('var(--term-tone-mist-bg)')
    expect(terminalStyles).toContain('var(--term-tone-slate-bg)')
    expect(terminalStyles).toContain('var(--term-exitbar-bg)')
    expect(terminalStyles).toContain('var(--term-selbar-dark-bg)')
  })

  it('shelf uses Scheme 7v5 right-edge layered spines, vertical-rl pull-out, and Pure White preview card (Issue #278)', () => {
    const shelfRule = styles.match(/(?:^|\n)\.wb-shelf\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(shelfRule).toMatch(/right\s*:\s*0/)
    expect(shelfRule).not.toContain('perspective')

    const activeAccent = styles.match(/\.wb-shelfthumb\.selected::after\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(activeAccent).toContain('var(--sb-c1)')
    expect(activeAccent).toMatch(/width\s*:\s*3px/)

    const spineTitle = styles.match(/(?:^|\n)\.wb-shelfspine-title\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(spineTitle).toMatch(/writing-mode\s*:\s*vertical-rl/)

    const previewBar = styles.match(/\.wb-shelfpreview-head::before\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(previewBar).toContain('var(--sb-c1)')

    // Issue #326: 4-edge docking, floating compact island, snap preview & reorder insertion line
    expect(styles).toContain(".wb-shelf[data-dock='left']")
    expect(styles).toContain(".wb-shelf[data-dock='top']")
    expect(styles).toContain(".wb-shelf[data-dock='bottom']")
    expect(styles).toContain(".wb-shelf[data-dock='floating']")
    expect(styles).toContain('.wb-shelf-handle')
    expect(styles).toContain('.wb-shelf-snap-preview')
    expect(styles).toContain('.wb-shelf-insert-line')
    expect(styles).toContain('var(--shelf-snap-bg)')
    expect(styles).toContain('var(--shelf-insert-line)')
    expect(styles).toContain('var(--shelf-float-shadow)')
  })

  it('pure palette uses Swiss sans-serif --doc-font while warm keeps serif, and dark code card stays scoped to .wb-codeblock (Issue #280)', () => {
    const pureLightBlock = tokens.match(/(?:^|\n)\[data-palette='pure'\]\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(pureLightBlock).toContain('--doc-font:')
    expect(pureLightBlock).toContain('sans-serif')
    expect(pureLightBlock).not.toContain('Charter')

    const warmRootBlock = tokens.match(/^:root\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(warmRootBlock).toContain('Charter')

    const h1LineRule = styles.match(/\.cm-line:has\(\.wb-h1\)\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(h1LineRule).toMatch(/border-bottom\s*:\s*1px solid var\(--md-h1-rule\)/)
    expect(h1LineRule).not.toMatch(/\bmargin(?:-top|-bottom)?\s*:/)

    const darkCodeScope =
      styles.match(/\[data-code-theme='dark'\]\s+\.wb-codeblock\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(darkCodeScope).toContain('var(--code-dark-bg)')
    expect(darkCodeScope).toContain('var(--code-dark-keyword)')
    expect(styles).not.toMatch(/\[data-code-theme='dark'\]\s*\{/)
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

  it('enforces 7 integer UI --text-* tokens (8–14px), removes --chrome-font/--text-doc, and aligns editor/export 14px typography 1:1 (Issue #137)', () => {
    const cleanTokens = stripCssComments(tokens)
    const cleanStyles = stripCssComments(styles)
    const cleanExport = stripCssComments(exportStyles)
    const mermaidSrc = css('./modules/markdown/mermaidrender.ts')

    // 1. UI text scale: strictly 7 integer steps (8–14px), zero half-pixel tokens, no --text-doc / --chrome-font
    const textTokens = new Map<string, string>()
    for (const m of cleanTokens.matchAll(/(--text-[\w-]+)\s*:\s*([^;]+);/g)) {
      textTokens.set(m[1], m[2].trim())
    }
    expect(Object.fromEntries(textTokens)).toEqual({
      '--text-3xs': '8px',
      '--text-2xs': '9px',
      '--text-xs': '10px',
      '--text-sm': '11px',
      '--text-md': '12px',
      '--text-ui': '13px',
      '--text-lg': '14px',
    })
    for (const [name, val] of textTokens) {
      expect(val, `${name} must be an integer px value`).toMatch(/^\d+px$/)
    }
    expect(cleanTokens).not.toContain('--chrome-font')
    expect(cleanStyles).not.toContain('--chrome-font')
    expect(cleanExport).not.toContain('--chrome-font')
    expect(mermaidSrc).not.toContain('--chrome-font')

    // 2. Editor 14px baseline & linked source font size
    expect(cleanTokens).toMatch(/--editor-font-size\s*:\s*14px\s*;/)
    expect(cleanTokens).toMatch(/--editor-line-height\s*:\s*1\.72\s*;/)
    expect(cleanTokens).toMatch(
      /--editor-source-font-size\s*:\s*calc\(\s*var\(--editor-font-size\)\s*-\s*1px\s*\)\s*;/,
    )

    // Helper to extract a standalone rule body (preceded by start or `}`, never `,`)
    const ruleBody = (src: string, selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
      return src.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]+)\\}`))?.[1] ?? ''
    }
    const propFloat = (body: string, prop: string): number => {
      const m = body.match(new RegExp(`${prop}\\s*:\\s*([\\d.]+)`))
      return m ? parseFloat(m[1]) : NaN
    }

    // 3. H1–H6 1:1 alignment between styles.css and export.css
    const headingExpectations: readonly [number, number, number][] = [
      [1, 1.85, 1.28],
      [2, 1.5, 1.32],
      [3, 1.29, 1.38],
      [4, 1.14, 1.42],
      [5, 1, 1.45],
      [6, 1, 1.45],
    ]
    for (const [lvl, em, lh] of headingExpectations) {
      const edRule = ruleBody(cleanStyles, `.wb-h${lvl}`)
      const exRule = ruleBody(cleanExport, `.wb-export h${lvl}`)
      expect(propFloat(edRule, 'font-size'), `.wb-h${lvl} font-size`).toBeCloseTo(em, 4)
      expect(propFloat(exRule, 'font-size'), `.wb-export h${lvl} font-size`).toBeCloseTo(em, 4)
      expect(propFloat(edRule, 'line-height'), `.wb-h${lvl} line-height`).toBeCloseTo(lh, 4)
      expect(propFloat(exRule, 'line-height'), `.wb-export h${lvl} line-height`).toBeCloseTo(lh, 4)
    }
    // H5 inherits --ink (700); H6 is 600 + --ink-soft
    expect(ruleBody(cleanStyles, '.wb-h5')).not.toMatch(/\bcolor\s*:/)
    expect(ruleBody(cleanExport, '.wb-export h5')).not.toMatch(/\bcolor\s*:/)
    for (const [label, body] of [
      ['.wb-h6', ruleBody(cleanStyles, '.wb-h6')],
      ['.wb-export h6', ruleBody(cleanExport, '.wb-export h6')],
    ]) {
      expect(propFloat(body, 'font-weight'), `${label} weight`).toBe(600)
      expect(body, `${label} color`).toMatch(/color\s*:\s*var\(--ink-soft\)/)
    }
    expect(cleanStyles).toMatch(
      /\.cm-line\s+\.wb-h6[\s\S]*?font-weight\s*:\s*600[\s\S]*?color\s*:\s*var\(--ink-soft\)/,
    )

    // 4. Inline code, kbd, sup/sub, codeblock 1:1 alignment
    expect(propFloat(ruleBody(cleanStyles, '.wb-code'), 'font-size')).toBeCloseTo(0.9, 4)
    expect(propFloat(ruleBody(cleanExport, '.wb-export code'), 'font-size')).toBeCloseTo(0.9, 4)
    expect(propFloat(ruleBody(cleanStyles, '.wb-inline-html kbd'), 'font-size')).toBeCloseTo(
      0.86,
      4,
    )
    expect(propFloat(ruleBody(cleanExport, '.wb-export kbd'), 'font-size')).toBeCloseTo(0.86, 4)
    expect(propFloat(ruleBody(cleanStyles, '.wb-footnote-ref'), 'font-size')).toBeCloseTo(0.78, 4)
    expect(propFloat(ruleBody(cleanExport, '.wb-export .footnote-ref'), 'font-size')).toBeCloseTo(
      0.78,
      4,
    )
    expect(propFloat(ruleBody(cleanStyles, '.wb-codeblock'), 'font-size')).toBeCloseTo(0.92, 4)
    expect(propFloat(ruleBody(cleanExport, '.wb-export pre'), 'font-size')).toBeCloseTo(0.92, 4)
    expect(
      cleanStyles.match(/\.wb-fence-header-lang,\s*\.wb-fence-copy-btn\s*\{([^}]+)\}/)?.[1] ?? '',
    ).toMatch(/font-size\s*:\s*var\(--text-sm\)/)

    // 5. GFM alert title 1:1 alignment
    for (const [label, body] of [
      ['.wb-alert-header', ruleBody(cleanStyles, '.wb-alert-header')],
      [
        '.wb-export .markdown-alert-title',
        ruleBody(cleanExport, '.wb-export .markdown-alert-title'),
      ],
    ]) {
      expect(propFloat(body, 'font-size'), `${label} font-size`).toBeCloseTo(0.93, 4)
      expect(propFloat(body, 'font-weight'), `${label} font-weight`).toBe(600)
      expect(propFloat(body, 'line-height'), `${label} line-height`).toBeCloseTo(1.35, 4)
    }

    // 6. Table & th 1:1 alignment
    for (const [label, body] of [
      ['.wb-table-grid', ruleBody(cleanStyles, '.wb-table-grid')],
      ['.wb-blockhtml table', ruleBody(cleanStyles, '.wb-blockhtml table')],
      ['.wb-export table', ruleBody(cleanExport, '.wb-export table')],
    ]) {
      expect(propFloat(body, 'font-size'), `${label} font-size`).toBeCloseTo(0.93, 4)
      expect(propFloat(body, 'line-height'), `${label} line-height`).toBeCloseTo(1.55, 4)
    }
    for (const [label, body] of [
      ['th.wb-table-cell', ruleBody(cleanStyles, 'th.wb-table-cell')],
      ['.wb-blockhtml th', ruleBody(cleanStyles, '.wb-blockhtml th')],
      ['.wb-export th', ruleBody(cleanExport, '.wb-export th')],
    ]) {
      expect(propFloat(body, 'font-weight'), `${label} font-weight`).toBe(600)
    }

    // 7. Caption & footnote 1:1 alignment
    for (const [label, body] of [
      ['.wb-image-caption', ruleBody(cleanStyles, '.wb-image-caption')],
      ['.wb-blockhtml figcaption', ruleBody(cleanStyles, '.wb-blockhtml figcaption')],
      ['.wb-export figcaption', ruleBody(cleanExport, '.wb-export figcaption')],
      ['.wb-footnote-def', ruleBody(cleanStyles, '.wb-footnote-def')],
      ['.wb-export .footnotes', ruleBody(cleanExport, '.wb-export .footnotes')],
    ]) {
      expect(propFloat(body, 'font-size'), `${label} font-size`).toBeCloseTo(0.86, 4)
      expect(propFloat(body, 'line-height'), `${label} line-height`).toBeCloseTo(1.45, 4)
    }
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

  it('centers custom CSS checkbox checkmarks from the inner box center without magic left/top offsets (Issue #286)', () => {
    const mdCheckRule = styles.match(/\.wb-checkbox:checked::after\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(mdCheckRule).toMatch(/\bleft\s*:\s*50%/)
    expect(mdCheckRule).toMatch(/\btop\s*:\s*50%/)
    expect(mdCheckRule).toMatch(/\bbox-sizing\s*:\s*border-box/)
    expect(mdCheckRule).toMatch(/\bborder-width\s*:\s*0\s+0\.14em\s+0\.14em\s+0/)
    expect(mdCheckRule).toMatch(/\btransform\s*:\s*translate\(-50%,\s*-61%\)\s+rotate\(45deg\)/)

    const twCheckRule = styles.match(/\.wb-tw-check:checked::after\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(twCheckRule).toMatch(/\bleft\s*:\s*50%/)
    expect(twCheckRule).toMatch(/\btop\s*:\s*50%/)
    expect(twCheckRule).toMatch(/\bbox-sizing\s*:\s*border-box/)
    expect(twCheckRule).toMatch(/\btransform\s*:\s*translate\(-50%,\s*-61%\)\s+rotate\(45deg\)/)
  })

  it('declares themed always-visible scrollbars for wide Markdown and sheet tables (Issue #294)', () => {
    const tableStyles = css('modules/table/styles.css')
    const mdScroll = styles.match(/\.wb-table-scroll\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(mdScroll).toMatch(/overflow-x\s*:\s*auto/)
    expect(mdScroll).toMatch(/overflow-y\s*:\s*hidden/)
    expect(styles).toMatch(/\.wb-table-scroll::-webkit-scrollbar\s*\{[^}]*height\s*:\s*10px/)
    expect(styles).toMatch(
      /\.wb-table-scroll::-webkit-scrollbar-track\s*\{[^}]*var\(--table-scrollbar-track\)/,
    )
    expect(styles).toMatch(
      /\.wb-table-scroll::-webkit-scrollbar-thumb\s*\{[^}]*var\(--table-scrollbar-thumb\)[^}]*background-clip\s*:\s*content-box[^}]*var\(--radius-pill\)/,
    )
    expect(styles).toMatch(
      /\.wb-table-scroll::-webkit-scrollbar-thumb:hover\s*\{[^}]*var\(--table-scrollbar-thumb-hover\)/,
    )
    expect(styles).toMatch(
      /\.wb-table-scroll::-webkit-scrollbar-thumb:active\s*\{[^}]*var\(--table-scrollbar-thumb-active\)/,
    )
    expect(styles).toMatch(
      /@supports\s+not\s+selector\(::-webkit-scrollbar\)\s*\{[^}]*\.wb-table-scroll\s*\{[^}]*scrollbar-width\s*:\s*thin[^}]*scrollbar-color\s*:\s*var\(--table-scrollbar-thumb\)\s+var\(--table-scrollbar-track\)/,
    )

    expect(tableStyles).toMatch(
      /\.wb-sheet-viewport::-webkit-scrollbar\s*\{[^}]*width\s*:\s*10px[^}]*height\s*:\s*10px/,
    )
    expect(tableStyles).toMatch(
      /\.wb-sheet-viewport::-webkit-scrollbar-track\s*\{[^}]*var\(--table-scrollbar-track\)/,
    )
    expect(tableStyles).toMatch(
      /\.wb-sheet-viewport::-webkit-scrollbar-thumb\s*\{[^}]*var\(--table-scrollbar-thumb\)[^}]*background-clip\s*:\s*content-box[^}]*var\(--radius-pill\)/,
    )
    expect(tableStyles).toMatch(
      /\.wb-sheet-viewport::-webkit-scrollbar-thumb:hover\s*\{[^}]*var\(--table-scrollbar-thumb-hover\)/,
    )
    expect(tableStyles).toMatch(
      /\.wb-sheet-viewport::-webkit-scrollbar-thumb:active\s*\{[^}]*var\(--table-scrollbar-thumb-active\)/,
    )
    expect(tableStyles).toMatch(
      /\.wb-sheet-viewport::-webkit-scrollbar-corner\s*\{[^}]*var\(--table-scrollbar-track\)/,
    )
    expect(tableStyles).toMatch(
      /@supports\s+not\s+selector\(::-webkit-scrollbar\)\s*\{[^}]*\.wb-sheet-viewport\s*\{[^}]*scrollbar-width\s*:\s*thin/,
    )
    expect(findHardcodedColors(tableStyles)).toEqual([])
    expect(findLiteralBorderRadii(tableStyles)).toEqual([])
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
      ['--ink', '--md-quote-bg', 4.5],
      ['--ink-soft', '--md-quote-bg', 4.5],
      ['--footnote-ref', '--surface', 4.5],
      ['--footnote-ref', '--paper', 4.5],
      ['--wikilink-missing', '--surface', 4.5],
      ['--wikilink-missing', '--paper', 4.5],
      // Terminal foreground, selection, cursor & non-white ANSI palette (ADR 0010 §2.3, Issue #162 / #171)
      ['--term-fg', '--term-bg', 4.5],
      ['--term-fg', '--term-selection', 4.5, '--term-bg'],
      ['--term-cursor', '--term-bg', 4.5],
      ['--term-ansi-red', '--term-bg', 4.5],
      ['--term-ansi-green', '--term-bg', 4.5],
      ['--term-ansi-yellow', '--term-bg', 4.5],
      ['--term-ansi-blue', '--term-bg', 4.5],
      ['--term-ansi-magenta', '--term-bg', 4.5],
      ['--term-ansi-cyan', '--term-bg', 4.5],
      ['--term-ansi-bright-black', '--term-bg', 4.5],
      ['--term-ansi-bright-red', '--term-bg', 4.5],
      ['--term-ansi-bright-green', '--term-bg', 4.5],
      ['--term-ansi-bright-yellow', '--term-bg', 4.5],
      ['--term-ansi-bright-blue', '--term-bg', 4.5],
      ['--term-ansi-bright-magenta', '--term-bg', 4.5],
      ['--term-ansi-bright-cyan', '--term-bg', 4.5],
      // Sidebar visual system (Issue #272) — WCAG AA contrast across all 4 themes
      ['--sb-ink-strong', '--sb-card-bg', 4.5],
      ['--sb-ink-strong', '--sb-card-hdr-bg', 4.5],
      ['--sb-ink', '--sidebar', 4.5],
      ['--sb-ink', '--sb-card-bg', 4.5],
      ['--sb-ink-2', '--sidebar', 4.5],
      ['--sb-ink-2', '--sb-card-bg', 4.5],
      ['--sb-ink-3', '--sidebar', 4.5],
      ['--sb-ink-3', '--sb-seg-bg', 4.5],
      ['--sb-c1-strong', '--sb-c1-pill-bg', 4.5, '--sb-card-bg'],
      ['--sb-c1-strong', '--sb-c1-pill-soft', 4.5, '--sb-card-hdr-bg'],
      ['--sb-c1-active-fg', '--sb-c1', 4.5],
      ['--sb-overdue-fg', '--sb-overdue-bg', 4.5, '--sb-card-bg'],
      ['--sb-today-fg', '--sb-today-bg', 4.5, '--sb-card-bg'],
      ['--sb-ink-strong', '--sb-search-hit-bg', 4.5, '--sb-card-bg'],
      ['--sb-ink-strong', '--sb-search-hit-bg', 4.5, '--sidebar'],
      ['--sb-annot-fg', '--sb-annot-bg', 4.5, '--sb-card-bg'],
      // Topbar & main stage card chrome (Issue #276) — WCAG AA across all 4 themes
      ['--sb-ink-strong', '--stage-bar-bg', 4.5],
      ['--sb-ink-3', '--stage-bar-bg', 4.5],
      ['--sb-ink-3', '--stage-pill-bg', 4.5],
      ['--sb-ink-3', '--stage-kbd-bg', 4.5],
      ['--stage-dirty-fg', '--stage-bar-bg', 4.5],
      ['--stage-saved-fg', '--stage-bar-bg', 4.5],
      ['--sb-c1', '--stage-bar-bg', 3.0],
      // Layered spine Shelf & preview card (Issue #278) — WCAG AA across all 4 themes
      ['--sb-ink-strong', '--shelf-spine-bg', 4.5],
      ['--sb-ink-3', '--shelf-close-bg', 4.5],
      ['--sb-ink-3', '--shelf-fallback-bg', 4.5],
      ['--sb-c1-strong', '--stage-bar-bg', 4.5],
      // Markdown prose, inline code, links & Scheme 1/3 code cards (Issue #280)
      ['--md-link', '--surface', 4.5],
      ['--md-inline-code-fg', '--md-inline-code-bg', 4.5],
      ['--code-function', '--codeblock-bg', 4.5],
      ['--code-operator', '--codeblock-bg', 4.5],
      ['--codeblock-lang-fg', '--codeblock-header-bg', 4.5],
      ['--codeblock-btn-fg', '--codeblock-header-bg', 4.5],
      ['--code-dark-fg', '--code-dark-bg', 4.5],
      ['--code-dark-keyword', '--code-dark-bg', 4.5],
      ['--code-dark-type', '--code-dark-bg', 4.5],
      ['--code-dark-function', '--code-dark-bg', 4.5],
      ['--code-dark-string', '--code-dark-bg', 4.5],
      ['--code-dark-number', '--code-dark-bg', 4.5],
      ['--code-dark-comment', '--code-dark-bg', 4.5],
      ['--code-dark-operator', '--code-dark-bg', 4.5],
      ['--code-dark-invalid', '--code-dark-bg', 4.5],
      ['--code-dark-lang-fg', '--code-dark-header-bg', 4.5],
      ['--code-dark-btn-fg', '--code-dark-header-bg', 4.5],
      ['--code-dark-copied-fg', '--code-dark-copied-bg', 4.5, '--code-dark-header-bg'],
      // Preferences, Command Palette & Welcome surfaces (Issue #286)
      ['--sb-ink-strong', '--pal-row-active', 4.5],
      ['--sb-c1-strong', '--pal-match-bg', 4.5, '--pal-row-active'],
      ['--sb-ink-3', '--pal-foot-bg', 4.5],
      ['--sb-ink-2', '--prefs-kbd-bg', 4.5],
      ['--danger', '--prefs-conflict-bg', 4.5, '--sb-card-bg'],
      // Annotations panel & reader popover surfaces (Issue #288)
      ['--annot-unlocated-fg', '--annot-unlocated-bg', 4.5, '--sb-card-bg'],
      ['--sb-ink', '--annot-bar-bg', 4.5],
      ['--sb-ink-2', '--annot-bar-bg', 4.5],
      ['--sb-c1-strong', '--annot-bar-bg', 4.5],
      ['--sb-overdue-fg', '--sb-card-hdr-bg', 4.5],
      ['--sb-ink-3', '--sb-card-hdr-bg', 4.5],
      // Stage drag dock preview — Scheme 3 (Issue #290)
      ['--sb-ink-strong', '--stage-dock-head-bg', 4.5, '--surface'],
      ['--sb-c1-strong', '--stage-dock-head-bg', 4.5, '--surface'],
      ['--sb-c1-strong', '--stage-dock-bg', 4.5, '--surface'],
      // EPUB reader default & 4-tone paper surfaces across all 4 themes (Issue #292)
      ['--epub-ink', '--epub-bg', 4.5],
      ['--epub-ink-soft', '--epub-bg', 4.5],
      ['--epub-ink', '--epub-code-bg', 4.5],
      ['--epub-tone-default-ink', '--epub-tone-default-bg', 4.5],
      ['--epub-tone-default-ink-soft', '--epub-tone-default-bg', 4.5],
      ['--epub-tone-default-ink', '--epub-tone-default-code-bg', 4.5],
      ['--epub-tone-ivory-ink', '--epub-tone-ivory-bg', 4.5],
      ['--epub-tone-ivory-ink-soft', '--epub-tone-ivory-bg', 4.5],
      ['--epub-tone-ivory-ink', '--epub-tone-ivory-code-bg', 4.5],
      ['--epub-tone-warm-ink', '--epub-tone-warm-bg', 4.5],
      ['--epub-tone-warm-ink-soft', '--epub-tone-warm-bg', 4.5],
      ['--epub-tone-warm-ink', '--epub-tone-warm-code-bg', 4.5],
      ['--epub-tone-sage-ink', '--epub-tone-sage-bg', 4.5],
      ['--epub-tone-sage-ink-soft', '--epub-tone-sage-bg', 4.5],
      ['--epub-tone-sage-ink', '--epub-tone-sage-code-bg', 4.5],
      // Terminal 3-tone surface variants, selection pill & exit banner (Issue #301)
      ['--term-tone-mist-fg', '--term-tone-mist-bg', 4.5],
      ['--term-tone-mist-fg', '--term-tone-mist-selection', 4.5, '--term-tone-mist-bg'],
      ['--term-tone-mist-cursor', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-red', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-green', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-yellow', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-blue', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-magenta', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-cyan', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-bright-black', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-bright-red', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-bright-green', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-bright-yellow', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-bright-blue', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-bright-magenta', '--term-tone-mist-bg', 4.5],
      ['--term-ansi-bright-cyan', '--term-tone-mist-bg', 4.5],
      ['--term-tone-slate-fg', '--term-tone-slate-bg', 4.5],
      ['--term-tone-slate-fg', '--term-tone-slate-selection', 4.5, '--term-tone-slate-bg'],
      ['--term-tone-slate-cursor', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-red', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-green', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-yellow', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-blue', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-magenta', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-cyan', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-white', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-bright-black', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-bright-red', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-bright-green', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-bright-yellow', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-bright-blue', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-bright-magenta', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-bright-cyan', '--term-tone-slate-bg', 4.5],
      ['--term-slate-ansi-bright-white', '--term-tone-slate-bg', 4.5],
      ['--term-selbar-fg', '--term-selbar-bg', 4.5, '--term-bg'],
      ['--term-selbar-primary-fg', '--term-selbar-primary-bg', 4.5, '--term-bg'],
      ['--term-selbar-dark-fg', '--term-selbar-dark-bg', 4.5, '--term-tone-slate-bg'],
      [
        '--term-selbar-dark-primary-fg',
        '--term-selbar-dark-primary-bg',
        4.5,
        '--term-tone-slate-bg',
      ],
      ['--term-exitbar-fg', '--term-exitbar-bg', 4.5],
      ['--term-exitbar-btn-fg', '--term-exitbar-btn-bg', 4.5],
      // Mind map card — Scheme 3 Swiss Monochrome Wireframe (Issue #307)
      ['--mm-root-fg', '--mm-root-bg', 4.5],
      ['--mm-l1-fg', '--mm-l1-bg', 4.5],
      ['--mm-l2-fg', '--mm-l2-bg', 4.5],
      ['--mm-leaf-fg', '--mm-canvas-bg', 4.5],
      ['--mm-leaf-fg', '--mm-leaf-hover-bg', 4.5],
      ['--mm-l2-fg', '--mm-selected-bg', 4.5],
      ['--mm-l1-fg', '--mm-selected-bg', 4.5],
      ['--mm-l2-fg', '--mm-drop-bg', 4.5],
      ['--mm-action-fg', '--mm-action-bg', 4.5],
      ['--mm-action-hover-fg', '--mm-action-hover-bg', 4.5],
      ['--mm-collapse-fg', '--mm-collapse-bg', 4.5],
      // Mermaid Visual Studio — Scheme 3 Dotted Dual-Pane Studio (ADR 0022, Issues #311 & #313)
      ['--ms-node-fg', '--ms-node-bg', 4.5],
      ['--ms-node-diamond-fg', '--ms-node-diamond-bg', 4.5],
      ['--ms-node-fg', '--ms-node-selected-bg', 4.5],
      ['--ms-banner-fg', '--ms-banner-bg', 4.5],
      ['--sb-c1-strong', '--ms-source-hl-bg', 4.5, '--ms-source-bg'],
      ['--ms-seq-note-fg', '--ms-seq-note-bg', 4.5],
      // File Tree Context Menu — Scheme 1 Classic Cascading (Issue #316)
      ['--ftmenu-fg', '--ftmenu-bg', 4.5],
      ['--ftmenu-fg', '--ftmenu-hover-bg', 4.5],
      ['--ftmenu-muted-fg', '--ftmenu-bg', 4.5],
      ['--ftmenu-active-fg', '--ftmenu-active-bg', 4.5],
      ['--ftmenu-danger-fg', '--ftmenu-bg', 4.5],
      ['--ftmenu-danger-fg', '--ftmenu-danger-hover-bg', 4.5],
      // Git Integration Phase 1 — Scheme 3 v2 + Style 1 Soft C1 Commit Bar (ADR 0023, Issue #318)
      ['--git-commit-fg', '--git-commit-bg', 4.5, '--sidebar'],
      ['--git-status-modified', '--sidebar', 4.5],
      ['--git-status-added', '--sidebar', 4.5],
      ['--git-status-deleted', '--sidebar', 4.5],
      ['--git-status-renamed', '--sidebar', 4.5],
      ['--git-status-modified', '--surface', 4.5],
      ['--git-status-added', '--surface', 4.5],
      ['--git-status-deleted', '--surface', 4.5],
      ['--git-diff-hunk-fg', '--git-diff-hunk-bg', 4.5],
      ['--ink', '--git-diff-add-word', 4.5, '--surface'],
      ['--ink', '--git-diff-del-word', 4.5, '--surface'],
      // Codex Native Sidebar Panel — Scheme 1 Swiss Editorial + Empty State C (ADR 0024, Issue #324)
      ['--codex-chip-fg', '--codex-chip-bg', 4.5],
      ['--codex-approval-fg', '--codex-approval-bg', 4.5],
      ['--codex-send-fg', '--codex-send-bg', 4.5, '--sb-card-bg'],
      ['--sb-ink', '--codex-code-bg', 4.5],
    ]

    // Polarity-aware terminal ANSI 7/15 semantic contrast guards (Issue #171):
    // - Dark themes: white / bright-white sit directly on dark --term-bg (>= 4.5:1).
    // - Light themes: white / bright-white retain semantic light-gray / white values so
    //   Powerline/p10k colored segments stay readable (white text on colored bg, black text on white bg).
    const darkTerminalPairs: typeof pairs = [
      ['--term-ansi-white', '--term-bg', 4.5],
      ['--term-ansi-bright-white', '--term-bg', 4.5],
    ]
    const lightTerminalPairs: typeof pairs = [
      ['--term-ansi-black', '--term-ansi-white', 4.5],
      ['--term-ansi-black', '--term-ansi-bright-white', 4.5],
      ['--term-ansi-bright-white', '--term-ansi-red', 4.5],
      ['--term-ansi-bright-white', '--term-ansi-green', 4.5],
      ['--term-ansi-bright-white', '--term-ansi-yellow', 4.5],
      ['--term-ansi-bright-white', '--term-ansi-blue', 4.5],
      ['--term-ansi-bright-white', '--term-ansi-magenta', 4.5],
      ['--term-ansi-bright-white', '--term-ansi-cyan', 4.5],
    ]

    expect(warmLightVars.get('--term-ansi-white')).toBe('#e8e0d2')
    expect(warmLightVars.get('--term-ansi-bright-white')).toBe('#faf7f0')
    expect(pureLightVars.get('--term-ansi-white')).toBe('#e4e4e7')
    expect(pureLightVars.get('--term-ansi-bright-white')).toBe('#ffffff')

    // Terminal Pure White default aligns with card surface (#ffffff), Mist with light code block,
    // and Slate with Scheme 3 dark code card (#1e212b) (Issue #301).
    expect(pureLightVars.get('--term-bg')).toBe('#ffffff')
    expect(pureLightVars.get('--term-bg')).toBe(pureLightVars.get('--surface'))
    expect(pureLightVars.get('--term-fg')).toBe('#1c1c21')
    expect(pureLightVars.get('--term-tone-mist-bg')).toBe('#f7f8fa')
    expect(pureLightVars.get('--term-tone-slate-bg')).toBe('#1e212b')
    expect(warmLightVars.get('--term-bg')).toBe(warmLightVars.get('--surface'))

    // Mind map Scheme 3 canvas aligns with each theme's card --surface (pure white #ffffff in Pure Light) (Issue #307).
    expect(pureLightVars.get('--mm-canvas-bg')).toBe('#ffffff')
    expect(pureLightVars.get('--mm-canvas-bg')).toBe(pureLightVars.get('--surface'))
    expect(warmLightVars.get('--mm-canvas-bg')).toBe(warmLightVars.get('--surface'))
    expect(warmDarkVars.get('--mm-canvas-bg')).toBe(warmDarkVars.get('--surface'))
    expect(pureDarkVars.get('--mm-canvas-bg')).toBe(pureDarkVars.get('--surface'))

    // Mermaid Visual Studio Scheme 3 canvas aligns with Pure Light pure white #ffffff (Issue #311).
    expect(pureLightVars.get('--ms-canvas-bg')).toBe('#ffffff')
    expect(pureLightVars.get('--ms-canvas-bg')).toBe(pureLightVars.get('--surface'))
    expect(warmLightVars.get('--ms-canvas-bg')).toBe(warmLightVars.get('--surface'))
    expect(warmDarkVars.get('--ms-canvas-bg')).toBe(warmDarkVars.get('--surface'))
    expect(pureDarkVars.get('--ms-canvas-bg')).toBe(pureDarkVars.get('--surface'))

    // EPUB reader default aligns with each theme's card --surface (never cool gray --paper in Pure Light),
    // and dark themes keep dark eye-care backgrounds for all 4 paper tones (Issue #292).
    expect(pureLightVars.get('--epub-bg')).toBe('#ffffff')
    expect(pureLightVars.get('--epub-bg')).toBe(pureLightVars.get('--surface'))
    expect(warmLightVars.get('--epub-bg')).toBe(warmLightVars.get('--surface'))
    expect(warmDarkVars.get('--epub-bg')).toBe(warmDarkVars.get('--surface'))
    expect(pureDarkVars.get('--epub-bg')).toBe(pureDarkVars.get('--surface'))
    for (const [darkName, vars] of [
      ['warm-dark', warmDarkVars],
      ['pure-dark', pureDarkVars],
    ] as const) {
      for (const tone of ['default', 'ivory', 'warm', 'sage'] as const) {
        const bgLum = relLuminance(parseColor(vars.get(`--epub-tone-${tone}-bg`)!))
        expect(bgLum, `${darkName} ${tone} bg must remain dark (relLuminance < 0.08)`).toBeLessThan(
          0.08,
        )
      }
    }

    for (const [themeName, vars, polarity] of [
      ['warm-light', warmLightVars, 'light'],
      ['warm-dark', warmDarkVars, 'dark'],
      ['pure-light', pureLightVars, 'light'],
      ['pure-dark', pureDarkVars, 'dark'],
    ] as const) {
      const themePairs = [
        ...pairs,
        ...(polarity === 'dark' ? darkTerminalPairs : lightTerminalPairs),
      ]
      for (const [fg, bg, min, base] of themePairs) {
        const ratio = contrastRatio(vars, fg, bg, base)
        expect(
          ratio,
          `${themeName}: ${fg} (${vars.get(fg)}) on ${bg} (${vars.get(bg)}${base ? ` over ${base}` : ''}) = ${ratio.toFixed(2)}:1 < ${min}:1`,
        ).toBeGreaterThanOrEqual(min)
      }
    }

    // Guard Codex primary buttons against dark solid primary fill (ADR 0024, Issue #324).
    const codexSendRule = styles.match(/(?:^|\n)\.wb-codex-send-btn\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(codexSendRule).toContain('var(--codex-send-bg)')
    expect(codexSendRule).not.toContain('var(--sb-c1)')
    const codexApproveRule = styles.match(/(?:^|\n)\.wb-codex-btn-c1\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(codexApproveRule).toContain('var(--codex-send-bg)')
    expect(codexApproveRule).not.toContain('var(--sb-c1)')

    // Guard Markdown Editor Scheme 1 context menu (`.wb-ftmenu` / `.wb-editor-ctx-menu`)
    // WCAG AA >= 4.5:1 across all 4 themes with zero dark solid primary buttons (Issue #336).
    for (const [themeName, vars] of [
      ['warm-light', warmLightVars],
      ['warm-dark', warmDarkVars],
      ['pure-light', pureLightVars],
      ['pure-dark', pureDarkVars],
    ] as const) {
      const textRatio = contrastRatio(vars, '--ftmenu-fg', '--ftmenu-bg')
      expect(textRatio, `${themeName} ftmenu fg/bg >= 4.5`).toBeGreaterThanOrEqual(4.5)
      const activeRatio = contrastRatio(vars, '--ftmenu-active-fg', '--ftmenu-active-bg')
      expect(activeRatio, `${themeName} ftmenu active fg/bg >= 4.5`).toBeGreaterThanOrEqual(4.5)
    }
    expect(styles).toContain('.wb-editor-ctx-menu')
    expect(styles).not.toContain('.wb-agent-selbar')
  })
})
