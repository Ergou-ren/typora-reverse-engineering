import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { Root, RootContent } from 'mdast'

export interface SourceBlock {
  node: RootContent
  hash: string
  start: number
  end: number
  source: string
}

export interface PreservationStats {
  originalBlocks: number
  serializedBlocks: number
  reusedBlocks: number
  reserializedBlocks: number
  exact: boolean
}

export interface PreservationResult {
  markdown: string
  stats: PreservationStats
}

const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (!value || typeof value !== 'object') return value

  const input = value as Record<string, unknown>
  const output: Record<string, unknown> = {}
  for (const key of Object.keys(input).sort()) {
    if (key === 'position') continue
    const child = canonicalize(input[key])
    if (child !== undefined) output[key] = child
  }
  return output
}

function semanticHash(node: RootContent) {
  return JSON.stringify(canonicalize(node))
}

export function parseSourceBlocks(markdown: string): SourceBlock[] {
  const tree = parser.parse(markdown) as Root

  return tree.children.map((node) => {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) {
      throw new Error(`Markdown node ${node.type} is missing source offsets`)
    }

    return {
      node,
      hash: semanticHash(node),
      start,
      end,
      source: markdown.slice(start, end),
    }
  })
}

function sameSemanticSequence(left: SourceBlock[], right: SourceBlock[]) {
  return (
    left.length === right.length &&
    left.every((block, index) => block.hash === right[index]?.hash)
  )
}

export function alignSemantically(
  original: SourceBlock[],
  serialized: SourceBlock[],
): Map<number, number> {
  const rows = original.length + 1
  const columns = serialized.length + 1
  const table: number[][] = Array.from({ length: rows }, () =>
    Array<number>(columns).fill(0),
  )

  for (let originalIndex = original.length - 1; originalIndex >= 0; originalIndex -= 1) {
    for (let serializedIndex = serialized.length - 1; serializedIndex >= 0; serializedIndex -= 1) {
      if (original[originalIndex].hash === serialized[serializedIndex].hash) {
        table[originalIndex][serializedIndex] =
          table[originalIndex + 1][serializedIndex + 1] + 1
      } else {
        table[originalIndex][serializedIndex] = Math.max(
          table[originalIndex + 1][serializedIndex],
          table[originalIndex][serializedIndex + 1],
        )
      }
    }
  }

  const matches = new Map<number, number>()
  let originalIndex = 0
  let serializedIndex = 0

  while (originalIndex < original.length && serializedIndex < serialized.length) {
    if (original[originalIndex].hash === serialized[serializedIndex].hash) {
      matches.set(serializedIndex, originalIndex)
      originalIndex += 1
      serializedIndex += 1
    } else if (
      table[originalIndex + 1][serializedIndex] >=
      table[originalIndex][serializedIndex + 1]
    ) {
      originalIndex += 1
    } else {
      serializedIndex += 1
    }
  }

  return matches
}

function serializedGaps(markdown: string, blocks: SourceBlock[]) {
  if (!blocks.length) {
    return { leading: markdown, between: [] as string[], trailing: '' }
  }

  const leading = markdown.slice(0, blocks[0].start)
  const between = blocks.slice(0, -1).map((block, index) =>
    markdown.slice(block.end, blocks[index + 1].start),
  )
  const trailing = markdown.slice(blocks[blocks.length - 1].end)
  return { leading, between, trailing }
}

/**
 * Merge serializer output with the previous source text.
 *
 * Top-level blocks whose mdast semantics are unchanged reuse their original
 * source slice. Semantically changed or new blocks use the serializer's text.
 * If the complete top-level semantic sequence is unchanged, the original file
 * is returned byte-for-byte.
 *
 * Formatting-only commands are intentionally out of scope for this first
 * adapter: they must eventually be represented as explicit canonical commands
 * because semantic equality alone cannot distinguish untouched source from an
 * intentional reformat operation.
 */
export function preserveMarkdownSource(
  originalMarkdown: string,
  serializedMarkdown: string,
): PreservationResult {
  if (originalMarkdown === serializedMarkdown) {
    const originalBlocks = parseSourceBlocks(originalMarkdown)
    return {
      markdown: originalMarkdown,
      stats: {
        originalBlocks: originalBlocks.length,
        serializedBlocks: originalBlocks.length,
        reusedBlocks: originalBlocks.length,
        reserializedBlocks: 0,
        exact: true,
      },
    }
  }

  const originalBlocks = parseSourceBlocks(originalMarkdown)
  const serializedBlocks = parseSourceBlocks(serializedMarkdown)

  if (sameSemanticSequence(originalBlocks, serializedBlocks)) {
    return {
      markdown: originalMarkdown,
      stats: {
        originalBlocks: originalBlocks.length,
        serializedBlocks: serializedBlocks.length,
        reusedBlocks: originalBlocks.length,
        reserializedBlocks: 0,
        exact: true,
      },
    }
  }

  const matches = alignSemantically(originalBlocks, serializedBlocks)
  const gaps = serializedGaps(serializedMarkdown, serializedBlocks)
  let reusedBlocks = 0

  if (!serializedBlocks.length) {
    return {
      markdown: serializedMarkdown,
      stats: {
        originalBlocks: originalBlocks.length,
        serializedBlocks: 0,
        reusedBlocks: 0,
        reserializedBlocks: 0,
        exact: false,
      },
    }
  }

  let output = gaps.leading
  serializedBlocks.forEach((block, index) => {
    const originalIndex = matches.get(index)
    if (originalIndex !== undefined) {
      output += originalBlocks[originalIndex].source
      reusedBlocks += 1
    } else {
      output += block.source
    }

    if (index < serializedBlocks.length - 1) output += gaps.between[index]
  })
  output += gaps.trailing

  return {
    markdown: output,
    stats: {
      originalBlocks: originalBlocks.length,
      serializedBlocks: serializedBlocks.length,
      reusedBlocks,
      reserializedBlocks: serializedBlocks.length - reusedBlocks,
      exact: false,
    },
  }
}
