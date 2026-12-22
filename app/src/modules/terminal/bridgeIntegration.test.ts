// @vitest-environment jsdom
// Integration tests for Markdown <-> Terminal bidirectional bridge
// (ADR 0004 §2.3, ADR 0010 §2.4 4A, Issue #164):
// - Markdown code block -> Terminal (single-line no CR/LF, multi-line ConfirmDialog
//   cancel/confirm with Bracketed Paste, shelf swapIn restore, auto-spawn when none
//   running, empty block notice)
// - Terminal selection floating toolbar -> Markdown (ANSI stripping, dynamic fence
//   escalation, single-step Cmd+Z undo, shelf Markdown restore, no-Markdown notice)
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { TerminalCard, type FitAddonLike, type TerminalLike } from './card'
import type { TerminalBackend, TerminalOutputEvent, TerminalOutputListener } from './backend'
import { BRACKETED_PASTE_END, BRACKETED_PASTE_START } from './sendToTerminal'
import { browserPlatform } from '../../platform/browser'
import type { Platform } from '../../platform/types'
import { CardManager } from '../../shell/cardManager'
import { registerModule, resetModulesForTests } from '../../shell/modules'
import { MarkdownCard } from '../markdown/card'
import { setLocale } from '../../i18n'
import type { ConfirmDialogOptions, NotifyLevel } from '../../shell/uiStore'

// jsdom lacks Range.prototype.getClientRects used by CM6 layout ticks.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
}

interface FakeTerminalControl {
  selection: string
  focusedCount: number
  setSelection(text: string): void
}

function createTerminalTestModule() {
  let seq = 0
  const writeCalls: { sessionId: string; data: string }[] = []
  const spawnCalls: { cwd?: string; cols: number; rows: number }[] = []
  const listeners = new Map<string, TerminalOutputListener>()
  const controls: FakeTerminalControl[] = []
  let deferSpawnResolve: (() => void) | null = null
  let holdNextSpawn = false

  const backend: TerminalBackend = {
    async spawn(opts, onOutput) {
      spawnCalls.push(opts)
      if (holdNextSpawn) {
        holdNextSpawn = false
        await new Promise<void>((resolve) => {
          deferSpawnResolve = resolve
        })
      }
      const sessionId = `pty-${++seq}`
      listeners.set(sessionId, onOutput)
      return {
        sessionId,
        title: `zsh-${seq}`,
        cwd: opts.cwd ?? '/mock/home',
        shell: '/bin/zsh',
        cols: opts.cols,
        rows: opts.rows,
      }
    },
    async attach(sessionId, onOutput) {
      listeners.set(sessionId, onOutput)
      return {
        sessionId,
        buffer: new Uint8Array(0),
        exited: false,
        exitCode: null,
        cols: 80,
        rows: 24,
      }
    },
    async write(sessionId, data) {
      writeCalls.push({ sessionId, data })
    },
    async resize() {},
    async hasForegroundProcess() {
      return { hasForegroundProcess: false }
    },
    async kill(sessionId) {
      listeners.delete(sessionId)
    },
  }

  const createTerminal: NonNullable<
    ConstructorParameters<typeof TerminalCard>[2]
  >['createTerminal'] = ({ theme, fontFamily }) => {
    let selectionListener: (() => void) | null = null
    const control: FakeTerminalControl = {
      selection: '',
      focusedCount: 0,
      setSelection(text: string) {
        control.selection = text
        selectionListener?.()
      },
    }
    controls.push(control)

    const term: TerminalLike = {
      cols: 80,
      rows: 24,
      options: { theme, fontFamily },
      unicode: { activeVersion: '11' },
      open(parent) {
        const el = document.createElement('div')
        el.className = 'xterm'
        parent.appendChild(el)
      },
      focus() {
        control.focusedCount++
      },
      write() {},
      clear() {},
      hasSelection() {
        return control.selection.length > 0
      },
      getSelection() {
        return control.selection
      },
      clearSelection() {
        control.selection = ''
        selectionListener?.()
      },
      loadAddon() {},
      onData() {
        return { dispose: () => {} }
      },
      onTitleChange() {
        return { dispose: () => {} }
      },
      onSelectionChange(listener) {
        selectionListener = listener
        return { dispose: () => (selectionListener = null) }
      },
      attachCustomKeyEventHandler() {},
      dispose() {},
    }
    const fitAddon: FitAddonLike = {
      activate: () => {},
      dispose: () => {},
      fit: () => {},
    }
    return { term, fitAddon }
  }

  const emit = (sessionId: string, ev: TerminalOutputEvent) => {
    listeners.get(sessionId)?.(ev)
  }

  return {
    backend,
    writeCalls,
    spawnCalls,
    controls,
    emit,
    holdNextSpawn: () => {
      holdNextSpawn = true
    },
    releaseSpawn: () => {
      deferSpawnResolve?.()
      deferSpawnResolve = null
    },
    register() {
      registerModule({
        id: 'terminal',
        definition: {
          id: 'terminal',
          cardKinds: [
            {
              kind: 'terminal',
              category: 'session',
              create: async (ctx, input) =>
                new TerminalCard(ctx, input, { backend, createTerminal }),
            },
          ],
        },
      })
    },
  }
}

function registerMarkdownTestModule(): void {
  registerModule({
    id: 'markdown',
    fileExtensions: ['md', 'markdown'],
    definition: {
      id: 'markdown',
      cardKinds: [
        {
          kind: 'markdown',
          category: 'text',
          fileExtensions: ['md', 'markdown'],
          create: async (ctx, input) => new MarkdownCard(ctx, input),
        },
      ],
    },
  })
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('Markdown <-> Terminal bidirectional bridge integration (Issue #164)', () => {
  const notices: { level: NotifyLevel; message: string }[] = []
  let platform: Platform
  let manager: CardManager
  let termMod: ReturnType<typeof createTerminalTestModule>

  beforeEach(() => {
    setLocale('en')
    notices.length = 0
    document.body.innerHTML = ''
    resetModulesForTests()
    registerMarkdownTestModule()
    termMod = createTerminalTestModule()
    termMod.register()

    platform = {
      ...browserPlatform,
      readTextFile: async () => '# Doc\n\n```sh\necho hi\n```\n',
    }
    manager = new CardManager({
      platform,
      notify: (level, message) => notices.push({ level, message }),
    })
  })

  afterEach(() => {
    for (const c of [...manager.cards]) c.dispose()
    resetModulesForTests()
  })

  it('auto-spawns terminal with active doc cwd, waits for PTY ready, and sends single-line WITHOUT CR/LF', async () => {
    await manager.open('/workspace/guide/notes.md')
    expect(manager.cards).toHaveLength(1)

    termMod.holdNextSpawn()
    const sendPromise = manager.sendToTerminal('echo PICA_4A_SAFE\n\n')
    await flushMicrotasks()
    expect(termMod.spawnCalls).toHaveLength(1)
    expect(termMod.spawnCalls[0].cwd).toBe('/workspace/guide')
    expect(termMod.writeCalls).toHaveLength(0)

    termMod.releaseSpawn()
    const ok = await sendPromise
    expect(ok).toBe(true)
    expect(termMod.writeCalls).toEqual([{ sessionId: 'pty-1', data: 'echo PICA_4A_SAFE' }])
    expect(termMod.writeCalls[0].data.endsWith('\n')).toBe(false)
    expect(termMod.writeCalls[0].data.endsWith('\r')).toBe(false)
    expect(manager.focused?.kind).toBe('terminal')
    expect(notices.some((n) => n.message.includes('zsh-1'))).toBe(true)
  })

  it('prompts ConfirmDialog for multi-line code: cancel writes nothing, confirm sends sanitized Bracketed Paste without trailing Enter', async () => {
    await manager.openKind('terminal')
    await flushMicrotasks()

    const dialogs: ConfirmDialogOptions[] = []
    const multiCode = 'cd app\n\u001b[201~echo pwn\nnpm test\n'

    // Cancel must write nothing to PTY.
    const cancelled = await manager.sendToTerminal(multiCode, {
      confirmDialog: async (opts) => {
        dialogs.push(opts)
        return false
      },
    })
    expect(cancelled).toBe(false)
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].message).toContain('3')
    expect(dialogs[0].codePreview).toContain('cd app')
    expect(dialogs[0].codePreview).toContain('npm test')
    expect(termMod.writeCalls).toHaveLength(0)

    // Confirm must send sanitized Bracketed Paste with zero trailing CR/LF.
    const confirmed = await manager.sendToTerminal(multiCode, {
      confirmDialog: async () => true,
    })
    expect(confirmed).toBe(true)
    expect(termMod.writeCalls).toHaveLength(1)
    expect(termMod.writeCalls[0].data).toBe(
      `${BRACKETED_PASTE_START}cd app\necho pwn\nnpm test${BRACKETED_PASTE_END}`,
    )
    expect(termMod.writeCalls[0].data.endsWith('\r')).toBe(false)
    expect(termMod.writeCalls[0].data.endsWith('\n')).toBe(false)
  })

  it('restores a stashed terminal from shelf and ignores exited terminals when routing sendToTerminal', async () => {
    const md = (await manager.openUntitled('# Hello\n'))!
    const term1 = (await manager.openKind('terminal')) as TerminalCard
    await flushMicrotasks()

    // Collapse running terminal into shelf; sendToTerminal must swap it back to stage.
    await manager.collapse(term1)
    expect(manager.isStashed(term1)).toBe(true)

    const ok1 = await manager.sendToTerminal('pwd\n')
    expect(ok1).toBe(true)
    expect(manager.isStashed(term1)).toBe(false)
    expect(termMod.writeCalls).toEqual([{ sessionId: 'pty-1', data: 'pwd' }])

    // If the only terminal has exited, sendToTerminal spawns a fresh running terminal.
    termMod.emit('pty-1', { type: 'exit', exitCode: 0 })
    expect(term1.isExited()).toBe(true)

    manager.focusCard(md)
    const ok2 = await manager.sendToTerminal('whoami')
    expect(ok2).toBe(true)
    expect(termMod.spawnCalls).toHaveLength(2)
    expect(termMod.writeCalls[1]).toEqual({ sessionId: 'pty-2', data: 'whoami' })
  })

  it('rejects empty code blocks with a gentle info notice without spawning a terminal', async () => {
    const ok = await manager.sendToTerminal('   \n\r\n  ')
    expect(ok).toBe(false)
    expect(termMod.spawnCalls).toHaveLength(0)
    expect(notices[0].level).toBe('info')
  })

  it('shows selection toolbar on terminal selection, inserts ANSI-stripped safe-fenced output into Markdown with single-step undo, and notifies when no Markdown card is open', async () => {
    const md = (await manager.openUntitled('# Notes\n\n')) as MarkdownCard
    // Move cursor to end of document.
    const endPos = md.view.state.doc.length
    md.view.dispatch({ selection: { anchor: endPos } })
    const initialDoc = md.view.state.doc.toString()

    const termCard = (await manager.openKind('terminal')) as TerminalCard
    await flushMicrotasks()
    const host = manager.hostFor(termCard)!
    const selBar = host.querySelector<HTMLElement>('.wb-terminal-selection-bar')!
    const insertBtn = host.querySelector<HTMLButtonElement>(
      '[data-terminal-action="insert-markdown"]',
    )!

    expect(selBar.hidden).toBe(true)

    // Selecting colored output containing triple backticks reveals the toolbar.
    termMod.controls[0].setSelection(
      '\u001b[32mPASS\u001b[0m\r\n```md\nhello\n```\r\n\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007',
    )
    expect(selBar.hidden).toBe(false)

    // Stash Markdown card to verify automatic shelf restoration on insert.
    await manager.collapse(md)
    expect(manager.isStashed(md)).toBe(true)

    insertBtn.click()
    await flushMicrotasks()

    expect(manager.isStashed(md)).toBe(false)
    expect(selBar.hidden).toBe(true)
    const afterInsert = md.view.state.doc.toString()
    expect(afterInsert).toBe(
      `${initialDoc}${'````'}\nPASS\n${'```'}md\nhello\n${'```'}\nlink\n${'````'}`,
    )

    // Single-step Cmd+Z undo removes the entire inserted block cleanly.
    expect(md.undo()).toBe(true)
    expect(md.view.state.doc.toString()).toBe(initialDoc)

    // Inserting at offset 0 right before a heading separates closing fence from heading.
    md.view.dispatch({ selection: { anchor: 0 } })
    termMod.controls[0].setSelection('line1')
    expect(termCard.insertSelectionToMarkdown()).toBe(true)
    expect(md.view.state.doc.toString()).toBe(`\`\`\`\nline1\n\`\`\`\n\n${initialDoc}`)
    expect(md.undo()).toBe(true)
    expect(md.view.state.doc.toString()).toBe(initialDoc)

    // Closing the only Markdown card and retrying produces a friendly info notice.
    await manager.close(md)
    notices.length = 0
    termMod.controls[0].setSelection('echo still works')
    expect(termCard.insertSelectionToMarkdown()).toBe(false)
    expect(notices[0].level).toBe('info')
    expect(notices[0].message.toLowerCase()).toContain('markdown')
  })
})
