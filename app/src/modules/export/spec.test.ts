// CommonMark + GFM spec conformance (ADR 0006 §2.1): every vendored example
// runs through renderHtml; failures must be listed in known-failures.json
// with a specific reason. The test fails when a listed example passes (list
// can't rot) or an unlisted one fails.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderHtml } from './renderHtml'
import { normalizeHtml } from './normalizeHtml'

interface Example {
  example: number
  section: string
  markdown: string
  html: string
}

const dataDir = join(__dirname, '../../../test-data/spec')
const cm: Example[] = JSON.parse(readFileSync(join(dataDir, 'spec-0.31.2.json'), 'utf8'))
const gfm: Example[] = JSON.parse(readFileSync(join(dataDir, 'gfm-extensions.json'), 'utf8'))
const known: { example: number; section: string; reason: string; suite?: string }[] = JSON.parse(
  readFileSync(join(dataDir, 'known-failures.json'), 'utf8'),
)

function runSuite(suiteName: string, examples: Example[]) {
  const failures: { ex: Example; actual: string }[] = []
  const rotted: number[] = []
  for (const ex of examples) {
    const actual = renderHtml(ex.markdown).body
    // Deliberate dialect deviation (project decision): table cell alignment
    // is emitted as style="text-align: …" instead of the deprecated align
    // attribute the GFM spec examples use. Canonicalize the expectation the
    // same way so only real mismatches count.
    const expected = ex.html.replace(
      /<(t[hd]) align="(left|center|right)"/g,
      '<$1 style="text-align: $2"',
    )
    const pass = normalizeHtml(actual) === normalizeHtml(expected)
    const listed = known.find(
      (k) => k.example === ex.example && (k.suite ?? 'commonmark') === suiteName,
    )
    if (pass && listed) rotted.push(ex.example)
    if (!pass && !listed) failures.push({ ex, actual })
  }
  it(`${suiteName}: no unlisted failures`, () => {
    if (failures.length > 0) {
      const detail = failures
        .slice(0, 8)
        .map(
          (f) =>
            `example ${f.ex.example} (${f.ex.section})\n  md: ${JSON.stringify(f.ex.markdown.slice(0, 80))}\n  want: ${JSON.stringify(f.ex.html.slice(0, 120))}\n  got:  ${JSON.stringify(f.actual.slice(0, 120))}`,
        )
        .join('\n')
      expect.fail(`${failures.length} unlisted failures:\n${detail}`)
    }
  })
  it(`${suiteName}: known-failures list has no rotted entries`, () => {
    if (rotted.length > 0) {
      expect.fail(`examples now passing but still listed — remove them: ${rotted.join(', ')}`)
    }
  })
}

describe('CommonMark spec', () => {
  runSuite('commonmark', cm)
})
describe('GFM extensions spec', () => {
  runSuite('gfm', gfm)
})
