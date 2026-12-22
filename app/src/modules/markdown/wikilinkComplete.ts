// CodeMirror 6 Wikilink autocomplete (`[[` files & `[[note#` / `[[#` headings)
// built on top of the existing `@codemirror/autocomplete` package with zero new
// dependencies (ADR 0017 §2.1, Issue #177).
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { PlatformOS } from '../../platform/types'
import { platform } from '../../platform'
import { getUi } from '../../shell/uiStore'
import { getWorkspaceFiles, type WorkspaceFile } from '../../shell/workspaceFiles'
import { docPathField } from './docState'
import {
  extractAllHeadingsFromSource,
  isMarkdownFileName,
  resolveWikiLinkTarget,
  shortestUniqueWikiTarget,
  stripMarkdownExt,
  type MarkdownHeadingItem,
} from './wikilink'

export interface WikiLinkCompletionDeps {
  getFiles?: () => readonly WorkspaceFile[]
  getWorkspaceRoot?: () => string | null
  getOs?: () => PlatformOS
  /** Async heading provider for cross-document `[[note#` completion;
   * defaults to cached `platform.readTextFile` and can be plugged into SQLite
   * `headings_json` in Task 3 (`#178`). */
  loadHeadings?: (path: string) => Promise<readonly MarkdownHeadingItem[]>
}

const SKIP_ANCESTORS = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'InlineMath',
  'BlockMath',
  'FrontMatter',
])

function isInsideSkippedSyntax(context: CompletionContext): boolean {
  let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(
    context.state,
  ).resolveInner(context.pos, -1)
  while (node) {
    if (SKIP_ANCESTORS.has(node.name)) return true
    node = node.parent
  }
  return false
}

// Lightweight per-file heading cache keyed by (path, workspaceFilesVersion)
// so repeated `[[note#` typing never re-reads disk.
let headingCacheVersion = -1
const headingCache = new Map<string, readonly MarkdownHeadingItem[]>()

async function defaultLoadHeadings(path: string): Promise<readonly MarkdownHeadingItem[]> {
  const version = getUi().workspaceFilesVersion
  if (version !== headingCacheVersion) {
    headingCache.clear()
    headingCacheVersion = version
  }
  const hit = headingCache.get(path)
  if (hit) return hit
  try {
    const text = await platform.readTextFile(path)
    const parsed = extractAllHeadingsFromSource(text)
    headingCache.set(path, parsed)
    return parsed
  } catch {
    return []
  }
}

/**
 * Inserts `replacement` at `[from, to)` and closes the Wikilink with `]]`
 * without ever creating duplicate `]]]]` when `closeBrackets` already inserted
 * `]` or `]]` right after the cursor.
 */
export function applyWikiLinkInsert(
  view: EditorView,
  from: number,
  to: number,
  replacement: string,
): void {
  const doc = view.state.doc
  const after2 = doc.sliceString(to, Math.min(doc.length, to + 2))
  let insert: string
  let advanceAfter: number
  if (after2 === ']]') {
    insert = replacement
    advanceAfter = 2
  } else if (after2.startsWith(']')) {
    insert = `${replacement}]`
    advanceAfter = 1
  } else {
    insert = `${replacement}]]`
    advanceAfter = 0
  }
  const anchor = from + insert.length + advanceAfter
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor },
    userEvent: 'input.complete',
  })
}

interface ActiveWikiTrigger {
  kind: 'file' | 'heading'
  /** Document offset where completion replacement starts. */
  from: number
  /** Query typed after `[[` (file mode) or `#` (heading mode). */
  query: string
  /** Target before `#` in heading mode (empty string for `[[#`). */
  targetBeforeHash: string
}

/**
 * Detects an active `[[...` or `[[target#...` completion context on the
 * current line before `pos`, rejecting `![[` embeds and already-closed `]]`.
 */
export function detectWikiLinkTrigger(
  lineText: string,
  lineFrom: number,
  pos: number,
): ActiveWikiTrigger | null {
  const relPos = pos - lineFrom
  if (relPos < 2) return null
  const before = lineText.slice(0, relPos)
  const openIdx = before.lastIndexOf('[[')
  if (openIdx < 0) return null
  // Reject `![[` embed prefix.
  if (openIdx > 0 && before[openIdx - 1] === '!') return null
  const inside = before.slice(openIdx + 2)
  // Already closed, nested bracket, or typing an alias after `|`.
  if (inside.includes(']') || inside.includes('[') || inside.includes('|')) return null

  const hashIdx = inside.indexOf('#')
  if (hashIdx >= 0) {
    return {
      kind: 'heading',
      from: lineFrom + openIdx + 2 + hashIdx + 1,
      query: inside.slice(hashIdx + 1),
      targetBeforeHash: inside.slice(0, hashIdx).trim(),
    }
  }
  return {
    kind: 'file',
    from: lineFrom + openIdx + 2,
    query: inside,
    targetBeforeHash: '',
  }
}

function parentRelDir(relPath: string): string {
  const norm = relPath.replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(0, idx) : ''
}

function scoreFileMatch(stem: string, relNoExt: string, queryLower: string): number {
  if (!queryLower) return 100
  const stemL = stem.toLowerCase()
  const relL = relNoExt.toLowerCase()
  if (stemL === queryLower) return 1000
  if (stemL.startsWith(queryLower)) return 800 - stemL.length
  if (stemL.includes(queryLower)) return 600 - stemL.indexOf(queryLower)
  if (relL.includes(queryLower)) return 400 - relL.indexOf(queryLower)
  return -1
}

/**
 * Creates a CM6 `CompletionSource` for `[[` workspace file completion and
 * `[[note#` / `[[#` heading completion.
 */
export function createWikiLinkCompletionSource(deps: WikiLinkCompletionDeps = {}) {
  const getFiles = deps.getFiles ?? getWorkspaceFiles
  const getWorkspaceRoot = deps.getWorkspaceRoot ?? (() => getUi().workspaceRoot)
  const getOs = deps.getOs ?? (() => platform.os)
  const loadHeadings = deps.loadHeadings ?? defaultLoadHeadings

  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (isInsideSkippedSyntax(context)) return null
    const line = context.state.doc.lineAt(context.pos)
    const trigger = detectWikiLinkTrigger(line.text, line.from, context.pos)
    if (!trigger) return null

    const allFiles = getFiles()
    const mdFiles = allFiles.filter((f) => isMarkdownFileName(f.name))
    const docPath = context.state.field(docPathField, false) ?? null
    const workspaceRoot = getWorkspaceRoot()
    const os = getOs()

    if (trigger.kind === 'file') {
      const qLower = trigger.query.trim().toLowerCase()
      // Count stem collisions once in O(N).
      const stemCounts = new Map<string, number>()
      for (const f of mdFiles) {
        const key = stripMarkdownExt(f.name).toLowerCase()
        stemCounts.set(key, (stemCounts.get(key) ?? 0) + 1)
      }

      const scored: { file: WorkspaceFile; stem: string; relNoExt: string; score: number }[] = []
      for (const f of mdFiles) {
        const stem = stripMarkdownExt(f.name)
        const relNoExt = stripMarkdownExt(f.relPath.replace(/\\/g, '/'))
        const score = scoreFileMatch(stem, relNoExt, qLower)
        if (score < 0) continue
        scored.push({ file: f, stem, relNoExt, score })
      }
      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        if (a.relNoExt.length !== b.relNoExt.length) return a.relNoExt.length - b.relNoExt.length
        return a.relNoExt.localeCompare(b.relNoExt)
      })

      const options: Completion[] = scored.slice(0, 60).map(({ file, stem }) => {
        const insertTarget = shortestUniqueWikiTarget(file, mdFiles)
        const colliding = (stemCounts.get(stem.toLowerCase()) ?? 0) > 1
        const dir = parentRelDir(file.relPath)
        return {
          label: stem,
          detail: colliding ? file.relPath.replace(/\\/g, '/') : dir || undefined,
          type: 'text',
          apply(view, _completion, from, to) {
            applyWikiLinkInsert(view, from, to, insertTarget)
          },
        }
      })

      return {
        from: trigger.from,
        options,
        filter: false,
      }
    }

    // Heading completion: `[[#...` (current doc) or `[[target#...` (resolved workspace doc).
    let headings: readonly MarkdownHeadingItem[] = []
    if (!trigger.targetBeforeHash) {
      headings = extractAllHeadingsFromSource(context.state.doc.toString())
    } else {
      const res = resolveWikiLinkTarget(
        {
          target: trigger.targetBeforeHash,
          heading: 'x',
          alias: null,
          displayText: trigger.targetBeforeHash,
        },
        { docPath, workspaceFiles: allFiles, workspaceRoot, os },
      )
      if (res.status === 'resolved') {
        if (docPath && res.path === docPath) {
          headings = extractAllHeadingsFromSource(context.state.doc.toString())
        } else {
          headings = await loadHeadings(res.path)
        }
      }
    }

    const qLower = trigger.query.trim().toLowerCase()
    const filtered = qLower
      ? headings.filter(
          (h) => h.title.toLowerCase().includes(qLower) || h.slug.toLowerCase().includes(qLower),
        )
      : headings

    const options: Completion[] = filtered.slice(0, 60).map((h) => ({
      label: h.title,
      detail: `H${h.level}`,
      type: 'keyword',
      apply(view, _completion, from, to) {
        applyWikiLinkInsert(view, from, to, h.title)
      },
    }))

    return {
      from: trigger.from,
      options,
      filter: false,
    }
  }
}

/** CM6 extension wiring Wikilink `[[` & `#` autocompletion into the editor. */
export function wikilinkAutocompleteExtension(deps: WikiLinkCompletionDeps = {}): Extension {
  return autocompletion({
    override: [createWikiLinkCompletionSource(deps)],
    activateOnTyping: true,
    icons: false,
    maxRenderedOptions: 40,
  })
}
