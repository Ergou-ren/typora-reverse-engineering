// @vitest-environment jsdom
// Unit & integration tests for Terminal 2A shortcut isolation, Bracketed Paste,
// WebLinks allowlist, dispatcher protection, and Focus Mode Escape pass-through
// (ADR 0010 §2.1–2.2, ADR 0002, Issue #162).
import { describe, expect, it, beforeEach } from 'vitest'
import {
  classifyTerminalKey,
  formatBracketedPaste,
  isSafeWebLinkUrl,
  shouldDispatcherSkipTerminalKey,
  type TerminalKeyLike,
} from './keyPolicy'
import { installDispatcher } from '../../commands/dispatcher'
import { registerCommand } from '../../commands/registry'
import { createFocusModeEscapeInterceptor } from '../../shell/focusMode'
import { getUi, setUi } from '../../shell/uiStore'

function keyEv(key: string, mods: Partial<Omit<TerminalKeyLike, 'key'>> = {}): TerminalKeyLike {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  }
}

describe('terminal 2A key policy (macOS)', () => {
  it('passes shell control keys, Tab, Shift+Tab, and bare Escape to shell', () => {
    for (const k of ['c', 'd', 'z', 'r', 'a', 'e', 'l']) {
      expect(classifyTerminalKey(keyEv(k, { ctrlKey: true }), 'mac', false), `Ctrl+${k}`).toBe(
        'shell',
      )
    }
    expect(classifyTerminalKey(keyEv('Tab'), 'mac', false)).toBe('shell')
    expect(classifyTerminalKey(keyEv('Tab', { shiftKey: true }), 'mac', false)).toBe('shell')
    expect(classifyTerminalKey(keyEv('Escape'), 'mac', false)).toBe('shell')
    expect(classifyTerminalKey(keyEv('a', { isComposing: true }), 'mac', false)).toBe('shell')
    expect(classifyTerminalKey(keyEv('Process', { keyCode: 229 }), 'mac', false)).toBe('shell')
  })

  it('yields Pica global workbench keys and shelf Ctrl+Tab to Pica', () => {
    for (const k of ['k', '.', '\\', 'w', ',', 'q', 'f', 'o', 'g']) {
      expect(classifyTerminalKey(keyEv(k, { metaKey: true }), 'mac', false), `Cmd+${k}`).toBe(
        'pica',
      )
    }
    expect(classifyTerminalKey(keyEv('Tab', { ctrlKey: true }), 'mac', false)).toBe('pica')
    expect(classifyTerminalKey(keyEv('Tab', { ctrlKey: true, shiftKey: true }), 'mac', false)).toBe(
      'pica',
    )
    expect(classifyTerminalKey(keyEv('k', { metaKey: true, shiftKey: true }), 'mac', false)).toBe(
      'pica',
    )
  })

  it('handles smart Cmd+C (copy with selection, noop without) and Cmd+V paste', () => {
    expect(classifyTerminalKey(keyEv('c', { metaKey: true }), 'mac', true)).toBe('copy')
    expect(classifyTerminalKey(keyEv('c', { metaKey: true }), 'mac', false)).toBe('noop')
    expect(classifyTerminalKey(keyEv('v', { metaKey: true }), 'mac', false)).toBe('paste')
  })
})

describe('terminal 2A key policy (Windows & Linux)', () => {
  for (const os of ['windows', 'linux'] as const) {
    it(`protects shell Ctrl+C/D/Z/R/A/E/L and Ctrl+W/K + Escape + Tab on ${os}`, () => {
      for (const k of ['c', 'd', 'z', 'r', 'a', 'e', 'l', 'w', 'k']) {
        expect(classifyTerminalKey(keyEv(k, { ctrlKey: true }), os, false), `Ctrl+${k}`).toBe(
          'shell',
        )
        expect(shouldDispatcherSkipTerminalKey(keyEv(k, { ctrlKey: true }), os)).toBe(true)
      }
      expect(classifyTerminalKey(keyEv('Escape'), os, false)).toBe('shell')
      expect(classifyTerminalKey(keyEv('Tab'), os, false)).toBe('shell')
      expect(classifyTerminalKey(keyEv('Tab', { shiftKey: true }), os, false)).toBe('shell')
    })

    it(`uses Ctrl+Shift+C/V for smart copy/paste and keeps workbench keys on ${os}`, () => {
      expect(classifyTerminalKey(keyEv('C', { ctrlKey: true, shiftKey: true }), os, true)).toBe(
        'copy',
      )
      expect(classifyTerminalKey(keyEv('C', { ctrlKey: true, shiftKey: true }), os, false)).toBe(
        'noop',
      )
      expect(classifyTerminalKey(keyEv('V', { ctrlKey: true, shiftKey: true }), os, false)).toBe(
        'paste',
      )
      expect(classifyTerminalKey(keyEv('Tab', { ctrlKey: true }), os, false)).toBe('pica')
      expect(classifyTerminalKey(keyEv('.', { ctrlKey: true }), os, false)).toBe('pica')
      expect(classifyTerminalKey(keyEv('\\', { ctrlKey: true }), os, false)).toBe('pica')
      expect(classifyTerminalKey(keyEv('K', { ctrlKey: true, shiftKey: true }), os, false)).toBe(
        'pica',
      )
    })
  }
})

describe('Bracketed Paste and WebLinks URL allowlist', () => {
  it('wraps pasted text in bracketed paste markers and strips embedded breakout sequences', () => {
    expect(formatBracketedPaste('echo hello\n')).toBe('\x1b[200~echo hello\n\x1b[201~')
    expect(formatBracketedPaste('safe\x1b[201~rm -rf /\x1b[200~tail')).toBe(
      '\x1b[200~saferm -rf /tail\x1b[201~',
    )
    // Also defeats C1 CSI and nested obfuscation via unified sendToTerminal sanitizer.
    expect(formatBracketedPaste('a\x1b[20\x1b[201~1~b\u009b201~c')).toBe('\x1b[200~abc\x1b[201~')
  })

  it('allows only http: and https: URLs and rejects file:, javascript:, data:, and invalid URLs', () => {
    expect(isSafeWebLinkUrl('https://example.com/docs?q=1#top')).toBe(true)
    expect(isSafeWebLinkUrl('http://localhost:8080/health')).toBe(true)
    expect(isSafeWebLinkUrl('  https://pica.local/test  ')).toBe(true)

    expect(isSafeWebLinkUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeWebLinkUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeWebLinkUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isSafeWebLinkUrl('wbfile:///Users/test/a.pdf')).toBe(false)
    expect(isSafeWebLinkUrl('mailto:test@example.com')).toBe(false)
    expect(isSafeWebLinkUrl('')).toBe(false)
    expect(isSafeWebLinkUrl('not-a-url')).toBe(false)
  })
})

describe('dispatcher & focus mode integration for focused terminal', () => {
  const ran: string[] = []

  beforeEach(() => {
    ran.length = 0
    document.body.innerHTML = ''
    setUi({ focusMode: false })
    registerCommand({
      id: 'termtest.palette',
      title: 'palette',
      scope: 'global',
      run: () => (ran.push('palette'), true),
    })
    registerCommand({
      id: 'termtest.close',
      title: 'close',
      scope: 'global',
      run: () => (ran.push('close'), true),
    })
    registerCommand({
      id: 'termtest.clear',
      title: 'clear',
      scope: 'card:terminal',
      run: () => (ran.push('clear'), true),
    })
  })

  it('does not exit focus mode on Escape when focus is inside a terminal card', () => {
    setUi({ focusMode: true })
    const interceptor = createFocusModeEscapeInterceptor({ isPaletteOpen: () => false })

    const card = document.createElement('div')
    card.className = 'wb-card focused'
    card.dataset.cardKind = 'terminal'
    const termRoot = document.createElement('div')
    termRoot.className = 'wb-terminal'
    const textarea = document.createElement('textarea')
    textarea.className = 'xterm-helper-textarea'
    termRoot.appendChild(textarea)
    card.appendChild(termRoot)
    document.body.appendChild(card)

    const escEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(escEv, 'target', { value: textarea })
    expect(interceptor(escEv)).toBe(false)
    expect(getUi().focusMode).toBe(true)

    // For contrast: a focused Markdown card still exits focus mode on Escape.
    card.dataset.cardKind = 'markdown'
    termRoot.className = 'wb-md'
    const mdDiv = document.createElement('div')
    card.appendChild(mdDiv)
    const mdEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(mdEsc, 'target', { value: mdDiv })
    expect(interceptor(mdEsc)).toBe(true)
    expect(getUi().focusMode).toBe(false)
  })

  it('protects Windows/Linux Ctrl+W and Ctrl+K inside terminal while letting macOS Cmd+K and Cmd+Shift+K run', () => {
    const card = document.createElement('div')
    card.className = 'wb-card focused'
    card.dataset.cardKind = 'terminal'
    const termRoot = document.createElement('div')
    termRoot.className = 'wb-terminal'
    const textarea = document.createElement('textarea')
    textarea.className = 'xterm-helper-textarea'
    termRoot.appendChild(textarea)
    card.appendChild(termRoot)
    document.body.appendChild(card)

    // Windows: Ctrl+W and Ctrl+K belong to shell, must NOT fire global close/palette.
    const uninstallWin = installDispatcher({
      getOS: () => 'windows',
      getTable: () => [
        { key: 'Ctrl-w', command: 'termtest.close', scope: 'global', source: 'core' },
        { key: 'Ctrl-k', command: 'termtest.palette', scope: 'global', source: 'core' },
      ],
      getActiveScopes: () => ['card:terminal', 'global'],
      getContext: () => ({ editor: null, card: null }),
    })
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'w', ctrlKey: true, bubbles: true, cancelable: true }),
    )
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
    )
    expect(ran).toEqual([])
    uninstallWin()

    // macOS: Meta+K runs global palette and Shift+Meta+K runs card:terminal clear, while Ctrl+C is skipped.
    const uninstallMac = installDispatcher({
      getOS: () => 'mac',
      getTable: () => [
        { key: 'Meta-k', command: 'termtest.palette', scope: 'global', source: 'core' },
        {
          key: 'Shift-Meta-k',
          command: 'termtest.clear',
          scope: 'card:terminal',
          source: 'module',
        },
      ],
      getActiveScopes: () => ['card:terminal', 'global'],
      getContext: () => ({ editor: null, card: null }),
    })
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }),
    )
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'K',
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    expect(ran).toEqual(['palette', 'clear'])
    uninstallMac()
  })
})
