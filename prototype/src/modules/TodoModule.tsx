import { useEffect, useState } from 'react'
import { useWorkspaceServices } from '../lib/workspaceServices'

interface TodoItem {
  id: string
  text: string
  done: boolean
  createdAt: number
}

const STORAGE_KEY = 'workbench.todo-items.v1'

function loadTodos(storage: ReturnType<typeof useWorkspaceServices>['storage']): TodoItem[] {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === 'string' && typeof item.text === 'string') : []
  } catch {
    return []
  }
}

export function TodoModule() {
  const { storage } = useWorkspaceServices()
  const [items, setItems] = useState<TodoItem[]>(() => loadTodos(storage))
  const [draft, setDraft] = useState('')

  useEffect(() => {
    storage.setItem(STORAGE_KEY, JSON.stringify(items))
  }, [items, storage])

  const addItem = () => {
    const text = draft.trim()
    if (!text) return
    setItems((current) => [{ id: crypto.randomUUID(), text, done: false, createdAt: Date.now() }, ...current])
    setDraft('')
  }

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
        <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Add a task…" />
        <button type="submit">Add</button>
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
