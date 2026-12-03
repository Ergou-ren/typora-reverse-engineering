import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useWorkspaceServices } from '../lib/workspaceServices'

export function TerminalModule() {
  const { terminal, commands } = useWorkspaceServices()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const xtermRef = useRef<Terminal | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const cleanupRef = useRef<Array<() => void>>([])
  const [status, setStatus] = useState<'starting' | 'running' | 'exited' | 'unsupported' | 'error'>('starting')
  const [error, setError] = useState<string | null>(null)
  const [cwd, setCwd] = useState('')

  const disposeSessionListeners = useCallback(() => {
    for (const cleanup of cleanupRef.current.splice(0)) cleanup()
  }, [])

  const startSession = useCallback(async () => {
    const xterm = xtermRef.current
    if (!xterm || !terminal.isAvailable()) return
    if (sessionIdRef.current) {
      disposeSessionListeners()
      await terminal.kill(sessionIdRef.current).catch(() => false)
      sessionIdRef.current = null
    }
    setStatus('starting')
    setError(null)
    try {
      const session = await terminal.start()
      sessionIdRef.current = session.id
      setCwd(session.cwd)
      xterm.reset()
      xterm.writeln('\x1b[90mintegrated terminal session started\x1b[0m')
      cleanupRef.current.push(terminal.onData(session.id, (data) => xterm.write(data)))
      cleanupRef.current.push(terminal.onExit(session.id, ({ code }) => {
        sessionIdRef.current = null
        setStatus('exited')
        xterm.writeln('')
        xterm.writeln(`\x1b[90mterminal exited${code === null ? '' : ` with code ${code}`}\x1b[0m`)
      }))
      cleanupRef.current.push(xterm.onData((data) => {
        if (sessionIdRef.current) void terminal.write(sessionIdRef.current, data)
      }).dispose)
      setStatus('running')
      xterm.focus()
    } catch (caught) {
      setStatus('error')
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [disposeSessionListeners, terminal])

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
    void startSession()
    return () => {
      disposeSessionListeners()
      const sessionId = sessionIdRef.current
      sessionIdRef.current = null
      if (sessionId) void terminal.kill(sessionId).catch(() => false)
      xterm.dispose()
      xtermRef.current = null
    }
  }, [disposeSessionListeners, startSession, terminal])

  useEffect(() => {
    const unregisterStart = commands.register('terminal.start', () => void startSession())
    const unregisterRun = commands.register('terminal.runCommand', (payload) => {
      if (!sessionIdRef.current) return
      const command = typeof payload === 'string' ? payload : ''
      if (command.trim()) void terminal.write(sessionIdRef.current, `${command}\r`)
    })
    return () => {
      unregisterStart()
      unregisterRun()
    }
  }, [commands, startSession, terminal])

  return (
    <section className="terminal-module">
      <header className="terminal-toolbar">
        <div>
          <h2>Terminal</h2>
          <span>{cwd || 'local shell'}</span>
        </div>
        <button type="button" onClick={() => void startSession()} disabled={status === 'unsupported' || status === 'starting'}>
          Restart
        </button>
      </header>
      {status === 'unsupported' ? (
        <div className="terminal-unsupported">
          Terminal sessions require the Electron desktop shell. Run <code>npm run app</code> or the packaged macOS app.
        </div>
      ) : null}
      {error ? <div className="terminal-error">{error}</div> : null}
      <div className="terminal-host" ref={hostRef} />
    </section>
  )
}
