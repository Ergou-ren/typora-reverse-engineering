// Emoji shortcode name table (ADR 0012 §2.2). gemoji is imported on first use
// so it never lands in the startup bundle.
export type EmojiNames = ReadonlyMap<string, string>

let names: EmojiNames | null = null
let pending: Promise<EmojiNames | null> | null = null

/** The table, or null while it is not loaded. */
export function loadedEmojiNames(): EmojiNames | null {
  return names
}

/** True once a load has been started, so callers trigger it only once. */
export function emojiNamesRequested(): boolean {
  return pending !== null
}

// Same name characters as the parser (`syntax/index.ts`): lowercase letters,
// digits, `_`, `+`, `-` between two colons. A match only means the *shape* is
// there — the name may still be unknown, and the text may be inside code.
const SHORTCODE_RE = /:[a-z0-9_+-]+:/

/** Whether the text contains a `:name:` shape, so callers can skip loading the
 * table when nothing could possibly be replaced. */
export function looksLikeShortcode(text: string): boolean {
  return SHORTCODE_RE.test(text)
}

/** Loads gemoji on first call; later calls reuse the same promise. A failed
 * load resolves to null — shortcodes then stay literal, without an error. */
export function loadEmojiNames(): Promise<EmojiNames | null> {
  pending ??= import('gemoji')
    .then((m) => {
      const map = new Map<string, string>()
      for (const entry of m.gemoji) for (const name of entry.names) map.set(name, entry.emoji)
      names = map
      return names
    })
    .catch(() => null)
  return pending
}
