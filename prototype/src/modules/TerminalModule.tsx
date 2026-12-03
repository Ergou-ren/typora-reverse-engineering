import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspaceServices } from '../lib/workspaceServices'
import { PtyTerminal, type PtyTerminalStatus } from './PtyTerminal'

export function TerminalModule() {
  const { terminal, commands } = useWorkspaceServices()
  const sessionIdRef = useRef<string | null>(null)
  const [restartKey, setRestartKey] = useState(0)
  const [status, setStatus] = useState<PtyTerminalStatus>('starting')
  const restart = useCallback(() => setRestartKey((value) => value + 1), [])
  const handleSession = useCallback((sessionId: string | null) => { sessionIdRef.current = sessionId }, [])

  useEffect(() => {
    const unregisterStart = commands.register('terminal.start', restart)
    const unregisterRun = commands.register('terminal.runCommand', (payload) => {
      if (!sessionIdRef.current) return
      const command = typeof payload === 'string' ? payload : ''
      if (command.trim()) void terminal.write(sessionIdRef.current, `${command}\r`)
    })
    return () => {
      unregisterStart()
      unregisterRun()
    }
  }, [commands, restart, terminal])

  return (
    <section className="terminal-module">
      <header className="terminal-toolbar">
        <div>
          <h2>Terminal</h2>
          <span>local shell</span>
        </div>
        <button type="button" onClick={restart} disabled={status === 'unsupported' || status === 'starting'}>
          Restart
        </button>
      </header>
      <PtyTerminal
        key={restartKey}
        onSession={handleSession}
        onStatus={setStatus}
      />
    </section>
  )
}
