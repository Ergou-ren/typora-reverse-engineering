// Generates large mixed-Markdown fixtures for perf measurement.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures-perf')
mkdirSync(outDir, { recursive: true })

function* blocks() {
  let i = 0
  while (true) {
    i++
    yield (
      `## Section ${i}\n\n` +
      `A paragraph with **bold text**, a [link to somewhere](https://example.com/${i} "Link ${i}"), ` +
      `some *emphasis*, inline \`code_${i}\`, and ~~struck text~~ mixed into ordinary prose. ` +
      (i % 3 === 0 ? `Inline math $x_${i}^2 + y^2 = z^2$ in prose. ` : '') +
      `The quick brown fox jumps over the lazy dog, again and again, to fill out the line.\n\n` +
      // A block math every ~40 sections.
      (i % 40 === 0 ? `$$\n\\int_0^1 x_${i}^2 \\, dx = \\frac{1}{3}\n$$\n\n` : '') +
      // A mermaid diagram every ~200 sections.
      (i % 200 === 0 ? '```mermaid\nflowchart LR\n  A' + i + ' --> B' + i + '\n```\n\n' : '') +
      // A 4x6 table every ~60 sections.
      (i % 60 === 0
        ? '| h1 | h2 | h3 | h4 | h5 | h6 |\n| --- | --- | --- | --- | --- | --- |\n' +
          '| a | b | c | d | e | f |\n'.repeat(4) +
          '\n'
        : '') +
      `- list item ${i}.1 with **bold**\n` +
      `- list item ${i}.2 with \`code\`\n` +
      `- list item ${i}.3 plain\n\n` +
      '```js\n' +
      `function section${i}() {\n  return ${i} * 2\n}\n` +
      '```\n\n' +
      `Another paragraph in section ${i}. Words words words words words words words ` +
      `words words words words words words words words words words words words.\n\n`
    )
  }
}

function generate(targetBytes) {
  const parts = ['# Performance Fixture\n\n']
  let size = parts[0].length
  const gen = blocks()
  while (size < targetBytes) {
    const b = gen.next().value
    parts.push(b)
    size += b.length
  }
  return parts.join('')
}

for (const mb of [1, 10]) {
  const text = generate(mb * 1024 * 1024)
  const file = join(outDir, `${mb}mb.md`)
  writeFileSync(file, text)
  console.log(`${file}: ${(Buffer.byteLength(text) / 1024 / 1024).toFixed(2)} MiB`)
}

// Blocks-heavy fixture: mostly block constructs (quotes, lists, tasks, code,
// images, rules) so block-decoration keystroke cost is measurable.
function* heavyBlocks() {
  let i = 0
  while (true) {
    i++
    yield (
      `> quote line one in block ${i}\n` +
      `> quote line two with a little more text\n` +
      `>> nested quote depth two line\n\n` +
      `- bullet item ${i}a\n` +
      `- bullet item ${i}b\n` +
      `- [ ] open task ${i}\n` +
      `- [x] done task ${i}\n` +
      `1. ordered ${i}\n\n` +
      '```js\n' +
      `const value${i} = ${i} * 10\nconsole.log(value${i})\n` +
      '\n`phantom`\n'.slice(0, 0) +
      '```\n\n' +
      `![image ${i}](assets/red.png)\n\n` +
      '---\n\n'
    )
  }
}

function generateHeavy(targetBytes) {
  const parts = ['# Blocks-Heavy Fixture\n\n']
  let size = parts[0].length
  const gen = heavyBlocks()
  while (size < targetBytes) {
    const b = gen.next().value
    parts.push(b)
    size += b.length
  }
  return parts.join('')
}

{
  const text = generateHeavy(10 * 1024 * 1024)
  const file = join(outDir, 'blocks-heavy-10mb.md')
  writeFileSync(file, text)
  console.log(`${file}: ${(Buffer.byteLength(text) / 1024 / 1024).toFixed(2)} MiB`)
}
