import { describe, expect, it } from 'vitest'
import {
  clampTerminalTail,
  DEFAULT_DIAGNOSTIC_MAX_LINES,
  extractTerminalBufferTail,
  extractTerminalDiagnosticContext,
  formatTerminalDiagnosticLocation,
  type TerminalBufferLike,
} from './terminalDiagnostic'

function makeBuffer(
  rows: Array<string | { text: string; isWrapped?: boolean }>,
): TerminalBufferLike {
  const normalized = rows.map((row) =>
    typeof row === 'string' ? { text: row, isWrapped: false } : row,
  )
  return {
    get length() {
      return normalized.length
    },
    getLine(y: number) {
      const item = normalized[y]
      if (!item) return undefined
      return {
        isWrapped: Boolean(item.isWrapped),
        translateToString(trimRight?: boolean) {
          return trimRight ? item.text.replace(/[ \t]+$/g, '') : item.text
        },
      }
    },
  }
}

describe('terminalDiagnostic (Issue #339)', () => {
  it('prefers non-empty active selection over buffer output and strips ANSI/OSC sequences', () => {
    const buffer = makeBuffer(['older buffer line 1', 'older buffer line 2'])
    const payload = extractTerminalDiagnosticContext({
      selection:
        '\n\x1b[31merror[E0425]\x1b[0m: cannot find value `foo`\r\n\x1b]8;;https://example.com\x07src/main.rs:12\x1b]8;;\x07\n\n',
      buffer,
      sessionKind: 'local',
      cwd: '/ws/app/src-tauri',
      shellName: 'zsh',
      workspaceRoot: '/ws',
    })

    expect(payload).not.toBeNull()
    expect(payload!.source).toBe('selection')
    expect(payload!.snippet).toBe('error[E0425]: cannot find value `foo`\nsrc/main.rs:12')
    expect(payload!.attachment).toEqual({
      kind: 'terminal',
      relPath: null,
      absPath: null,
      excerpt: 'error[E0425]: cannot find value `foo`\nsrc/main.rs:12',
      label: 'Terminal · zsh · app/src-tauri',
    })
  })

  it('falls back to up to the last 40 non-empty logical lines from active buffer when selection is empty', () => {
    const rows: string[] = []
    for (let i = 1; i <= 55; i++) {
      rows.push(`\x1b[33mline ${i}\x1b[0m`)
    }
    // Simulate trailing empty viewport rows below the shell prompt.
    rows.push('', '   ', '')

    const payload = extractTerminalDiagnosticContext({
      selection: '   ',
      buffer: makeBuffer(rows),
      sessionKind: 'local',
      cwd: '/ws',
      shellName: 'zsh',
      workspaceRoot: '/ws',
    })

    expect(payload).not.toBeNull()
    expect(payload!.source).toBe('buffer')
    const lines = payload!.snippet.split('\n')
    expect(lines).toHaveLength(DEFAULT_DIAGNOSTIC_MAX_LINES)
    expect(lines[0]).toBe('line 16')
    expect(lines[lines.length - 1]).toBe('line 55')
    expect(payload!.locationLabel).toBe('Terminal · zsh · .')
  })

  it('joins soft-wrapped buffer rows cleanly before counting logical lines', () => {
    const buffer = makeBuffer([
      'cargo test --locked',
      { text: 'error[E0308]: mismatched types in ', isWrapped: false },
      { text: 'src/git/mod.rs:142:9', isWrapped: true },
      '   ',
    ])

    const tail = extractTerminalBufferTail(buffer, 40)
    expect(tail).toBe('cargo test --locked\nerror[E0308]: mismatched types in src/git/mod.rs:142:9')
  })

  it('clamps overly long output while preserving the tail (most recent error lines)', () => {
    const longLines = Array.from({ length: 120 }, (_, i) => `row-${i + 1}: ${'x'.repeat(80)}`)
    longLines.push('FATAL: root cause at the very end')
    const raw = longLines.join('\n')

    const clamped = clampTerminalTail(raw, 400)
    expect(clamped.truncated).toBe(true)
    expect(clamped.text.length).toBeLessThanOrEqual(400)
    expect(clamped.text).toContain('FATAL: root cause at the very end')
    expect(clamped.text.startsWith('… (earlier terminal output truncated)\n')).toBe(true)
  })

  it('returns null when both selection and buffer are empty or contain only ANSI/whitespace', () => {
    const emptyBuf = makeBuffer(['', '   ', '\x1b[2J\x1b[H'])
    expect(
      extractTerminalDiagnosticContext({
        selection: '\x1b[0m   \n\t',
        buffer: emptyBuf,
        sessionKind: 'local',
        cwd: '/ws',
      }),
    ).toBeNull()

    // selectionOnly never falls back to buffer even when buffer has content.
    expect(
      extractTerminalDiagnosticContext({
        selection: '',
        buffer: makeBuffer(['non-empty error line']),
        sessionKind: 'local',
        cwd: '/ws',
        selectionOnly: true,
      }),
    ).toBeNull()
  })

  it('formats local cwd vs SSH host metadata accurately including exit code', () => {
    expect(
      formatTerminalDiagnosticLocation({
        sessionKind: 'local',
        cwd: '/ws/app/src-tauri',
        shellName: 'zsh',
        workspaceRoot: '/ws',
        exited: true,
        exitCode: 101,
      }),
    ).toBe('Terminal · zsh · app/src-tauri · exit 101')

    expect(
      formatTerminalDiagnosticLocation({
        sessionKind: 'ssh',
        cwd: '/tmp',
        sshTarget: 'ops@prod-web:2222',
        exited: true,
        exitCode: 255,
      }),
    ).toBe('SSH · ops@prod-web:2222 · exit 255')
  })
})
