import { useCallback, useEffect, useMemo, useState } from 'react'
import { useWorkspaceServices } from '../lib/workspaceServices'
import { PtyTerminal } from './PtyTerminal'
import type { DesktopTerminalStartOptions } from '../lib/platformFileSystem'

interface RemoteProfile {
  id: string
  name: string
  host: string
  username: string
  port: string
  identityFile: string
  createdAt: number
}

const STORAGE_KEY = 'workbench.remote-profiles.v1'

async function loadProfiles(storage: ReturnType<typeof useWorkspaceServices>['storage']): Promise<RemoteProfile[]> {
  try {
    const parsed = JSON.parse(await storage.getItem(STORAGE_KEY) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((profile) => profile && typeof profile.id === 'string' && typeof profile.host === 'string')
  } catch {
    return []
  }
}

export function RemoteModule() {
  const { storage, commands } = useWorkspaceServices()
  const [profiles, setProfiles] = useState<RemoteProfile[]>([])
  const [loaded, setLoaded] = useState(false)
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [host, setHost] = useState('')
  const [username, setUsername] = useState('')
  const [port, setPort] = useState('')
  const [identityFile, setIdentityFile] = useState('')

  useEffect(() => {
    let cancelled = false
    void loadProfiles(storage).then((storedProfiles) => {
      if (cancelled) return
      setProfiles(storedProfiles)
      setLoaded(true)
    })
    return () => { cancelled = true }
  }, [storage])

  useEffect(() => {
    if (loaded) void storage.setItem(STORAGE_KEY, JSON.stringify(profiles))
  }, [loaded, profiles, storage])

  const activeProfile = profiles.find((profile) => profile.id === activeProfileId) ?? null
  const activeOptions = useMemo<DesktopTerminalStartOptions | undefined>(() => {
    if (!activeProfile) return undefined
    const parsedPort = Number(activeProfile.port)
    return {
      type: 'ssh',
      host: activeProfile.host,
      username: activeProfile.username || undefined,
      port: Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : undefined,
      identityFile: activeProfile.identityFile || undefined,
    }
  }, [activeProfile])

  const saveProfile = useCallback(() => {
    const trimmedHost = host.trim()
    if (!trimmedHost) return
    setProfiles((current) => [{
      id: crypto.randomUUID(),
      name: name.trim() || trimmedHost,
      host: trimmedHost,
      username: username.trim(),
      port: port.trim(),
      identityFile: identityFile.trim(),
      createdAt: Date.now(),
    }, ...current])
    setName('')
    setHost('')
    setUsername('')
    setPort('')
    setIdentityFile('')
  }, [host, identityFile, name, port, username])

  const connect = useCallback((profileId: string) => {
    if (profiles.some((profile) => profile.id === profileId)) setActiveProfileId(profileId)
  }, [profiles])

  const disconnect = useCallback(() => setActiveProfileId(null), [])

  useEffect(() => {
    const registrations = [
      commands.register('remote.connect', (payload) => {
        if (typeof payload === 'string') connect(payload)
      }),
      commands.register('remote.disconnect', disconnect),
    ]
    return () => registrations.forEach((unregister) => unregister())
  }, [commands, connect, disconnect])

  return (
    <section className="remote-module">
      <header className="remote-header">
        <div>
          <h2>Remote</h2>
          <p>SSH connection profiles and embedded remote shells</p>
        </div>
        <span>{profiles.length} profiles</span>
      </header>

      <form
        className="remote-form"
        onSubmit={(event) => {
          event.preventDefault()
          saveProfile()
        }}
      >
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Profile name" disabled={!loaded} />
        <input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="User" disabled={!loaded} />
        <input value={host} onChange={(event) => setHost(event.target.value)} placeholder="Host" disabled={!loaded} required />
        <input value={port} onChange={(event) => setPort(event.target.value)} placeholder="Port" inputMode="numeric" disabled={!loaded} />
        <input value={identityFile} onChange={(event) => setIdentityFile(event.target.value)} placeholder="Identity file (optional)" disabled={!loaded} />
        <button type="submit" disabled={!loaded}>Save profile</button>
      </form>
      <p className="remote-security-note">Passwords are never stored; SSH authentication happens interactively in the terminal or through your SSH agent/keychain.</p>

      <div className="remote-content">
        <aside className="remote-profiles">
          {profiles.map((profile) => (
            <article key={profile.id} className={profile.id === activeProfileId ? 'active' : ''}>
              <strong>{profile.name}</strong>
              <span>{profile.username ? `${profile.username}@` : ''}{profile.host}{profile.port ? `:${profile.port}` : ''}</span>
              <div>
                <button type="button" onClick={() => connect(profile.id)}>Connect</button>
                <button type="button" onClick={() => setProfiles((current) => current.filter((candidate) => candidate.id !== profile.id))}>Delete</button>
              </div>
            </article>
          ))}
          {!profiles.length ? <p className="remote-empty">No SSH profiles yet.</p> : null}
        </aside>

        <div className="remote-session">
          {activeProfile && activeOptions ? (
            <>
              <header className="terminal-toolbar remote-session-toolbar">
                <div>
                  <h2>{activeProfile.name}</h2>
                  <span>{activeProfile.username ? `${activeProfile.username}@` : ''}{activeProfile.host}</span>
                </div>
                <button type="button" onClick={disconnect}>Disconnect</button>
              </header>
              <PtyTerminal key={activeProfile.id} startOptions={activeOptions} />
            </>
          ) : (
            <div className="remote-empty-session">Select a profile and connect to open an SSH terminal.</div>
          )}
        </div>
      </div>
    </section>
  )
}
