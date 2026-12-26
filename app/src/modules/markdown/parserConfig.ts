// The one shared Markdown dialect definition: editor and exporter MUST use
// the same extensions so they can never drift apart (ADR 0006 §2.1).
// Editor: markdown({ extensions: sharedMarkdownExtensions, ... })
// Exporter: parser.configure(sharedMarkdownExtensions)
import { GFM, type MarkdownExtension } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from './syntax'

// GFM is itself a list of configs; nested arrays are a valid MarkdownExtension.
export const sharedMarkdownExtensions: MarkdownExtension = [GFM, ...workbenchSyntaxExtensions]

// Imported paragraphs may have one zero-width space before their tabs.
// Lezer includes both in paragraph content, unlike bare leading tabs.
export function legacyParagraphTabs(text: string, from = 0): number {
  if (!text.startsWith('\u200b\t', from)) return 0
  let end = from + 2
  while (text[end] === '\t') end++
  return end - from - 1
}
