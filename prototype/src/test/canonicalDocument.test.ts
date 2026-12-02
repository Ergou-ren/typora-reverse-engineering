import { describe, expect, it } from 'vitest'
import { Schema } from '@milkdown/prose/model'
import { CanonicalDocumentStore } from '../lib/canonicalDocument'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    text: {},
  },
})

function paragraph(text: string) {
  return schema.nodes.paragraph.create(null, schema.text(text))
}

function documentWith(children: ReturnType<typeof paragraph>[]) {
  return schema.nodes.doc.create(null, children)
}

const initialMarkdown = 'One\n\nTwo\n'
const initialSerializedMarkdown = 'One\n\nTwo\n'

describe('canonical document identity tracker', () => {
  it('validates an untouched document and preserves it exactly by identity', () => {
    const one = paragraph('One')
    const two = paragraph('Two')
    const store = new CanonicalDocumentStore(initialMarkdown)
    const rebase = store.rebase(
      documentWith([one, two]),
      initialMarkdown,
      initialSerializedMarkdown,
    )

    expect(rebase.valid).toBe(true)
    const result = store.serializeWithPreservation(
      documentWith([one, two]),
      initialSerializedMarkdown,
    )
    expect(result.mode).toBe('identity')
    expect(result.markdown).toBe(initialMarkdown)
    expect(result.cleanBlocks).toBe(2)
    expect(result.stats.exact).toBe(true)
  })

  it('marks only the replaced object dirty after a localized edit', () => {
    const one = paragraph('One')
    const two = paragraph('Two')
    const editedOne = paragraph('XOne')
    const store = new CanonicalDocumentStore(initialMarkdown)
    store.rebase(documentWith([one, two]), initialMarkdown, initialSerializedMarkdown)

    const result = store.serializeWithPreservation(
      documentWith([editedOne, two]),
      'XOne\n\nTwo\n',
    )
    expect(result.mode).toBe('identity')
    expect(result.cleanBlocks).toBe(1)
    expect(result.dirtyBlocks).toBe(1)
    expect(result.stats.reusedBlocks).toBe(1)
    expect(result.markdown).toBe('XOne\n\nTwo\n')
  })

  it('treats inserted blocks as dirty while reusing surrounding stable blocks', () => {
    const one = paragraph('One')
    const two = paragraph('Two')
    const zero = paragraph('Zero')
    const store = new CanonicalDocumentStore(initialMarkdown)
    store.rebase(documentWith([one, two]), initialMarkdown, initialSerializedMarkdown)

    const result = store.serializeWithPreservation(
      documentWith([zero, one, two]),
      'Zero\n\nOne\n\nTwo\n',
    )
    expect(result.mode).toBe('identity')
    expect(result.stats.reusedBlocks).toBe(2)
    expect(result.stats.reserializedBlocks).toBe(1)
    expect(result.markdown).toBe('Zero\n\nOne\n\nTwo\n')
  })

  it('does not use the exact-source shortcut after deleting a clean block', () => {
    const one = paragraph('One')
    const two = paragraph('Two')
    const store = new CanonicalDocumentStore(initialMarkdown)
    store.rebase(documentWith([one, two]), initialMarkdown, initialSerializedMarkdown)

    const result = store.serializeWithPreservation(documentWith([two]), 'Two\n')
    expect(result.mode).toBe('identity')
    expect(result.cleanBlocks).toBe(1)
    expect(result.stats.reusedBlocks).toBe(1)
    expect(result.markdown).toBe('Two\n')
    expect(result.stats.exact).toBe(false)
  })

  it('falls back to semantic preservation when identity block counts cannot be validated', () => {
    const one = paragraph('One')
    const store = new CanonicalDocumentStore(initialMarkdown)
    store.rebase(documentWith([one, paragraph('Two')]), initialMarkdown, initialSerializedMarkdown)

    const result = store.serializeWithPreservation(
      documentWith([one]),
      'Zero\n\nOne\n\nTwo\n',
    )
    expect(result.mode).toBe('semantic-fallback')
    expect(result.markdown).toBe('Zero\n\nOne\n\nTwo\n')
    expect(result.stats.reusedBlocks).toBe(2)
  })

  it('moves source blocks with their stable identity when reordered', () => {
    const one = paragraph('One')
    const two = paragraph('Two')
    const store = new CanonicalDocumentStore(initialMarkdown)
    store.rebase(documentWith([one, two]), initialMarkdown, initialSerializedMarkdown)

    const result = store.serializeWithPreservation(
      documentWith([two, one]),
      'Two\n\nOne\n',
    )
    expect(result.mode).toBe('identity')
    expect(result.stats.reusedBlocks).toBe(2)
    expect(result.markdown).toBe('Two\n\nOne\n')
    expect(result.stats.exact).toBe(false)
  })
})
