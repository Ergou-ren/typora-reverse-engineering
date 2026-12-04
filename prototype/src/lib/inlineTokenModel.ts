import { decodeHTMLStrict } from 'entities'

export type InlineUnitRole = 'content' | 'open' | 'close' | 'label' | 'destination' | 'syntax' | 'html-break' | 'html-break-end'

export interface InlineUnit {
  char: string
  visibleWhenCollapsed: boolean
  constructIds: string[]
  roles: InlineUnitRole[]
  ownerConstructId?: string
}

export interface InlineConstructInfo {
  id: string
  type: 'strong' | 'emphasis' | 'inlineCode' | 'mathInline' | 'link' | 'image' | 'strikethrough' | 'highlight' | 'underline' | 'footnoteReference' | 'emoji' | 'entity' | 'subscript' | 'superscript' | 'escape' | 'htmlBreak'
  destination?: string
  title?: string
  htmlOpaque?: boolean
}

const emojiGlyphs: Record<string, string> = {
  smile: '😄',
  joy: '😂',
  wink: '😉',
  heart: '❤️',
  thumbsup: '👍',
  '+1': '👍',
  tada: '🎉',
  fire: '🔥',
  check: '✅',
  warning: '⚠️',
}

export interface InlineTokenization {
  units: InlineUnit[]
  constructs: InlineConstructInfo[]
}

export interface InlineLogicalPosition {
  sourceOffset: number
  visualOffset: number
  activeConstructIds: string[]
  previousHidden: boolean
  nextHidden: boolean
}

function makeUnit(
  char: string,
  visibleWhenCollapsed: boolean,
  constructIds: string[],
  roles: InlineUnitRole[],
): InlineUnit {
  return { char, visibleWhenCollapsed, constructIds: [...constructIds], roles: [...roles] }
}

interface DelimiterRun {
  start: number
  length: number
  char: '*' | '_'
  canOpen: boolean
  canClose: boolean
  openRemaining: number
  closeRemaining: number
  closeConsumed: number
  removed: boolean
}

interface StrikethroughRun {
  start: number
  sourceStart: number
  length: number
  matched: boolean
}

function isUnicodeWhitespace(char: string | null) {
  return char !== null && /\s/.test(char)
}

function isUnicodePunctuation(char: string | null) {
  return char !== null && /\p{P}/u.test(char)
}

function isAlphaNumeric(char: string | null | undefined) {
  return char != null && /[\p{L}\p{N}]/u.test(char)
}

function delimiterRunPairValid(opener: DelimiterRun, closer: DelimiterRun) {
  return (!closer.canOpen && !opener.canClose)
    || closer.length % 3 === 0
    || (opener.length + closer.length) % 3 !== 0
}

function htmlOpaqueRanges(source: string) {
  const ranges: Array<{ start: number, end: number }> = []
  let index = 0
  while (index < source.length) {
    const commentStart = source.indexOf('<!--', index)
    if (commentStart === -1) break
    const commentEnd = source.indexOf('-->', commentStart + 4)
    const end = commentEnd === -1 ? source.length : commentEnd + 3
    ranges.push({ start: commentStart, end })
    index = Math.max(end, commentStart + 4)
  }

  index = 0
  while (index < source.length) {
    const tagStart = source.indexOf('<', index)
    if (tagStart === -1) break
    const next = source[tagStart + 1]
    if (!next || !/[A-Za-z!?/]/.test(next)) {
      index = tagStart + 1
      continue
    }
    let quote: string | null = null
    let cursor = tagStart + 1
    while (cursor < source.length) {
      const char = source[cursor]
      if (quote) {
        if (char === quote) quote = null
      } else if (char === '"' || char === "'") {
        quote = char
      } else if (char === '>') {
        break
      }
      cursor += 1
    }
    if (cursor < source.length) ranges.push({ start: tagStart, end: cursor + 1 })
    index = cursor < source.length ? cursor + 1 : source.length
  }
  return ranges
}

export function tokenizeInlineMarkdown(source: string, idPrefix = '', referenceDestinations: ReadonlyMap<string, string> = new Map()): InlineTokenization {
  const constructs: InlineConstructInfo[] = []
  let nextConstructId = 1

  function createConstruct(type: InlineConstructInfo['type'], inheritedIds: string[], destination?: string, htmlOpaque = false, title?: string) {
    const id = `${idPrefix}c${nextConstructId++}`
    const construct: InlineConstructInfo = destination === undefined ? { id, type } : { id, type, destination }
    if (htmlOpaque) construct.htmlOpaque = true
    if (title !== undefined) construct.title = title
    constructs.push(construct)
    return [...inheritedIds, id]
  }

  function unescapeInlineTitle(text: string) {
    return text.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1')
  }

  function pushSyntax(output: InlineUnit[], text: string, constructIds: string[], role: InlineUnitRole) {
    const ownerConstructId = constructIds[constructIds.length - 1]
    for (let index = 0; index < text.length; index += 1) {
      output.push({ ...makeUnit(text[index], false, constructIds, [role, 'syntax']), ownerConstructId })
    }
  }

  function pushVisibleText(output: InlineUnit[], text: string, constructIds: string[], role: InlineUnitRole = 'content') {
    for (let index = 0; index < text.length; index += 1) output.push(makeUnit(text[index], true, constructIds, [role]))
  }

  function isEscaped(position: number) {
    let backslashes = 0
    let index = position - 1
    while (index >= 0 && source[index] === '\\') {
      backslashes += 1
      index -= 1
    }
    return backslashes % 2 === 1
  }

  function findBefore(text: string, needle: string, start: number, end: number) {
    let found = text.indexOf(needle, start)
    while (found >= 0 && found < end) {
      if (!isEscaped(found)) return found
      found = text.indexOf(needle, found + 1)
    }
    return -1
  }

  function parseInlineDestination(position: number, end: number) {
    if (position >= end) return null

    let cursor = position
    let destination = ''
    if (source[cursor] === '<') {
      const angleClose = findBefore(source, '>', cursor + 1, end)
      if (angleClose <= cursor + 1) return null
      destination = source.slice(cursor + 1, angleClose)
      if (/\n/.test(destination)) return null
      cursor = angleClose + 1
    } else {
      const destinationStart = cursor
      let depth = 0
      while (cursor < end) {
        const char = source[cursor]
        if (char === '\\') {
          cursor += 2
          continue
        }
        if (/\s/.test(char)) {
          if (depth > 0) return null
          break
        }
        if (char === '(') depth += 1
        if (char === ')') {
          if (depth === 0) break
          depth -= 1
        }
        cursor += 1
      }
      destination = source.slice(destinationStart, cursor)
    }

    let sawWhitespace = false
    while (cursor < end && /\s/.test(source[cursor])) {
      sawWhitespace = true
      cursor += 1
    }
    if (source[cursor] === ')') {
      return { close: cursor, destination, raw: source.slice(position, cursor) }
    }
    if (!sawWhitespace) return null

    const opener = source[cursor]
    let title: string | undefined
    let titleClose = -1
    if (opener === '"' || opener === "'") {
      for (let index = cursor + 1; index < end; index += 1) {
        if (source[index] === '\\') {
          index += 1
          continue
        }
        if (source[index] === opener) {
          titleClose = index
          break
        }
      }
    } else if (opener === '(') {
      for (let index = cursor + 1; index < end; index += 1) {
        if (source[index] === '\\') {
          index += 1
          continue
        }
        if (source[index] === '(') return null
        if (source[index] === ')') {
          titleClose = index
          break
        }
      }
    }
    if (titleClose < 0) return null
    title = unescapeInlineTitle(source.slice(cursor + 1, titleClose))
    cursor = titleClose + 1
    while (cursor < end && /\s/.test(source[cursor])) cursor += 1
    if (source[cursor] !== ')') return null
    return { close: cursor, destination, raw: source.slice(position, cursor), title }
  }

  function parseImageDestinationParts(raw: string) {
    if (!raw.trim()) return null
    if (raw.startsWith('<')) {
      const close = raw.indexOf('>')
      if (close <= 1) return null
      const destination = raw.slice(1, close)
      if (/\n/.test(destination)) return null
      const rest = raw.slice(close + 1).trim()
      if (!rest) return { destination, title: undefined as string | undefined }
      const titleMatch = /^(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|\(((?:\\.|[^)])*)\))$/.exec(rest)
      if (!titleMatch) return null
      return { destination, title: unescapeInlineTitle(titleMatch[1] ?? titleMatch[2] ?? titleMatch[3] ?? '') }
    }

    let titleStart = -1
    for (let index = 0; index < raw.length; index += 1) {
      if (!/\s/.test(raw[index])) continue
      let next = index
      while (next < raw.length && /\s/.test(raw[next])) next += 1
      if (raw[next] === '"' || raw[next] === "'" || raw[next] === '(') {
        titleStart = index
        break
      }
    }
    const destination = (titleStart >= 0 ? raw.slice(0, titleStart) : raw).trim()
    if (!destination) return null
    let title: string | undefined
    if (titleStart >= 0) {
      const rawTitle = raw.slice(titleStart).trim()
      const inner = rawTitle.length >= 2 ? rawTitle.slice(1, -1) : ''
      title = unescapeInlineTitle(inner)
    }
    return { destination, title }
  }

  function parseImageInlineDestination(position: number, end: number) {
    let depth = 0
    let quote: string | null = null
    let inAngleDestination = false
    for (let index = position; index < end; index += 1) {
      const char = source[index]
      if (char === '\\') {
        index += 1
        continue
      }
      if (inAngleDestination) {
        if (char === '>') inAngleDestination = false
        continue
      }
      if (quote) {
        if (char === quote) quote = null
        continue
      }
      if (index === position && char === '<') {
        inAngleDestination = true
        continue
      }
      if ((char === '"' || char === "'") && (index === position || /\s/.test(source[index - 1]))) {
        quote = char
        continue
      }
      if (char === '(') depth += 1
      if (char !== ')') continue
      if (depth > 0) {
        depth -= 1
        continue
      }
      const raw = source.slice(position, index)
      const parts = parseImageDestinationParts(raw)
      if (!parts) return null
      return { close: index, destination: parts.destination, raw, title: parts.title }
    }
    return null
  }

  function processPairedRuns(output: InlineUnit[], runs: StrikethroughRun[], inheritedIds: string[], type: 'strikethrough' | 'subscript', length: number) {
    const unmatched: StrikethroughRun[] = []
    for (const closer of runs) {
      if (closer.matched || closer.length !== length) continue
      let opener: StrikethroughRun | null = null
      for (let index = unmatched.length - 1; index >= 0; index -= 1) {
        const candidate = unmatched[index]
        if (candidate.matched || candidate.length !== length) continue
        opener = candidate
        break
      }
      if (!opener) {
        unmatched.push(closer)
        continue
      }
      if (closer.start <= opener.start + opener.length) {
        unmatched.push(closer)
        continue
      }

      const ids = createConstruct(type, inheritedIds)
      const constructId = ids[ids.length - 1]
      for (let offset = 0; offset < length; offset += 1) {
        const openingPosition = opener.start + offset
        const closingPosition = closer.start + offset
        output[openingPosition].visibleWhenCollapsed = false
        output[openingPosition].constructIds = [...ids]
        output[openingPosition].roles = ['open', 'syntax']
        output[openingPosition].ownerConstructId = constructId
        output[closingPosition].visibleWhenCollapsed = false
        output[closingPosition].constructIds = [...ids]
        output[closingPosition].roles = ['close', 'syntax']
        output[closingPosition].ownerConstructId = constructId
      }
      for (let position = opener.start + opener.length; position < closer.start; position += 1) {
        if (!output[position].constructIds.includes(constructId)) output[position].constructIds.push(constructId)
      }
      opener.matched = true
      closer.matched = true
    }
  }

  function processSubscriptRuns(output: InlineUnit[], runs: StrikethroughRun[], inheritedIds: string[]) {
    for (let closerIndex = 0; closerIndex < runs.length; closerIndex += 1) {
      const closer = runs[closerIndex]
      if (closer.matched || closer.length !== 1) continue
      let opener: StrikethroughRun | null = null
      for (let openerIndex = closerIndex - 1; openerIndex >= 0; openerIndex -= 1) {
        const candidate = runs[openerIndex]
        if (!candidate.matched && candidate.length === 1) {
          opener = candidate
          break
        }
      }
      if (!opener || closer.start <= opener.start + 1) continue

      let whitespaceInContent = false
      for (let position = opener.start + 1; position < closer.start; position += 1) {
        if (/\s/.test(output[position].char)) whitespaceInContent = true
      }
      const beforeOpener = opener.sourceStart > 0 ? source[opener.sourceStart - 1] : null
      const afterCloser = closer.sourceStart + 1 < source.length ? source[closer.sourceStart + 1] : null
      if (whitespaceInContent || (!isAlphaNumeric(beforeOpener) && !isAlphaNumeric(afterCloser))) continue

      const ids = createConstruct('subscript', inheritedIds)
      const constructId = ids[ids.length - 1]
      output[opener.start].visibleWhenCollapsed = false
      output[opener.start].constructIds = [...ids]
      output[opener.start].roles = ['open', 'syntax']
      output[opener.start].ownerConstructId = constructId
      output[closer.start].visibleWhenCollapsed = false
      output[closer.start].constructIds = [...ids]
      output[closer.start].roles = ['close', 'syntax']
      output[closer.start].ownerConstructId = constructId
      for (let position = opener.start + 1; position < closer.start; position += 1) {
        if (!output[position].constructIds.includes(constructId)) output[position].constructIds.push(constructId)
      }
      opener.matched = true
      closer.matched = true
    }
  }

  function processSuperscript(output: InlineUnit[], markers: number[], inheritedIds: string[]) {
    let opener: number | null = null
    for (const closer of markers) {
      if (opener === null) {
        opener = closer
        continue
      }
      if (closer <= opener + 1) {
        opener = closer
        continue
      }
      const ids = createConstruct('superscript', inheritedIds)
      const constructId = ids[ids.length - 1]
      output[opener].visibleWhenCollapsed = false
      output[opener].constructIds = [...ids]
      output[opener].roles = ['open', 'syntax']
      output[opener].ownerConstructId = constructId
      output[closer].visibleWhenCollapsed = false
      output[closer].constructIds = [...ids]
      output[closer].roles = ['close', 'syntax']
      output[closer].ownerConstructId = constructId
      for (let position = opener + 1; position < closer; position += 1) {
        if (!output[position].constructIds.includes(constructId)) output[position].constructIds.push(constructId)
      }
      opener = null
    }
  }

  function processEmphasis(output: InlineUnit[], runs: DelimiterRun[], inheritedIds: string[]) {
    for (let closerIndex = 0; closerIndex < runs.length; closerIndex += 1) {
      const closer = runs[closerIndex]
      if (!closer.canClose || closer.removed) continue

      while (closer.closeRemaining > 0) {
        let opener: DelimiterRun | null = null
        for (let openerIndex = closerIndex - 1; openerIndex >= 0; openerIndex -= 1) {
          const candidate = runs[openerIndex]
          if (candidate.char !== closer.char || !candidate.canOpen || !candidate.openRemaining || candidate.removed) continue
          if (!delimiterRunPairValid(candidate, closer)) continue
          opener = candidate
          break
        }
        if (!opener) break

        const use = opener.openRemaining >= 2 && closer.closeRemaining >= 2 ? 2 : 1
        const ids = createConstruct(use === 2 ? 'strong' : 'emphasis', inheritedIds)
        const constructId = ids[ids.length - 1]
        const openingPositions = Array.from(
          { length: use },
          (_, offset) => opener.start + opener.openRemaining - use + offset,
        )
        const closingPositions = Array.from(
          { length: use },
          (_, offset) => closer.start + closer.closeConsumed + offset,
        )

        for (const position of openingPositions) {
          output[position].visibleWhenCollapsed = false
          output[position].constructIds = [...ids]
          output[position].roles = ['open', 'syntax']
          output[position].ownerConstructId = constructId
        }
        for (const position of closingPositions) {
          output[position].visibleWhenCollapsed = false
          output[position].constructIds = [...ids]
          output[position].roles = ['close', 'syntax']
          output[position].ownerConstructId = constructId
        }

        const contentStart = openingPositions[openingPositions.length - 1] + 1
        const contentEnd = closingPositions[0] - 1
        for (let position = contentStart; position <= contentEnd; position += 1) {
          if (!output[position].constructIds.includes(constructId)) output[position].constructIds.push(constructId)
        }

        for (const inner of runs) {
          if (inner.start > opener.start && inner.start < closer.start) {
            inner.removed = true
            inner.openRemaining = 0
            inner.closeRemaining = 0
          }
        }
        opener.openRemaining -= use
        closer.closeRemaining -= use
        closer.closeConsumed += use
      }
    }
    return output
  }

  function parseRange(start: number, end: number, inheritedIds: string[]): InlineUnit[] {
    const output: InlineUnit[] = []
    const delimiterRuns: DelimiterRun[] = []
    const strikethroughRuns: StrikethroughRun[] = []
    const superscriptMarkers: number[] = []
    let index = start

    while (index < end) {
      if (source[index] === '\\' && index + 1 < end && /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/.test(source[index + 1])) {
        const ids = createConstruct('escape', inheritedIds)
        pushSyntax(output, '\\', ids, 'syntax')
        pushVisibleText(output, source[index + 1], ids)
        index += 2
        continue
      }

      if (source[index] === ':') {
        const close = findBefore(source, ':', index + 1, end)
        if (close > index + 1) {
          const label = source.slice(index + 1, close)
          if (/^[a-z0-9_+-]+$/.test(label) && emojiGlyphs[label]) {
            const ids = createConstruct('emoji', inheritedIds, label)
            pushSyntax(output, ':', ids, 'open')
            pushVisibleText(output, label, ids)
            pushSyntax(output, ':', ids, 'close')
            index = close + 1
            continue
          }
        }
      }

      if (source[index] === '&') {
        const close = findBefore(source, ';', index + 1, Math.min(end, index + 40))
        if (close > index + 1) {
          const rawEntity = source.slice(index, close + 1)
          const decoded = decodeHTMLStrict(rawEntity)
          if (decoded !== rawEntity) {
            const ids = createConstruct('entity', inheritedIds, decoded)
            pushSyntax(output, '&', ids, 'open')
            pushVisibleText(output, source.slice(index + 1, close), ids)
            pushSyntax(output, ';', ids, 'close')
            index = close + 1
            continue
          }
        }
      }

      if (source.startsWith('<u>', index)) {
        const close = findBefore(source, '</u>', index + 3, end)
        if (close > index + 3) {
          const ids = createConstruct('underline', inheritedIds)
          pushSyntax(output, '<u>', ids, 'open')
          output.push(...parseRange(index + 3, close, ids))
          pushSyntax(output, '</u>', ids, 'close')
          index = close + 4
          continue
        }
      }

      if (source.startsWith('==', index)) {
        const close = findBefore(source, '==', index + 2, end)
        if (close > index + 2) {
          const ids = createConstruct('highlight', inheritedIds)
          pushSyntax(output, '==', ids, 'open')
          output.push(...parseRange(index + 2, close, ids))
          pushSyntax(output, '==', ids, 'close')
          index = close + 2
          continue
        }
      }

      if (source[index] === '`') {
        let openingEnd = index + 1
        while (openingEnd < end && source[openingEnd] === '`') openingEnd += 1
        const fenceLength = openingEnd - index
        let closingStart = -1
        let scan = openingEnd
        while (scan < end) {
          if (source[scan] !== '`') {
            scan += 1
            continue
          }
          let runEnd = scan + 1
          while (runEnd < end && source[runEnd] === '`') runEnd += 1
          if (runEnd - scan === fenceLength && !isEscaped(scan)) {
            closingStart = scan
            break
          }
          scan = runEnd
        }

        if (closingStart > openingEnd) {
          const rawContent = source.slice(openingEnd, closingStart)
          const stripBoundarySpace = rawContent.length > 1
            && rawContent.startsWith(' ')
            && rawContent.endsWith(' ')
            && /[^ ]/.test(rawContent)
          const visibleContent = stripBoundarySpace ? rawContent.slice(1, -1) : rawContent
          const ids = createConstruct('inlineCode', inheritedIds)
          const fence = source.slice(index, openingEnd)
          pushSyntax(output, fence, ids, 'open')
          if (stripBoundarySpace) pushSyntax(output, ' ', ids, 'content')
          pushVisibleText(output, visibleContent, ids)
          if (stripBoundarySpace) pushSyntax(output, ' ', ids, 'content')
          pushSyntax(output, fence, ids, 'close')
          index = closingStart + fenceLength
          continue
        }
      }

      if (source[index] === '$') {
        let openingEnd = index + 1
        while (openingEnd < end && source[openingEnd] === '$') openingEnd += 1
        const fenceLength = openingEnd - index
        const afterOpening = openingEnd < end ? source[openingEnd] : null
        const canOpen = fenceLength <= 2 && afterOpening !== null && !isUnicodeWhitespace(afterOpening)
        if (canOpen) {
          let closingStart = -1
          let scan = openingEnd
          while (scan < end) {
            if (source[scan] !== '$') {
              scan += 1
              continue
            }
            let runEnd = scan + 1
            while (runEnd < end && source[runEnd] === '$') runEnd += 1
            const beforeClosing = scan > openingEnd ? source[scan - 1] : null
            const afterClosing = runEnd < end ? source[runEnd] : null
            const validClosing = runEnd - scan === fenceLength
              && !isEscaped(scan)
              && beforeClosing !== null
              && !isUnicodeWhitespace(beforeClosing)
              && !(fenceLength === 1 && afterClosing !== null && /[0-9]/.test(afterClosing))
            if (validClosing) {
              closingStart = scan
              break
            }
            scan = runEnd
          }

          if (closingStart > openingEnd) {
            const ids = createConstruct('mathInline', inheritedIds)
            const fence = source.slice(index, openingEnd)
            pushSyntax(output, fence, ids, 'open')
            pushVisibleText(output, source.slice(openingEnd, closingStart), ids)
            pushSyntax(output, fence, ids, 'close')
            index = closingStart + fenceLength
            continue
          }
        }
      }

      if ((source.startsWith('https://', index) || source.startsWith('http://', index)) && (index === start || /[\s([{<"'']/.test(source[index - 1]))) {
        let urlEnd = index
        while (urlEnd < end && !/\s/.test(source[urlEnd])) urlEnd += 1
        while (urlEnd > index && /[.,;:!?]/.test(source[urlEnd - 1])) urlEnd -= 1
        if (urlEnd > index + 'https://'.length) {
          const url = source.slice(index, urlEnd)
          const ids = createConstruct('link', inheritedIds, url, true)
          pushVisibleText(output, url, ids)
          index = urlEnd
          continue
        }
      }

      if (source[index] === '<') {
        const close = findBefore(source, '>', index + 1, end)
        if (close > index + 1) {
          const label = source.slice(index + 1, close)
          const isUri = /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*$/.test(label)
          const isEmail = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(label)
          if (isUri || isEmail) {
            const destination = isEmail ? `mailto:${label}` : label
            const ids = createConstruct('link', inheritedIds, destination)
            pushSyntax(output, '<', ids, 'open')
            pushVisibleText(output, label, ids)
            pushSyntax(output, '>', ids, 'close')
            index = close + 1
            continue
          }
        }
      }

      if (source.startsWith('[^', index)) {
        const close = findBefore(source, ']', index + 2, end)
        if (close > index + 2) {
          const label = source.slice(index + 2, close)
          if (!/[\[\]\n]/.test(label)) {
            const ids = createConstruct('footnoteReference', inheritedIds, label.trim().replace(/\s+/g, ' '))
            pushSyntax(output, '[^', ids, 'open')
            pushVisibleText(output, label, ids)
            pushSyntax(output, ']', ids, 'close')
            index = close + 1
            continue
          }
        }
      }

      if (source[index] === '[') {
        const labelEnd = findBefore(source, '][', index + 1, end)
        if (labelEnd > index + 1) {
          const referenceEnd = findBefore(source, ']', labelEnd + 2, end)
          if (referenceEnd >= labelEnd + 2) {
            const explicitReference = source.slice(labelEnd + 2, referenceEnd)
            const reference = explicitReference || source.slice(index + 1, labelEnd)
            const normalized = reference.trim().replace(/\s+/g, ' ').toLowerCase()
            const destination = referenceDestinations.get(normalized)
            if (destination) {
              const ids = createConstruct('link', inheritedIds, destination)
              pushSyntax(output, '[', ids, 'open')
              output.push(...parseRange(index + 1, labelEnd, ids))
              pushSyntax(output, '][', ids, 'syntax')
              if (explicitReference) pushSyntax(output, explicitReference, ids, 'destination')
              pushSyntax(output, ']', ids, 'close')
              index = referenceEnd + 1
              continue
            }
          }
        }

        const shortcutEnd = findBefore(source, ']', index + 1, end)
        if (shortcutEnd > index + 1 && source[shortcutEnd + 1] !== '(' && source[shortcutEnd + 1] !== '[') {
          const reference = source.slice(index + 1, shortcutEnd)
          const normalized = reference.trim().replace(/\s+/g, ' ').toLowerCase()
          const destination = referenceDestinations.get(normalized)
          if (destination) {
            const ids = createConstruct('link', inheritedIds, destination)
            pushSyntax(output, '[', ids, 'open')
            output.push(...parseRange(index + 1, shortcutEnd, ids))
            pushSyntax(output, ']', ids, 'close')
            index = shortcutEnd + 1
            continue
          }
        }
      }

      if (source.startsWith('![', index)) {
        const referenceLabelEnd = findBefore(source, '][', index + 2, end)
        if (referenceLabelEnd > index + 2) {
          const referenceEnd = findBefore(source, ']', referenceLabelEnd + 2, end)
          if (referenceEnd >= referenceLabelEnd + 2) {
            const explicitReference = source.slice(referenceLabelEnd + 2, referenceEnd)
            const reference = explicitReference || source.slice(index + 2, referenceLabelEnd)
            const normalized = reference.trim().replace(/\s+/g, ' ').toLowerCase()
            const destination = referenceDestinations.get(normalized)
            if (destination) {
              const ids = createConstruct('image', inheritedIds, destination)
              pushSyntax(output, '![', ids, 'open')
              output.push(...parseRange(index + 2, referenceLabelEnd, ids))
              pushSyntax(output, '][', ids, 'syntax')
              if (explicitReference) pushSyntax(output, explicitReference, ids, 'destination')
              pushSyntax(output, ']', ids, 'close')
              index = referenceEnd + 1
              continue
            }
          }
        }

        const shortcutEnd = findBefore(source, ']', index + 2, end)
        if (shortcutEnd > index + 2 && source[shortcutEnd + 1] !== '(' && source[shortcutEnd + 1] !== '[') {
          const reference = source.slice(index + 2, shortcutEnd)
          const normalized = reference.trim().replace(/\s+/g, ' ').toLowerCase()
          const destination = referenceDestinations.get(normalized)
          if (destination) {
            const ids = createConstruct('image', inheritedIds, destination)
            pushSyntax(output, '![', ids, 'open')
            output.push(...parseRange(index + 2, shortcutEnd, ids))
            pushSyntax(output, ']', ids, 'close')
            index = shortcutEnd + 1
            continue
          }
        }
      }

      if (source.startsWith('![', index)) {
        const labelEnd = findBefore(source, '](', index + 2, end)
        if (labelEnd > index + 2) {
          const parsedDestination = parseImageInlineDestination(labelEnd + 2, end)
          if (parsedDestination) {
            const ids = createConstruct('image', inheritedIds, parsedDestination.destination, false, parsedDestination.title)
            pushSyntax(output, '![', ids, 'open')
            output.push(...parseRange(index + 2, labelEnd, ids))
            pushSyntax(output, '](', ids, 'syntax')
            pushSyntax(output, parsedDestination.raw, ids, 'destination')
            pushSyntax(output, ')', ids, 'close')
            index = parsedDestination.close + 1
            continue
          }
        }
      }

      if (source[index] === '[') {
        const labelEnd = findBefore(source, '](', index + 1, end)
        if (labelEnd > index + 1) {
          const parsedDestination = parseInlineDestination(labelEnd + 2, end)
          if (parsedDestination) {
            const ids = createConstruct('link', inheritedIds, parsedDestination.destination, false, parsedDestination.title)
            pushSyntax(output, '[', ids, 'open')
            output.push(...parseRange(index + 1, labelEnd, ids))
            pushSyntax(output, '](', ids, 'syntax')
            pushSyntax(output, parsedDestination.raw, ids, 'destination')
            pushSyntax(output, ')', ids, 'close')
            index = parsedDestination.close + 1
            continue
          }
        }
      }

      if (source[index] === '^') {
        superscriptMarkers.push(output.length)
        output.push(makeUnit('^', true, inheritedIds, ['content']))
        index += 1
        continue
      }

      if (source[index] === '~') {
        let runEnd = index + 1
        while (runEnd < end && source[runEnd] === '~') runEnd += 1
        const length = runEnd - index
        strikethroughRuns.push({ start: output.length, sourceStart: index, length, matched: false })
        for (let offset = 0; offset < length; offset += 1) {
          output.push(makeUnit('~', true, inheritedIds, ['content']))
        }
        index = runEnd
        continue
      }

      if (source[index] === '*' || source[index] === '_') {
        const char = source[index] as '*' | '_'
        let runEnd = index + 1
        while (runEnd < end && source[runEnd] === char) runEnd += 1
        const before = index > start ? source[index - 1] : null
        const after = runEnd < end ? source[runEnd] : null
        const beforeWhitespace = before === null || isUnicodeWhitespace(before)
        const afterWhitespace = after === null || isUnicodeWhitespace(after)
        const beforePunctuation = isUnicodePunctuation(before)
        const afterPunctuation = isUnicodePunctuation(after)
        const leftFlanking = !afterWhitespace && (!afterPunctuation || beforeWhitespace || beforePunctuation)
        const rightFlanking = !beforeWhitespace && (!beforePunctuation || afterWhitespace || afterPunctuation)
        const canOpen = char === '*'
          ? leftFlanking
          : leftFlanking && (!rightFlanking || beforePunctuation)
        const canClose = char === '*'
          ? rightFlanking
          : rightFlanking && (!leftFlanking || afterPunctuation)
        const length = runEnd - index
        delimiterRuns.push({
          start: output.length,
          length,
          char,
          canOpen,
          canClose,
          openRemaining: length,
          closeRemaining: length,
          closeConsumed: 0,
          removed: false,
        })
        for (let offset = 0; offset < length; offset += 1) {
          output.push(makeUnit(char, true, inheritedIds, ['content']))
        }
        index = runEnd
        continue
      }

      output.push(makeUnit(source[index], true, inheritedIds, ['content']))
      index += 1
    }

    processEmphasis(output, delimiterRuns, inheritedIds)
    processSubscriptRuns(output, strikethroughRuns, inheritedIds)
    processPairedRuns(output, strikethroughRuns, inheritedIds, 'strikethrough', 2)
    processPairedRuns(output, strikethroughRuns, inheritedIds, 'strikethrough', 1)
    processSuperscript(output, superscriptMarkers, inheritedIds)
    return output
  }

  const parsedUnits = parseRange(0, source.length, [])
  const constructTypes = new Map(constructs.map((construct) => [construct.id, construct.type]))
  const htmlBreakPattern = /<br[ \t]*\/?>/gi
  const opaqueHtmlBreakConstructs = new Set(['inlineCode', 'mathInline', 'image', 'footnoteReference'])
  const hasOpaqueConstruct = (position: number) => Boolean(parsedUnits[position]?.constructIds.some((id) => opaqueHtmlBreakConstructs.has(constructTypes.get(id) ?? '') || constructs.find((construct) => construct.id === id)?.htmlOpaque))
  const opaqueHtmlRanges = htmlOpaqueRanges(source).filter((range) => !hasOpaqueConstruct(range.start))
  for (const match of source.matchAll(htmlBreakPattern)) {
    const start = match.index ?? 0
    const text = match[0]
    if (isEscaped(start)) continue
    if (opaqueHtmlRanges.some((range) => start > range.start && start < range.end)) continue
    const rangeUnits = parsedUnits.slice(start, start + text.length)
    if (rangeUnits.length !== text.length || rangeUnits.some((unit) => !unit.visibleWhenCollapsed)) continue
    if (rangeUnits.some((unit) => unit.constructIds.some((id) => opaqueHtmlBreakConstructs.has(constructTypes.get(id) ?? '') || constructs.find((construct) => construct.id === id)?.htmlOpaque))) continue
    const ids = createConstruct('htmlBreak', [])
    rangeUnits.forEach((unit, index) => {
      unit.visibleWhenCollapsed = false
      unit.constructIds.push(...ids)
      unit.roles = index === rangeUnits.length - 1
        ? ['syntax', 'html-break', 'html-break-end']
        : ['syntax', 'html-break']
    })
  }
  const orderedIds: string[] = []
  for (const unit of parsedUnits) {
    for (const id of unit.constructIds) {
      if (!orderedIds.includes(id)) orderedIds.push(id)
    }
  }

  const spans = new Map<string, { start: number, end: number }>()
  parsedUnits.forEach((unit, index) => {
    for (const id of unit.constructIds) {
      const span = spans.get(id)
      if (span) {
        span.start = Math.min(span.start, index)
        span.end = Math.max(span.end, index)
      } else {
        spans.set(id, { start: index, end: index })
      }
    }
  })
  const compareNestedIds = (left: string, right: string) => {
    const leftSpan = spans.get(left)
    const rightSpan = spans.get(right)
    if (!leftSpan || !rightSpan) return 0
    if (leftSpan.start !== rightSpan.start) return leftSpan.start - rightSpan.start
    if (leftSpan.end !== rightSpan.end) return rightSpan.end - leftSpan.end
    return 0
  }
  const nestedUnits = parsedUnits.map((unit) => ({
    ...unit,
    constructIds: [...unit.constructIds].sort(compareNestedIds),
  }))

  const idMap = new Map(orderedIds.map((id, index) => [id, `${idPrefix}c${index + 1}`]))
  const units = nestedUnits.map((unit) => ({
    ...unit,
    constructIds: unit.constructIds.map((id) => idMap.get(id) ?? id),
    ownerConstructId: unit.ownerConstructId ? idMap.get(unit.ownerConstructId) ?? unit.ownerConstructId : undefined,
  }))
  const remappedConstructs = orderedIds.flatMap((orderedId) => {
    const construct = constructs.find((candidate) => candidate.id === orderedId)
    return construct ? [{ ...construct, id: idMap.get(orderedId) ?? orderedId }] : []
  })
  return { units, constructs: remappedConstructs }
}

export class InlineTokenModel {
  readonly sourceText: string
  readonly visibleText: string
  readonly units: InlineUnit[]
  readonly constructs: InlineConstructInfo[]

  constructor(source: string, idPrefix = '', referenceDestinations?: ReadonlyMap<string, string>) {
    const tokenized = tokenizeInlineMarkdown(source, idPrefix, referenceDestinations)
    this.units = tokenized.units
    this.constructs = tokenized.constructs
    this.sourceText = this.units.map((unit) => unit.char).join('')
    this.visibleText = this.units
      .filter((unit) => unit.visibleWhenCollapsed)
      .map((unit) => unit.char)
      .join('')
  }

  visualOffsetAt(sourceOffset: number) {
    const clamped = Math.max(0, Math.min(sourceOffset, this.units.length))
    let visualOffset = 0
    for (let index = 0; index < clamped; index += 1) {
      if (this.units[index].visibleWhenCollapsed) visualOffset += 1
    }
    return visualOffset
  }

  activeConstructsAt(sourceOffset: number) {
    const clamped = Math.max(0, Math.min(sourceOffset, this.units.length))
    const ids = new Set<string>()
    if (clamped > 0) this.units[clamped - 1].constructIds.forEach((id) => ids.add(id))
    if (clamped < this.units.length) this.units[clamped].constructIds.forEach((id) => ids.add(id))
    return [...ids]
  }

  positionAt(sourceOffset: number): InlineLogicalPosition {
    const clamped = Math.max(0, Math.min(sourceOffset, this.units.length))
    return {
      sourceOffset: clamped,
      visualOffset: this.visualOffsetAt(clamped),
      activeConstructIds: this.activeConstructsAt(clamped),
      previousHidden: clamped > 0 ? !this.units[clamped - 1].visibleWhenCollapsed : false,
      nextHidden: clamped < this.units.length ? !this.units[clamped].visibleWhenCollapsed : false,
    }
  }

  logicalPositionsForVisualOffset(visualOffset: number) {
    const positions: InlineLogicalPosition[] = []
    for (let sourceOffset = 0; sourceOffset <= this.units.length; sourceOffset += 1) {
      const position = this.positionAt(sourceOffset)
      if (position.visualOffset === visualOffset) positions.push(position)
    }
    return positions
  }

  moveRight(sourceOffset: number, count = 1) {
    return Math.max(0, Math.min(this.units.length, sourceOffset + count))
  }

  moveLeft(sourceOffset: number, count = 1) {
    return Math.max(0, Math.min(this.units.length, sourceOffset - count))
  }

  renderCollapsed() {
    return this.visibleText
  }

  renderExpanded(constructIds: Iterable<string>) {
    const expanded = new Set(constructIds)
    return this.units
      .filter((unit) =>
        unit.visibleWhenCollapsed || unit.constructIds.some((id) => expanded.has(id)),
      )
      .map((unit) => unit.char)
      .join('')
  }

  serializeSource() {
    return this.sourceText
  }
}
