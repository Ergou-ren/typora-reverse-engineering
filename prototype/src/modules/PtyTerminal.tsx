import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { DesktopTerminalStartOptions } from '../lib/platformFileSystem'
import { useWorkspaceServices } from '../lib/workspaceServices'

export type PtyTerminalStatus = 'starting' | 'running' | 'exited' | 'unsupported' | 'error'

export function PtyTerminal({ startOptions, onSession, onStatus }: {
  startOptions?: DesktopTerminalStartOptions
  onSession?: (sessionId: string | null) => void
  onStatus?: (status: PtyTerminalStatus) => void
}) {
  const { terminal } = useWorkspaceServices()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const xtermRef = useRef<Terminal | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const [status, setStatus] = useState<PtyTerminalStatus>('starting')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    onStatus?.(status)
  }, [onStatus, status])

  useEffect(() => {
    if (!hostRef.current) return
    if (!terminal.isAvailable()) {
      setStatus('unsupported')
      return
    }

    const xterm = new Terminal({
      cols: 132,
      rows: 30,
      fontFamily: 'SF Mono, Menlo, Monaco, monospace',
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: {
        background: '#111318',
        foreground: '#e6e8eb',
        cursor: '#8ab4f8',
      },
    })
    xtermRef.current = xterm
    xterm.open(hostRef.current)

    const cleanups: Array<() => void> = []
    let cancelled = false

    async function start() {
      setStatus('starting')
      setError(null)
      try {
        const session = await terminal.start(startOptions)
        if (cancelled) {
          await terminal.kill(session.id).catch(() => false)
          return
        }
        sessionIdRef.current = session.id
        onSession?.(session.id)
        xterm.reset()
        xterm.writeln(`\x1b[90m${startOptions?.type === 'ssh' ? 'ssh' : 'integrated terminal'} session started: ${session.label}\x1b[0m`)
        cleanups.push(terminal.onData(session.id, (data) => xterm.write(data)))
        cleanups.push(terminal.onExit(session.id, ({ code }) => {
          sessionIdRef.current = null
          onSession?.(null)
          setStatus('exited')
          xterm.writeln('')
          xterm.writeln(`\x1b[90mterminal exited${code === null ? '' : ` with code ${code}`}\x1b[0m`)
        }))
        cleanups.push(xterm.onData((data) => {
          if (sessionIdRef.current) void terminal.write(sessionIdRef.current, data)
        }).dispose)
        setStatus('running')
        xterm.focus()
      } catch (caught) {
        setStatus('error')
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    }

    void start()
    return () => {
      cancelled = true
      for (const cleanup of cleanups.splice(0)) cleanup()
      const sessionId = sessionIdRef.current
      sessionIdRef.current = null
      onSession?.(null)
      if (sessionId) void terminal.kill(sessionId).catch(() => false)
      xterm.dispose()
      xtermRef.current = null
    }
  }, [onSession, startOptions, terminal])

  return (
    <>
      {status === 'unsupported' ? (
        <div className="terminal-unsupported">
          Terminal sessions require the Electron desktop shell. Run <code>npm run app</code> or the packaged macOS app.
        </div>
      ) : null}
      {error ? <div className="terminal-error">{error}</div> : null}
      <div className="terminal-host" ref={hostRef} />
    </>
  )
}
