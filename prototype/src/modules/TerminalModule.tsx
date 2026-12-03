import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspaceServices } from '../lib/workspaceServices'
import { PtyTerminal, type PtyTerminalStatus } from './PtyTerminal'

interface TerminalTab {
  id: number
  restart: number
  title: string
}

export function TerminalModule() {
  const { terminal, commands } = useWorkspaceServices()
  const sessionIdsRef = useRef(new Map<number, string>())
  const nextTabIdRef = useRef(2)
  const [tabs, setTabs] = useState<TerminalTab[]>([{ id: 1, restart: 0, title: 'Shell 1' }])
  const [activeTabId, setActiveTabId] = useState(1)
  const [status, setStatus] = useState<PtyTerminalStatus>('starting')

  const addTab = useCallback(() => {
    const id = nextTabIdRef.current++
    setTabs((current) => [...current, { id, restart: 0, title: `Shell ${id}` }])
    setActiveTabId(id)
  }, [])

  const restartActiveTab = useCallback(() => {
    setTabs((current) => current.map((tab) => tab.id === activeTabId ? { ...tab, restart: tab.restart + 1 } : tab))
  }, [activeTabId])

  const closeTab = useCallback((tabId: number) => {
    setTabs((current) => {
      if (current.length === 1) return current.map((tab) => tab.id === tabId ? { ...tab, restart: tab.restart + 1 } : tab)
      const next = current.filter((tab) => tab.id !== tabId)
      if (tabId === activeTabId) setActiveTabId(next[next.length - 1].id)
      return next
    })
  }, [activeTabId])

  useEffect(() => {
    const unregisterStart = commands.register('terminal.start', addTab)
    const unregisterRun = commands.register('terminal.runCommand', (payload) => {
      const sessionId = sessionIdsRef.current.get(activeTabId)
      if (!sessionId) return
      const command = typeof payload === 'string' ? payload : ''
      if (command.trim()) void terminal.write(sessionId, `${command}\r`)
    })
    return () => {
      unregisterStart()
      unregisterRun()
    }
  }, [activeTabId, addTab, commands, terminal])

  return (
    <section className="terminal-module">
      <header className="terminal-toolbar">
        <div>
          <h2>Terminal</h2>
          <span>local shell sessions</span>
        </div>
        <div className="terminal-actions">
          <button type="button" onClick={addTab}>New shell</button>
          <button type="button" onClick={restartActiveTab} disabled={status === 'unsupported' || status === 'starting'}>
            Restart
          </button>
        </div>
      </header>
      <div className="terminal-tabs" role="tablist" aria-label="Terminal sessions">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={tab.id === activeTabId}
            className={tab.id === activeTabId ? 'active' : ''}
            onClick={() => setActiveTabId(tab.id)}
          >
            {tab.title}
            <span
              aria-label={`Close ${tab.title}`}
              role="button"
              tabIndex={-1}
              onClick={(event) => {
                event.stopPropagation()
                closeTab(tab.id)
              }}
            >
              ×
            </span>
          </button>
        ))}
      </div>
      <div className="terminal-session-stack">
        {tabs.map((tab) => (
          <div key={`${tab.id}:${tab.restart}`} className={tab.id === activeTabId ? 'terminal-tab-surface' : 'terminal-tab-surface module-inactive'}>
            <PtyTerminal
              onSession={(sessionId) => {
                if (sessionId) sessionIdsRef.current.set(tab.id, sessionId)
                else sessionIdsRef.current.delete(tab.id)
              }}
              onStatus={(nextStatus) => {
                if (tab.id === activeTabId) setStatus(nextStatus)
              }}
            />
          </div>
        ))}
      </div>
    </section>
  )
}
