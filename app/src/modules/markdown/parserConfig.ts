// The one shared Markdown dialect definition: editor and exporter MUST use
// the same extensions so they can never drift apart (ADR 0006 §2.1).
// Editor: markdown({ extensions: sharedMarkdownExtensions, ... })
// Exporter: parser.configure(sharedMarkdownExtensions)
import { GFM, type MarkdownExtension } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from './syntax'

// GFM is itself a list of configs; nested arrays are a valid MarkdownExtension.
export const sharedMarkdownExtensions: MarkdownExtension = [GFM, ...workbenchSyntaxExtensions]
