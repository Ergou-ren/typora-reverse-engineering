// Minimal JSONC: strips // line comments and block comments outside strings,
// plus trailing commas, then JSON.parse.

export function stripJsonc(text: string): string {
  let out = ''
  let i = 0
  let inString = false
  while (i < text.length) {
    const c = text[i]
    if (inString) {
      if (c === '\\') {
        out += c + (text[i + 1] ?? '')
        i += 2
        continue
      }
      out += c
      if (c === '"') inString = false
      i++
      continue
    }
    if (c === '"') {
      inString = true
      out += c
      i++
      continue
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    out += c
    i++
  }
  // second pass: drop trailing commas (string-aware; comments already gone)
  let result = ''
  inString = false
  for (i = 0; i < out.length; i++) {
    const c = out[i]
    if (inString) {
      result += c
      if (c === '\\') result += out[++i] ?? ''
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      inString = true
      result += c
      continue
    }
    if (c === ',') {
      let j = i + 1
      while (j < out.length && /\s/.test(out[j])) j++
      if (out[j] === '}' || out[j] === ']') continue
    }
    result += c
  }
  return result
}

export function parseJsonc(text: string): unknown {
  return JSON.parse(stripJsonc(text))
}
