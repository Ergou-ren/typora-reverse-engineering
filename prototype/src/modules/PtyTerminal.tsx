import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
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
  const onSessionRef = useRef(onSession)

  useEffect(() => {
    onSessionRef.current = onSession
  }, [onSession])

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
    const fitAddon = new FitAddon()
    xterm.loadAddon(fitAddon)
    xtermRef.current = xterm
    xterm.open(hostRef.current)

    const cleanups: Array<() => void> = []
    let cancelled = false
    const fitToHost = () => {
      try {
        fitAddon.fit()
      } catch {}
      if (sessionIdRef.current && xterm.cols > 1 && xterm.rows > 0) {
        void terminal.resize(sessionIdRef.current, xterm.cols, xterm.rows).catch(() => false)
      }
    }
    let resizeFrame = 0
    const scheduleFit = () => {
      cancelAnimationFrame(resizeFrame)
      resizeFrame = requestAnimationFrame(fitToHost)
    }
    const resizeObserver = new ResizeObserver(scheduleFit)
    resizeObserver.observe(hostRef.current)
    scheduleFit()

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
        onSessionRef.current?.(session.id)
        fitToHost()
        xterm.reset()
        xterm.writeln(`\x1b[90m${startOptions?.type === 'ssh' ? 'ssh' : 'integrated terminal'} session started: ${session.label}\x1b[0m`)
        cleanups.push(terminal.onData(session.id, (data) => xterm.write(data)))
        cleanups.push(terminal.onExit(session.id, ({ code }) => {
          sessionIdRef.current = null
          onSessionRef.current?.(null)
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
      resizeObserver.disconnect()
      cancelAnimationFrame(resizeFrame)
      for (const cleanup of cleanups.splice(0)) cleanup()
      const sessionId = sessionIdRef.current
      sessionIdRef.current = null
      onSessionRef.current?.(null)
      if (sessionId) void terminal.kill(sessionId).catch(() => false)
      xterm.dispose()
      xtermRef.current = null
    }
  }, [startOptions, terminal])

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
