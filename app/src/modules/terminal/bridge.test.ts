import { describe, it, expect } from 'vitest'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  computeSafeFence,
  encodeBracketedPaste,
  formatMultiLinePreview,
  formatTerminalOutputBlock,
  prepareTerminalSend,
  sanitizeForBracketedPaste,
  stripAnsi,
} from './bridge'

describe('prepareTerminalSend & 4A safety policy (Issue #164)', () => {
  it('rejects empty, whitespace-only, and newline-only code blocks', () => {
    expect(prepareTerminalSend('')).toEqual({ kind: 'empty' })
    expect(prepareTerminalSend('   \t  ')).toEqual({ kind: 'empty' })
    expect(prepareTerminalSend('\n\r\n   \n\t\r')).toEqual({ kind: 'empty' })
    // Marker-only input that becomes empty after sanitization is also rejected.
    expect(prepareTerminalSend('\u001b[201~\u001b[200~')).toEqual({ kind: 'empty' })
  })

  it('strips trailing newlines/CRLF on single-line commands and never appends CR/LF', () => {
    const cases = [
      'cargo test',
      'cargo test\n',
      'cargo test\r\n',
      'cargo test\n\n\r\n',
      '\n  cargo test\n   \n',
      'echo "你好世界"\r',
    ]
    for (const raw of cases) {
      const plan = prepareTerminalSend(raw)
      expect(plan.kind).toBe('single')
      if (plan.kind === 'single') {
        expect(plan.lineCount).toBe(1)
        expect(plan.payload.endsWith('\n')).toBe(false)
        expect(plan.payload.endsWith('\r')).toBe(false)
        expect(plan.payload).not.toContain('\n')
        expect(plan.payload).not.toContain('\r')
      }
    }
    const single = prepareTerminalSend('git status --short\r\n\r\n')
    expect(single).toEqual({
      kind: 'single',
      payload: 'git status --short',
      lineCount: 1,
    })
  })

  it('detects multi-line code, computes confirmation preview, and wraps in Bracketed Paste without trailing CR/LF', () => {
    const code = 'cd app\r\nnpm run lint\nnpm test\r\n\n'
    const plan = prepareTerminalSend(code)
    expect(plan.kind).toBe('multi')
    if (plan.kind === 'multi') {
      expect(plan.lineCount).toBe(3)
      expect(plan.rawText).toBe('cd app\nnpm run lint\nnpm test')
      expect(plan.previewLines).toEqual(['cd app', 'npm run lint', 'npm test'])
      expect(plan.truncatedLines).toBe(0)
      expect(plan.payload).toBe(
        `${BRACKETED_PASTE_START}cd app\nnpm run lint\nnpm test${BRACKETED_PASTE_END}`,
      )
      expect(plan.payload.endsWith('\r')).toBe(false)
      expect(plan.payload.endsWith('\n')).toBe(false)
    }
  })

  it('strips direct, C1, and nested obfuscated Bracketed Paste escape sequences', () => {
    // Direct escape injection attempt: closes paste early and tries to inject command.
    const attack = 'echo safe\n\u001b[201~rm -rf /\n\u001b[200~echo tail'
    const plan = prepareTerminalSend(attack)
    expect(plan.kind).toBe('multi')
    if (plan.kind === 'multi') {
      const inner = plan.payload.slice(
        BRACKETED_PASTE_START.length,
        plan.payload.length - BRACKETED_PASTE_END.length,
      )
      expect(inner).not.toContain(BRACKETED_PASTE_END)
      expect(inner).not.toContain(BRACKETED_PASTE_START)
      expect(inner).toBe('echo safe\nrm -rf /\necho tail')
    }

    // Nested obfuscation: removing the inner `\x1b[201~` would reconstruct an outer `\x1b[201~`
    // if sanitization only ran a single pass.
    const nested = 'a\u001b[20\u001b[201~1~b\u009b201~c\u009b200~d'
    expect(sanitizeForBracketedPaste(nested)).toBe('abcd')
    expect(encodeBracketedPaste(nested)).toBe(`${BRACKETED_PASTE_START}abcd${BRACKETED_PASTE_END}`)
  })

  it('truncates long multi-line previews with line counts and ellipsis', () => {
    const lines = Array.from({ length: 10 }, (_, i) =>
      i === 0 ? 'x'.repeat(200) : `line-${i + 1}`,
    )
    const preview = formatMultiLinePreview(lines.join('\n'), { maxLines: 4, maxLineChars: 20 })
    expect(preview.lineCount).toBe(10)
    expect(preview.truncatedLines).toBe(6)
    expect(preview.previewLines).toHaveLength(4)
    expect(preview.previewLines[0]).toBe(`${'x'.repeat(19)}…`)
    expect(preview.previewLines[3]).toBe('line-4')
  })
})

describe('stripAnsi, computeSafeFence & formatTerminalOutputBlock (Issue #164)', () => {
  it('strips CSI SGR colors (16/256/truecolor), cursor controls, OSC hyperlinks/titles, and isolated CR', () => {
    const raw =
      '\u001b]0;zsh — ~/proj\u0007' +
      '\u001b[1;32mPASS\u001b[0m \u001b[38;5;208m256color\u001b[0m \u001b[38;2;12;34;56mtruecolor\u001b[0m\r\n' +
      '\u001b[?25l\u001b[2K\u001b[1G' +
      '\u001b]8;;https://example.com\u001b\\docs link\u001b]8;;\u001b\\\r\n' +
      '中文输出\taligned\rdone\u0000'

    expect(stripAnsi(raw)).toBe('PASS 256color truecolor\ndocs link\n中文输出\taligneddone')
  })

  it('computes minimal safe backtick fences dynamically', () => {
    expect(computeSafeFence('plain text')).toBe('```')
    expect(computeSafeFence('inline `code` and ``two``')).toBe('```')
    expect(computeSafeFence('contains ``` fence')).toBe('````')
    expect(computeSafeFence('has ``` and ````` five')).toBe('``````')
  })

  it('formats terminal output into a clean fenced block, preserving indentation and upgrading fences', () => {
    const raw = [
      '\u001b[36m   \u001b[0m',
      '  \u001b[32m✓\u001b[0m test passed\r',
      '```ts',
      'const x = 1',
      '```',
      '',
    ].join('\n')

    const block = formatTerminalOutputBlock(raw)
    expect(block).toBe(
      ['````', '  ✓ test passed', '```ts', 'const x = 1', '```', '````'].join('\n'),
    )
  })

  it('returns null when terminal selection is empty or only ANSI/whitespace', () => {
    expect(formatTerminalOutputBlock('')).toBeNull()
    expect(formatTerminalOutputBlock('  \r\n\t  ')).toBeNull()
    expect(formatTerminalOutputBlock('\u001b[31m   \u001b[0m\r\n\u001b[2K')).toBeNull()
  })
})
