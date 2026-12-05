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
    yield `## Section ${i}\n\n` +
      `A paragraph with **bold text**, a [link to somewhere](https://example.com/${i} "Link ${i}"), ` +
      `some *emphasis*, inline \`code_${i}\`, and ~~struck text~~ mixed into ordinary prose. ` +
      `The quick brown fox jumps over the lazy dog, again and again, to fill out the line.\n\n` +
      `- list item ${i}.1 with **bold**\n` +
      `- list item ${i}.2 with \`code\`\n` +
      `- list item ${i}.3 plain\n\n` +
      '```js\n' +
      `function section${i}() {\n  return ${i} * 2\n}\n` +
      '```\n\n' +
      `Another paragraph in section ${i}. Words words words words words words words ` +
      `words words words words words words words words words words words words.\n\n`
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
