import { describe, it, expect } from 'vitest'
import { loadEmojiNames, loadedEmojiNames, emojiNamesRequested, looksLikeShortcode } from './emoji'

// One lifecycle test: emoji.ts keeps a process-wide cache, so separate tests
// here would only pass in declaration order.
describe('emoji name table (ADR 0012 §2.2)', () => {
  it('starts absent, loads the real gemoji table on first call, then reuses it', async () => {
    expect(loadedEmojiNames()).toBeNull()
    expect(emojiNamesRequested()).toBe(false)

    const names = await loadEmojiNames()
    expect(names).not.toBeNull()
    // Every name GitHub accepts is present; the count only guards against a
    // silent change in gemoji's export shape.
    expect(names!.size).toBeGreaterThan(1800)
    expect(names!.get('smile')).toBe('😄')
    expect(names!.get('+1')).toBe('👍')
    expect(names!.get('warning')).toBe('⚠️')
    // No numeric names, which is why a clock time stays literal.
    expect(names!.get('30')).toBeUndefined()

    expect(loadedEmojiNames()).toBe(names)
    expect(emojiNamesRequested()).toBe(true)
    expect(await loadEmojiNames()).toBe(names)
  })
})

describe('looksLikeShortcode', () => {
  it('accepts the name characters from the ADR', () => {
    for (const text of [':smile:', 'a :+1: b', ':a_b-c:', ':100:']) {
      expect(looksLikeShortcode(text)).toBe(true)
    }
  })

  it('rejects text that cannot hold a shortcode', () => {
    for (const text of ['plain', ':Smile:', ':a b:', '::', ':smile', 'a : b']) {
      expect(looksLikeShortcode(text)).toBe(false)
    }
  })

  it('is shape-only: a clock time still looks like one', () => {
    // Harmless: an unknown name is never replaced, the table just loads once.
    expect(looksLikeShortcode('10:30:45')).toBe(true)
  })
})
