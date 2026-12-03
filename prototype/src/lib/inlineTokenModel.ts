export type InlineUnitRole = 'content' | 'open' | 'close' | 'label' | 'destination' | 'syntax'

export interface InlineUnit {
  char: string
  visibleWhenCollapsed: boolean
  constructIds: string[]
  roles: InlineUnitRole[]
}

export interface InlineConstructInfo {
  id: string
  type: 'strong' | 'emphasis' | 'inlineCode' | 'link' | 'image' | 'strikethrough' | 'highlight' | 'escape'
  destination?: string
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

export function tokenizeInlineMarkdown(source: string, idPrefix = '', referenceDestinations: ReadonlyMap<string, string> = new Map()): InlineTokenization {
  const units: InlineUnit[] = []
  const constructs: InlineConstructInfo[] = []
  let nextConstructId = 1

  function createConstruct(type: InlineConstructInfo['type'], inheritedIds: string[], destination?: string) {
    const id = `${idPrefix}c${nextConstructId++}`
    constructs.push(destination === undefined ? { id, type } : { id, type, destination })
    return [...inheritedIds, id]
  }

  function pushSyntax(text: string, constructIds: string[], role: InlineUnitRole) {
    for (const char of text) units.push(makeUnit(char, false, constructIds, [role, 'syntax']))
  }

  function pushVisibleText(text: string, constructIds: string[], role: InlineUnitRole = 'content') {
    for (const char of text) units.push(makeUnit(char, true, constructIds, [role]))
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

  function parseRange(start: number, end: number, inheritedIds: string[]) {
    let index = start
    while (index < end) {
      if (source[index] === '\\' && index + 1 < end && /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/.test(source[index + 1])) {
        const ids = createConstruct('escape', inheritedIds)
        pushSyntax('\\', ids, 'syntax')
        pushVisibleText(source[index + 1], ids)
        index += 2
        continue
      }

      if (source.startsWith('~~', index)) {
        const close = findBefore(source, '~~', index + 2, end)
        if (close > index + 2) {
          const ids = createConstruct('strikethrough', inheritedIds)
          pushSyntax('~~', ids, 'open')
          parseRange(index + 2, close, ids)
          pushSyntax('~~', ids, 'close')
          index = close + 2
          continue
        }
      }

      if (source.startsWith('==', index)) {
        const close = findBefore(source, '==', index + 2, end)
        if (close > index + 2) {
          const ids = createConstruct('highlight', inheritedIds)
          pushSyntax('==', ids, 'open')
          parseRange(index + 2, close, ids)
          pushSyntax('==', ids, 'close')
          index = close + 2
          continue
        }
      }

      if (source.startsWith('**', index)) {
        const close = findBefore(source, '**', index + 2, end)
        if (close > index + 2) {
          const ids = createConstruct('strong', inheritedIds)
          pushSyntax('**', ids, 'open')
          parseRange(index + 2, close, ids)
          pushSyntax('**', ids, 'close')
          index = close + 2
          continue
        }
      }

      if (source[index] === '`') {
        const close = findBefore(source, '`', index + 1, end)
        if (close > index + 1) {
          const ids = createConstruct('inlineCode', inheritedIds)
          pushSyntax('`', ids, 'open')
          pushVisibleText(source.slice(index + 1, close), ids)
          pushSyntax('`', ids, 'close')
          index = close + 1
          continue
        }
      }

      if (source[index] === '*' && !source.startsWith('**', index) && (index === 0 || source[index - 1] !== '*')) {
        const close = findBefore(source, '*', index + 1, end)
        if (close > index + 1) {
          const ids = createConstruct('emphasis', inheritedIds)
          pushSyntax('*', ids, 'open')
          parseRange(index + 1, close, ids)
          pushSyntax('*', ids, 'close')
          index = close + 1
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
            pushSyntax('<', ids, 'open')
            pushVisibleText(label, ids)
            pushSyntax('>', ids, 'close')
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
              pushSyntax('[', ids, 'open')
              parseRange(index + 1, labelEnd, ids)
              pushSyntax('][', ids, 'syntax')
              if (explicitReference) pushSyntax(explicitReference, ids, 'destination')
              pushSyntax(']', ids, 'close')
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
            pushSyntax('[', ids, 'open')
            parseRange(index + 1, shortcutEnd, ids)
            pushSyntax(']', ids, 'close')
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
              pushSyntax('![', ids, 'open')
              parseRange(index + 2, referenceLabelEnd, ids)
              pushSyntax('][', ids, 'syntax')
              if (explicitReference) pushSyntax(explicitReference, ids, 'destination')
              pushSyntax(']', ids, 'close')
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
            pushSyntax('![', ids, 'open')
            parseRange(index + 2, shortcutEnd, ids)
            pushSyntax(']', ids, 'close')
            index = shortcutEnd + 1
            continue
          }
        }
      }

      if (source.startsWith('![', index)) {
        const labelEnd = findBefore(source, '](', index + 2, end)
        if (labelEnd > index + 2) {
          const destinationEnd = findBefore(source, ')', labelEnd + 2, end)
          if (destinationEnd > labelEnd + 2) {
            const destination = source.slice(labelEnd + 2, destinationEnd)
            if (!/\s/.test(destination)) {
              const ids = createConstruct('image', inheritedIds, destination)
              pushSyntax('![', ids, 'open')
              parseRange(index + 2, labelEnd, ids)
              pushSyntax('](', ids, 'syntax')
              pushSyntax(destination, ids, 'destination')
              pushSyntax(')', ids, 'close')
              index = destinationEnd + 1
              continue
            }
          }
        }
      }

      if (source[index] === '[') {
        const labelEnd = findBefore(source, '](', index + 1, end)
        if (labelEnd > index + 1) {
          const destinationEnd = findBefore(source, ')', labelEnd + 2, end)
          if (destinationEnd > labelEnd + 2) {
            const destination = source.slice(labelEnd + 2, destinationEnd)
            if (!/\s/.test(destination)) {
              const ids = createConstruct('link', inheritedIds, destination)
              pushSyntax('[', ids, 'open')
              parseRange(index + 1, labelEnd, ids)
              pushSyntax('](', ids, 'syntax')
              pushSyntax(destination, ids, 'destination')
              pushSyntax(')', ids, 'close')
              index = destinationEnd + 1
              continue
            }
          }
        }
      }

      units.push(makeUnit(source[index], true, inheritedIds, ['content']))
      index += 1
    }
  }

  parseRange(0, source.length, [])
  return { units, constructs }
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
