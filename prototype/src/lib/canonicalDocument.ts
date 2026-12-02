import type { Node as ProseMirrorNode } from '@milkdown/prose/model'
import {
  parseSourceBlocks,
  preserveMarkdownSource,
  type PreservationResult,
  type SourceBlock,
} from './sourcePreservation'

export interface CanonicalRebaseResult {
  valid: boolean
  blockCount: number
  sourceBlockCount: number
  serializedBlockCount: number
}

export interface CanonicalSerializationResult extends PreservationResult {
  mode: 'identity' | 'semantic-fallback'
  cleanBlocks: number
  dirtyBlocks: number
  identityBlocks: number
}

interface CanonicalBlockState {
  id: string
  clean: boolean
  sourceText?: string
}

function topLevelChildren(doc: ProseMirrorNode) {
  const children: ProseMirrorNode[] = []
  for (let index = 0; index < doc.childCount; index += 1) {
    children.push(doc.child(index))
  }

  const last = children.at(-1)
  if (last?.type.name === 'paragraph' && last.content.size === 0) {
    children.pop()
  }
  return children
}

function sameSemanticSequence(left: SourceBlock[], right: SourceBlock[]) {
  return (
    left.length === right.length &&
    left.every((block, index) => block.hash === right[index]?.hash)
  )
}

function blockGaps(markdown: string, blocks: SourceBlock[]) {
  if (!blocks.length) {
    return { leading: markdown, between: [] as string[], trailing: '' }
  }

  return {
    leading: markdown.slice(0, blocks[0].start),
    between: blocks.slice(0, -1).map((block, index) =>
      markdown.slice(block.end, blocks[index + 1].start),
    ),
    trailing: markdown.slice(blocks[blocks.length - 1].end),
  }
}

/**
 * Transaction-aware canonical block tracker.
 *
 * ProseMirror keeps unchanged branches object-identical across most document
 * transactions. The tracker uses that property as a conservative stable
 * identity mechanism: a top-level node whose object identity survives is the
 * same clean block; a newly created top-level object is dirty until it has
 * been serialized once.
 *
 * This is intentionally conservative. If the mapping cannot be validated, the
 * caller receives the older semantic/LCS preservation result instead of a
 * potentially incorrect source splice.
 */
export class CanonicalDocumentStore {
  private nodeIds = new WeakMap<ProseMirrorNode, string>()
  private blocks = new Map<string, CanonicalBlockState>()
  private nextId = 1
  private mappingValid = false
  private sourceBase: string
  private serializedOrder: string[] = []

  constructor(initialSource = '') {
    this.sourceBase = initialSource
  }

  reset(sourceMarkdown: string) {
    this.nodeIds = new WeakMap()
    this.blocks = new Map()
    this.nextId = 1
    this.mappingValid = false
    this.sourceBase = sourceMarkdown
    this.serializedOrder = []
  }

  setSourceBase(sourceMarkdown: string) {
    this.sourceBase = sourceMarkdown
  }

  getSourceBase() {
    return this.sourceBase
  }

  rebase(
    doc: ProseMirrorNode,
    sourceMarkdown: string,
    initialSerializedMarkdown: string,
  ): CanonicalRebaseResult {
    const children = topLevelChildren(doc)
    const sourceBlocks = parseSourceBlocks(sourceMarkdown)
    const serializedBlocks = parseSourceBlocks(initialSerializedMarkdown)
    const valid =
      children.length === sourceBlocks.length &&
      children.length === serializedBlocks.length &&
      sameSemanticSequence(sourceBlocks, serializedBlocks)

    this.nodeIds = new WeakMap()
    this.blocks = new Map()
    this.mappingValid = valid
    this.sourceBase = sourceMarkdown

    const order: string[] = []
    children.forEach((child, index) => {
      const id = this.createId(child)
      order.push(id)
      this.blocks.set(id, {
        id,
        clean: valid,
        sourceText: valid ? sourceBlocks[index].source : undefined,
      })
    })
    this.serializedOrder = order

    return {
      valid,
      blockCount: children.length,
      sourceBlockCount: sourceBlocks.length,
      serializedBlockCount: serializedBlocks.length,
    }
  }

  serializeWithPreservation(
    doc: ProseMirrorNode,
    serializedMarkdown: string,
  ): CanonicalSerializationResult {
    const children = topLevelChildren(doc)
    this.reconcile(children)

    if (!this.mappingValid) {
      this.rebase(doc, this.sourceBase, serializedMarkdown)
      this.reconcile(children)
    }

    const serializedBlocks = parseSourceBlocks(serializedMarkdown)
    const canUseIdentity =
      this.mappingValid &&
      children.length === serializedBlocks.length &&
      children.every((child) => this.nodeIds.has(child))

    if (!canUseIdentity) {
      const fallback = preserveMarkdownSource(this.sourceBase, serializedMarkdown)
      this.sourceBase = fallback.markdown
      return {
        ...fallback,
        mode: 'semantic-fallback',
        cleanBlocks: 0,
        dirtyBlocks: children.length,
        identityBlocks: children.length,
      }
    }

    const states = children.map((child) => {
      const id = this.nodeIds.get(child)!
      const state = this.blocks.get(id)
      return { child, id, state }
    })
    const cleanBlocks = states.filter(({ state }) => state?.clean).length
    const dirtyBlocks = states.length - cleanBlocks
    const orderUnchanged =
      states.length === this.serializedOrder.length &&
      states.every(({ id }, index) => this.serializedOrder[index] === id)

    if (dirtyBlocks === 0 && orderUnchanged) {
      const exact = this.sourceBase
      this.markSerialized(states, exact)
      return {
        markdown: exact,
        stats: {
          originalBlocks: states.length,
          serializedBlocks: serializedBlocks.length,
          reusedBlocks: states.length,
          reserializedBlocks: 0,
          exact: true,
        },
        mode: 'identity',
        cleanBlocks,
        dirtyBlocks,
        identityBlocks: states.length,
      }
    }

    const gaps = blockGaps(serializedMarkdown, serializedBlocks)
    let output = serializedBlocks.length ? gaps.leading : serializedMarkdown
    let reusedBlocks = 0
    const serializedTextById = new Map<string, string>()

    states.forEach(({ id, state }, index) => {
      const block = serializedBlocks[index]
      const sourceText =
        state?.clean && state.sourceText !== undefined ? state.sourceText : block.source

      if (state?.clean && state.sourceText !== undefined) reusedBlocks += 1
      serializedTextById.set(id, sourceText)
      output += sourceText
      if (index < states.length - 1) output += gaps.between[index]
    })

    if (states.length) output += gaps.trailing

    states.forEach(({ id }) => {
      this.blocks.set(id, {
        id,
        clean: true,
        sourceText: serializedTextById.get(id),
      })
    })

    this.serializedOrder = states.map(({ id }) => id)

    const result: CanonicalSerializationResult = {
      markdown: output,
      stats: {
        originalBlocks: states.length,
        serializedBlocks: serializedBlocks.length,
        reusedBlocks,
        reserializedBlocks: states.length - reusedBlocks,
        exact: output === this.sourceBase,
      },
      mode: 'identity',
      cleanBlocks,
      dirtyBlocks,
      identityBlocks: states.length,
    }
    this.sourceBase = output
    return result
  }

  private reconcile(children: ProseMirrorNode[]) {
    children.forEach((child) => {
      let id = this.nodeIds.get(child)
      if (!id) {
        id = this.createId(child)
        this.blocks.set(id, { id, clean: false })
        return
      }

      if (!this.blocks.has(id)) {
        this.blocks.set(id, { id, clean: false })
      }
    })
  }

  private markSerialized(
    states: Array<{ id: string }>,
    exactSourceMarkdown: string,
  ) {
    const sourceBlocks = parseSourceBlocks(exactSourceMarkdown)
    states.forEach(({ id }, index) => {
      this.blocks.set(id, {
        id,
        clean: true,
        sourceText: sourceBlocks[index]?.source,
      })
    })
  }

  private createId(node: ProseMirrorNode) {
    const id = `b${this.nextId}`
    this.nextId += 1
    this.nodeIds.set(node, id)
    return id
  }
}
