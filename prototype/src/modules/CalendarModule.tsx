import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useWorkspaceServices } from '../lib/workspaceServices'

interface CalendarEvent {
  id: string
  title: string
  date: string
  time?: string
  createdAt: number
}

const STORAGE_KEY = 'workbench.calendar-events.v1'

function dateKey(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function monthLabel(date: Date) {
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'long' })
}

async function loadEvents(storage: ReturnType<typeof useWorkspaceServices>['storage']): Promise<CalendarEvent[]> {
  try {
    const parsed = JSON.parse(await storage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((event) => event && typeof event.id === 'string' && typeof event.title === 'string' && typeof event.date === 'string') : []
  } catch {
    return []
  }
}

export function CalendarModule() {
  const { storage, commands } = useWorkspaceServices()
  const today = useMemo(() => new Date(), [])
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  const [selectedDate, setSelectedDate] = useState(dateKey(today))
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [loaded, setLoaded] = useState(false)
  const [title, setTitle] = useState('')
  const [time, setTime] = useState('')
  const titleRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    let cancelled = false
    void loadEvents(storage).then((storedEvents) => {
      if (cancelled) return
      setEvents(storedEvents)
      setLoaded(true)
    })
    return () => { cancelled = true }
  }, [storage])

  useEffect(() => {
    if (loaded) void storage.setItem(STORAGE_KEY, JSON.stringify(events))
  }, [events, loaded, storage])

  const openToday = useCallback(() => {
    const now = new Date()
    setMonth(new Date(now.getFullYear(), now.getMonth(), 1))
    setSelectedDate(dateKey(now))
  }, [])

  const addEvent = useCallback((value?: string) => {
    const eventTitle = (value ?? title).trim()
    if (!eventTitle) return
    setEvents((current) => [...current, { id: crypto.randomUUID(), title: eventTitle, date: selectedDate, time: time || undefined, createdAt: Date.now() }].sort((a, b) => `${a.date}${a.time ?? ''}`.localeCompare(`${b.date}${b.time ?? ''}`)))
    setTitle('')
    setTime('')
  }, [selectedDate, time, title])

  useEffect(() => {
    const registrations = [
      commands.register('calendar.newEvent', (payload) => {
        if (typeof payload === 'string') addEvent(payload)
        else titleRef.current?.focus()
      }),
      commands.register('calendar.openToday', () => openToday()),
    ]
    return () => registrations.forEach((unregister) => unregister())
  }, [addEvent, commands, openToday])

  const cells = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1)
    const start = new Date(first)
    start.setDate(first.getDate() - first.getDay())
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start)
      date.setDate(start.getDate() + index)
      return date
    })
  }, [month])

  const selectedEvents = events.filter((event) => event.date === selectedDate)

  return (
    <section className="calendar-module" data-testid="calendar-module">
      <header className="calendar-header">
        <div>
          <h2>{monthLabel(month)}</h2>
          <p>Workspace calendar prototype</p>
        </div>
        <div className="calendar-nav">
          <button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
          <button type="button" onClick={openToday}>Today</button>
          <button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
        </div>
      </header>

      <div className="calendar-grid" role="grid">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => <strong key={day}>{day}</strong>)}
        {cells.map((date) => {
          const key = dateKey(date)
          const dayEvents = events.filter((event) => event.date === key)
          return (
            <button
              type="button"
              key={key}
              className={`calendar-day ${date.getMonth() === month.getMonth() ? '' : 'outside'} ${key === selectedDate ? 'selected' : ''}`}
              onClick={() => setSelectedDate(key)}
            >
              <span>{date.getDate()}</span>
              {dayEvents.length ? <small>{dayEvents.length}</small> : null}
            </button>
          )
        })}
      </div>

      <form className="calendar-add" onSubmit={(event) => { event.preventDefault(); addEvent() }}>
        <input ref={titleRef} disabled={!loaded} value={title} onChange={(event) => setTitle(event.target.value)} placeholder={`Event on ${selectedDate}`} />
        <input disabled={!loaded} value={time} onChange={(event) => setTime(event.target.value)} placeholder="Time" type="time" />
        <button type="submit" disabled={!loaded}>Add</button>
      </form>

      <ul className="calendar-events">
        {selectedEvents.map((event) => (
          <li key={event.id}>
            <span>{event.time ? `${event.time} ` : ''}{event.title}</span>
            <button type="button" aria-label={`Delete ${event.title}`} onClick={() => setEvents((current) => current.filter((candidate) => candidate.id !== event.id))}>×</button>
          </li>
        ))}
      </ul>
      {!selectedEvents.length ? <p className="calendar-empty">No events for this day.</p> : null}
    </section>
  )
}
