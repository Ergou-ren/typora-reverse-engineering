// Pure word counting over a document chunk iterator — no string copies, no
// split() giant arrays. CJK characters each count as one word (like most
// editors); other words are maximal runs of non-whitespace.

function isCjk(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
    (cp >= 0x2e80 && cp <= 0x9fff) || // CJK radicals, kana, han, ext-a
    (cp >= 0xa000 && cp <= 0xa4cf) || // Yi
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compat ideographs
    (cp >= 0xff00 && cp <= 0xff60) || // fullwidth forms
    (cp >= 0x20000 && cp <= 0x2fa1f) // CJK ext b+
  )
}

function isSpace(cp: number): boolean {
  return cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d || cp === 0x0b || cp === 0x0c
}

export function countWordsInString(text: string): number {
  let count = 0
  let inWord = false
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i)
    // Combine surrogate pairs
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1)
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00)
        i++
      }
    }
    if (isSpace(cp)) {
      inWord = false
    } else if (isCjk(cp)) {
      count++
      inWord = false
    } else if (!inWord) {
      inWord = true
      count++
    }
  }
  return count
}

/** Counts words over a CM6-style `iter()` chunk cursor without joining chunks. */
export function countWords(doc: { iter(): { next(): { value: string; done: boolean } } }): number {
  // Simpler correct approach: count each chunk independently, then fix up
  // word boundaries that span chunk edges.
  let total = 0
  let tailOpen = false // previous chunk ended inside a non-CJK word
  const it = doc.iter()
  for (;;) {
    const chunk = it.next()
    if (chunk.done) break
    const text = chunk.value
    if (!text) continue
    const chunkCount = countWordsInString(text)
    const startsWithWordChar = !isSpace(text.charCodeAt(0)) && !isCjk(text.charCodeAt(0))
    total += chunkCount
    if (tailOpen && startsWithWordChar) total-- // word continues across the seam
    const lastCp = text.charCodeAt(text.length - 1)
    tailOpen = !isSpace(lastCp) && !isCjk(lastCp)
  }
  return total
}
