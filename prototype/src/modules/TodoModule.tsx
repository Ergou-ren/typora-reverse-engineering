import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspaceServices } from '../lib/workspaceServices'

interface TodoItem {
  id: string
  text: string
  done: boolean
  createdAt: number
}

const STORAGE_KEY = 'workbench.todo-items.v1'

async function loadTodos(storage: ReturnType<typeof useWorkspaceServices>['storage']): Promise<TodoItem[]> {
  try {
    const parsed = JSON.parse(await storage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === 'string' && typeof item.text === 'string') : []
  } catch {
    return []
  }
}

export function TodoModule() {
  const { storage, commands } = useWorkspaceServices()
  const [items, setItems] = useState<TodoItem[]>([])
  const [loaded, setLoaded] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    let cancelled = false
    void loadTodos(storage).then((storedItems) => {
      if (cancelled) return
      setItems(storedItems)
      setLoaded(true)
    })
    return () => { cancelled = true }
  }, [storage])

  useEffect(() => {
    if (loaded) void storage.setItem(STORAGE_KEY, JSON.stringify(items))
  }, [items, loaded, storage])

  const addItem = useCallback((value?: string) => {
    const text = (value ?? draft).trim()
    if (!text) return
    setItems((current) => [{ id: crypto.randomUUID(), text, done: false, createdAt: Date.now() }, ...current])
    setDraft('')
  }, [draft])

  useEffect(() => {
    const registrations = [
      commands.register('todo.add', (payload) => {
        if (typeof payload === 'string') addItem(payload)
        else inputRef.current?.focus()
      }),
      commands.register('todo.toggle', (payload) => {
        if (typeof payload !== 'string') return
        setItems((current) => current.map((item) => item.id === payload ? { ...item, done: !item.done } : item))
      }),
      commands.register('todo.delete', (payload) => {
        if (typeof payload !== 'string') return
        setItems((current) => current.filter((item) => item.id !== payload))
      }),
    ]
    return () => registrations.forEach((unregister) => unregister())
  }, [addItem, commands])

  return (
    <section className="todo-module" data-testid="todo-module">
      <header className="todo-header">
        <div>
          <h2>Todo</h2>
          <p>Workspace task list prototype</p>
        </div>
        <span>{items.filter((item) => !item.done).length} open</span>
      </header>

      <form
        className="todo-add"
        onSubmit={(event) => {
          event.preventDefault()
          addItem()
        }}
      >
        <input ref={inputRef} disabled={!loaded} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Add a task…" />
        <button type="submit" disabled={!loaded}>Add</button>
      </form>

      <ul className="todo-list">
        {items.map((item) => (
          <li key={item.id} className={item.done ? 'done' : ''}>
            <label>
              <input
                type="checkbox"
                checked={item.done}
                onChange={() => setItems((current) => current.map((candidate) => candidate.id === item.id ? { ...candidate, done: !candidate.done } : candidate))}
              />
              <span>{item.text}</span>
            </label>
            <button type="button" aria-label={`Delete ${item.text}`} onClick={() => setItems((current) => current.filter((candidate) => candidate.id !== item.id))}>×</button>
          </li>
        ))}
      </ul>
      {!items.length ? <p className="todo-empty">No tasks yet.</p> : null}
    </section>
  )
}
