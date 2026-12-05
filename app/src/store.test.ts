import { describe, it, expect } from 'vitest'
import { getStatus, setStatus, subscribeStatus } from './store'

describe('setStatus', () => {
  it('does not notify when the patch changes nothing', () => {
    let calls = 0
    const un = subscribeStatus(() => calls++)
    const before = getStatus()
    setStatus({ words: before.words, dirty: before.dirty })
    expect(calls).toBe(0)
    setStatus({ words: before.words + 1 })
    expect(calls).toBe(1)
    un()
  })
})
