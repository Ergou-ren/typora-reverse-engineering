import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPdfWorkerPool } from './pdfjs'

describe('createPdfWorkerPool', () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  it('shares one worker across documents and destroys it when the last reference closes', () => {
    const created: Array<{ destroy: ReturnType<typeof vi.fn> }> = []
    const pool = createPdfWorkerPool(() => {
      const worker = { destroy: vi.fn() }
      created.push(worker)
      return worker
    })

    const first = pool.acquire()
    const second = pool.acquire()
    expect(second).toBe(first)

    pool.release(first)
    expect(first.destroy).not.toHaveBeenCalled()

    pool.release(second)
    expect(first.destroy).toHaveBeenCalledTimes(1)

    const third = pool.acquire()
    expect(third).not.toBe(first)
    expect(created).toHaveLength(2)
  })

  it('reuses the idle worker within the timeout and terminates it after the final close', () => {
    vi.useFakeTimers()
    const created: Array<{ destroy: ReturnType<typeof vi.fn> }> = []
    const pool = createPdfWorkerPool(() => {
      const worker = { destroy: vi.fn() }
      created.push(worker)
      return worker
    }, 10_000)

    const first = pool.acquire()
    pool.release(first)
    expect(first.destroy).not.toHaveBeenCalled()

    const second = pool.acquire()
    expect(second).toBe(first)
    expect(created).toHaveLength(1)
    pool.release(second)
    vi.advanceTimersByTime(9_999)
    expect(first.destroy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(first.destroy).toHaveBeenCalledTimes(1)
  })

  it('ignores releasing a foreign worker so references cannot go negative', () => {
    const pool = createPdfWorkerPool(() => ({ destroy: vi.fn() }))
    const worker = pool.acquire()
    const foreign = { destroy: vi.fn() }

    pool.release(foreign)
    pool.release(worker)

    expect((worker as { destroy: ReturnType<typeof vi.fn> }).destroy).toHaveBeenCalledTimes(1)
    expect(foreign.destroy).not.toHaveBeenCalled()

    const next = pool.acquire()
    expect(next).not.toBe(worker)
  })
})
