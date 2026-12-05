// Code-block highlighting for export: a pre-pass loads the lezer language
// supports for the languages used in the document, then the highlight hook
// emits classHighlighter spans. Pure lezer — no DOM — so it runs in Node
// tests as-is.
import { highlightCode, classHighlighter } from '@lezer/highlight'
import { languages } from '@codemirror/language-data'
import { LanguageDescription } from '@codemirror/language'
import type { LanguageSupport } from '@codemirror/language'

/** Collects info-string languages of fenced code blocks in the source
 * (cheap regex scan — the hook only needs the set, not positions). */
export function fencedLanguages(source: string): string[] {
  const out = new Set<string>()
  for (const m of source.matchAll(/^(?:```+|~~~+)[ \t]*([^\s`~]+)/gm)) {
    out.add(m[1].toLowerCase())
  }
  return [...out]
}

/** Loads the language supports for the given language names; returns a map
 * for the ones that resolve. Unknown languages are absent. */
export async function loadLanguageSupports(langs: string[]): Promise<Map<string, LanguageSupport>> {
  const out = new Map<string, LanguageSupport>()
  await Promise.all(
    langs.map(async (lang) => {
      const desc = LanguageDescription.matchLanguageName(languages, lang, true)
      if (!desc) return
      try {
        out.set(lang, await desc.load())
      } catch {
        // Unloadable language — treated as unknown, plain rendering.
      }
    }),
  )
  return out
}

/** Builds the renderHtml highlight hook from preloaded supports. Output is
 * `<pre><code class="language-x">` with classHighlighter spans, matching
 * what the export CSS styles. */
export function makeHighlightHook(
  supports: Map<string, LanguageSupport>,
): (code: string, lang: string) => string | null {
  return (code, lang) => {
    const support = supports.get(lang.toLowerCase())
    if (!support) return null
    let inner = ''
    try {
      highlightCode(
        code,
        support.language.parser.parse(code),
        classHighlighter,
        (text, classes) => {
          const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          if (classes) inner += `<span class="${classes}">${esc}</span>`
          else inner += esc
        },
        () => {
          inner += '\n'
        },
      )
    } catch {
      return null
    }
    return `<pre><code class="language-${lang}">${inner}</code></pre>`
  }
}

/** Convenience: scan + load + hook in one call. */
export async function prepareHighlight(
  source: string,
): Promise<(code: string, lang: string) => string | null> {
  const supports = await loadLanguageSupports(fencedLanguages(source))
  return makeHighlightHook(supports)
}
