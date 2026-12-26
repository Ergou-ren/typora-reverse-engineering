// Pure Wikilink parsing, workspace target resolution, heading slugging, and
// disambiguation helpers (ADR 0017 §2.1, Issue #177). Zero DOM or CM6 view
// dependencies so Node unit tests, hybrid view, autocomplete, and HTML export
// share one exact implementation.
import type { PlatformOS } from '../../platform/types'
import { normalizeWindowsVerbatimPath } from '../../platform/windowsPath'
import type { WorkspaceFile } from '../../shell/workspaceFiles'

export interface ParsedWikiLink {
  /** Raw target path or basename before `#` / `|`, trimmed (empty for `[[#heading]]`). */
  target: string
  /** Optional heading anchor after `#`, trimmed. */
  heading: string | null
  /** Optional display alias after `|`, trimmed. */
  alias: string | null
  /** Human-readable display text used by hybrid view and export. */
  displayText: string
}

export interface MarkdownHeadingItem {
  title: string
  level: 1 | 2 | 3 | 4 | 5 | 6
  /** 1-based source line number. */
  line: number
  slug: string
}

export interface ResolveWikiLinkContext {
  /** Current document absolute path, or null when untitled. */
  docPath: string | null
  /** Cached workspace files (filtered to Markdown internally). */
  workspaceFiles: readonly WorkspaceFile[]
  /** Workspace root path, or null when no folder is open. */
  workspaceRoot: string | null
  os?: PlatformOS
}

export type WikiLinkResolution =
  | {
      status: 'self'
      heading: string
    }
  | {
      status: 'resolved'
      path: string
      relPath: string
      heading: string | null
      ambiguous: boolean
      candidates: readonly WorkspaceFile[]
    }
  | {
      status: 'missing'
      /** Suggested safe absolute path for creating `<target>.md`, or null if unsafe/no granted root. */
      suggestedPath: string | null
      /** Display relative or file name for the confirmation dialog. */
      displayName: string
      /** Initial H1 heading title written into the newly created Markdown file. */
      initialTitle: string
      /** True when the raw target violates path safety (`..`, absolute, drive, control chars). */
      unsafePath: boolean
    }

const MD_EXT_RE = /\.(?:md|markdown)$/i
const INVALID_WIN_CHAR_RE = /[<>:"|?*]/

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function isMarkdownFileName(nameOrPath: string): boolean {
  return MD_EXT_RE.test(nameOrPath)
}

export function stripMarkdownExt(nameOrPath: string): string {
  return nameOrPath.replace(MD_EXT_RE, '')
}

function normalizeSlashes(p: string, os: PlatformOS = 'mac'): string {
  const clean = os === 'windows' ? normalizeWindowsVerbatimPath(p) : p
  return clean.replace(/\\/g, '/')
}

function normalizeAbsolute(p: string, os: PlatformOS = 'mac'): string {
  const s = normalizeSlashes(p, os)
  const drive = os === 'windows' ? /^([a-zA-Z]:)(\/|$)/.exec(s) : null
  const unc = os === 'windows' && !drive ? /^(\/\/[^/]+\/[^/]+)(\/|$)/.exec(s) : null
  let prefix = ''
  let rest = s
  let isAbs = false
  if (drive) {
    prefix = drive[1]
    rest = s.slice(2)
    isAbs = rest.startsWith('/')
  } else if (unc) {
    prefix = unc[1]
    rest = s.slice(prefix.length)
    isAbs = true
  } else {
    isAbs = s.startsWith('/')
  }
  const parts: string[] = []
  for (const seg of rest.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!isAbs) parts.push('..')
      continue
    }
    parts.push(seg)
  }
  if (unc) return parts.length > 0 ? `${prefix}/${parts.join('/')}` : `${prefix}/`
  if (prefix) return prefix + (isAbs ? '/' : '') + parts.join('/')
  return (isAbs ? '/' : '') + parts.join('/')
}

function dirOf(p: string, os: PlatformOS = 'mac'): string {
  const norm = normalizeAbsolute(p, os)
  const idx = norm.lastIndexOf('/')
  if (idx < 0) return ''
  if (idx === 0) return '/'
  return norm.slice(0, idx)
}

function baseNameOf(p: string): string {
  const s = p.replace(/\\/g, '/')
  const idx = s.lastIndexOf('/')
  return idx >= 0 ? s.slice(idx + 1) : s
}

function isWithinRoot(candidate: string, root: string, os: PlatformOS): boolean {
  const c = normalizeAbsolute(candidate, os)
  const r = normalizeAbsolute(root, os).replace(/\/+$/, '')
  if (!r) return false
  if (os === 'mac' || os === 'windows') {
    const cl = c.toLowerCase()
    const rl = r.toLowerCase()
    return cl === rl || cl.startsWith(`${rl}/`)
  }
  return c === r || c.startsWith(`${r}/`)
}

function sameDir(pathA: string, pathB: string, os: PlatformOS): boolean {
  const da = dirOf(pathA, os)
  const db = dirOf(pathB, os)
  return os === 'mac' || os === 'windows' ? da.toLowerCase() === db.toLowerCase() : da === db
}

function pathKey(p: string, os: PlatformOS): string {
  const norm = normalizeAbsolute(p, os)
  return os === 'mac' || os === 'windows' ? norm.toLowerCase() : norm
}

/**
 * Parses the inner body (with or without outer `[[` `]]`) of a Wikilink into
 * structured `{ target, heading, alias, displayText }`, or `null` when invalid.
 */
export function parseWikiLinkRaw(raw: string): ParsedWikiLink | null {
  let inner = raw
  if (inner.startsWith('[[') && inner.endsWith(']]') && inner.length >= 4) {
    inner = inner.slice(2, -2)
  }
  if (!inner || inner.includes('\n') || inner.includes('\r')) return null

  const pipeIdx = inner.indexOf('|')
  const left = pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner
  const aliasRaw = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : null
  if (pipeIdx >= 0 && !aliasRaw) return null

  const hashIdx = left.indexOf('#')
  const target = (hashIdx >= 0 ? left.slice(0, hashIdx) : left).trim()
  const heading = hashIdx >= 0 ? left.slice(hashIdx + 1).trim() : null

  if (hashIdx < 0) {
    if (!target) return null
  } else {
    if (!heading) return null
  }

  let displayText: string
  if (aliasRaw) {
    displayText = aliasRaw
  } else if (target && heading) {
    displayText = `${target} › ${heading}`
  } else if (heading) {
    displayText = heading
  } else {
    displayText = target
  }

  return {
    target,
    heading,
    alias: aliasRaw,
    displayText,
  }
}

/**
 * GitHub-style Unicode heading slug: lowercases, collapses whitespace to `-`,
 * strips punctuation while keeping Unicode letters/numbers (including CJK),
 * underscores, and hyphens.
 */
export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

/** HTML links and headings must agree even when exported in separate runs.
 * Escape punctuation (C# vs C++) and keep plain identifiers out of the
 * document/form property namespace protected by DOMPurify. */
export function exportHeadingId(text: string): string {
  const id = text
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}-]/gu, (ch) => `:${ch.codePointAt(0)!.toString(16)}:`)
  return /^(?:[a-z][a-z0-9]*$|fn(?:ref)?-)/.test(id) ? `h:${id}` : id
}

function normalizeHeadingText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Extracts all H1–H6 ATX and Setext headings from raw Markdown source,
 * skipping fenced code blocks (`` ``` `` / `~~~`) and `$$` block math.
 */
export function extractAllHeadingsFromSource(source: string): MarkdownHeadingItem[] {
  const lines = source.split(/\r?\n/)
  const out: MarkdownHeadingItem[] = []
  let fenceChar: string | null = null
  let fenceLen = 0
  let inMath = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()

    if (fenceChar) {
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`)
      if (closeRe.test(line)) {
        fenceChar = null
        fenceLen = 0
      }
      continue
    }
    if (inMath) {
      if (/^\s{0,3}\$\$\s*$/.test(line)) inMath = false
      continue
    }

    const fenceOpen = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (fenceOpen) {
      fenceChar = fenceOpen[1][0]
      fenceLen = fenceOpen[1].length
      continue
    }
    if (/^\s{0,3}\$\$\s*$/.test(line)) {
      inMath = true
      continue
    }

    // ATX heading (H1–H6)
    const atx = /^\s{0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line)
    if (atx) {
      const level = atx[1].length as 1 | 2 | 3 | 4 | 5 | 6
      const title = (atx[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim()
      if (title) {
        out.push({ title, level, line: i + 1, slug: slugifyHeading(title) })
      }
      continue
    }

    // Setext heading underline (`===` or `---`) on the following line
    if (trimmed && !/^\s{0,3}(?:>|[-*+] |\d+[.)] )/.test(line) && i + 1 < lines.length) {
      const next = lines[i + 1]
      if (/^\s{0,3}=+\s*$/.test(next)) {
        out.push({ title: trimmed, level: 1, line: i + 1, slug: slugifyHeading(trimmed) })
        i++
      } else if (/^\s{0,3}-+\s*$/.test(next) && !/^---$/.test(trimmed)) {
        out.push({ title: trimmed, level: 2, line: i + 1, slug: slugifyHeading(trimmed) })
        i++
      }
    }
  }
  return out
}

/**
 * Finds the 1-based line number of a heading matching `query` by either
 * case-insensitive/whitespace-normalized raw title OR GitHub-style slug.
 */
export function findHeadingLine(
  headings: readonly Pick<MarkdownHeadingItem, 'title' | 'line' | 'slug'>[],
  query: string,
): number | null {
  const normQuery = normalizeHeadingText(query)
  if (!normQuery) return null
  const slugQuery = slugifyHeading(query)

  for (const h of headings) {
    if (normalizeHeadingText(h.title) === normQuery) return h.line
  }
  if (slugQuery) {
    for (const h of headings) {
      const hSlug = h.slug || slugifyHeading(h.title)
      if (hSlug === slugQuery) return h.line
    }
  }
  return null
}

function hasUnsafeTargetSegment(rawTarget: string): boolean {
  if (hasControlChar(rawTarget)) return true
  const s = rawTarget.replace(/\\/g, '/')
  if (!s || s.startsWith('/') || s.endsWith('/') || /^[a-zA-Z]:/.test(s)) return true
  if (INVALID_WIN_CHAR_RE.test(s)) return true
  const segs = s.split('/')
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..') return true
  }
  return false
}

/**
 * Resolves a parsed Wikilink against cached workspace Markdown files following
 * ADR 0017 §2.1 (Decision 1A):
 * 1. `[[#heading]]` -> `self`
 * 2. Target with `/` (or `./` / `../`) -> relative to doc dir first, then
 *    workspace root, auto-appending `.md`/`.markdown`, rejecting workspace escape.
 * 3. Target without `/` -> case-insensitive basename (without `.md`) match;
 *    tie-break: same directory -> shortest `relPath` -> lexicographical.
 * 4. Unmatched -> `missing` with safe `suggestedPath` inside granted directory.
 */
export function resolveWikiLinkTarget(
  parsed: ParsedWikiLink,
  ctx: ResolveWikiLinkContext,
): WikiLinkResolution {
  const os: PlatformOS = ctx.os ?? 'mac'
  if (!parsed.target && parsed.heading) {
    return { status: 'self', heading: parsed.heading }
  }

  const mdFiles = ctx.workspaceFiles.filter((f) => isMarkdownFileName(f.name))
  const rawTarget = parsed.target.replace(/\\/g, '/').trim()

  // Reject control chars / drive letters / leading `/` outright for resolution.
  if (hasControlChar(rawTarget) || rawTarget.startsWith('/') || /^[a-zA-Z]:/.test(rawTarget)) {
    return {
      status: 'missing',
      suggestedPath: null,
      displayName: rawTarget,
      initialTitle: stripMarkdownExt(baseNameOf(rawTarget)) || rawTarget,
      unsafePath: true,
    }
  }

  const byAbsKey = new Map<string, WorkspaceFile>()
  for (const f of mdFiles) {
    byAbsKey.set(pathKey(f.path, os), f)
  }

  const isPathLike =
    rawTarget.includes('/') || rawTarget.startsWith('./') || rawTarget.startsWith('../')

  const tryExact = (baseDir: string, rel: string): WorkspaceFile | null => {
    const cleanRel = rel.replace(/^\/+/, '')
    const candidates = isMarkdownFileName(cleanRel)
      ? [cleanRel]
      : [`${cleanRel}.md`, `${cleanRel}.markdown`]
    for (const c of candidates) {
      const full = normalizeAbsolute(`${baseDir}/${c}`, os)
      if (ctx.workspaceRoot && !isWithinRoot(full, ctx.workspaceRoot, os)) continue
      const hit = byAbsKey.get(pathKey(full, os))
      if (hit) return hit
    }
    return null
  }

  if (isPathLike) {
    // 1. Relative to current document directory first
    if (ctx.docPath) {
      const hit = tryExact(dirOf(ctx.docPath, os), rawTarget)
      if (hit) {
        return {
          status: 'resolved',
          path: hit.path,
          relPath: hit.relPath,
          heading: parsed.heading,
          ambiguous: false,
          candidates: [hit],
        }
      }
    }
    // 2. Relative to workspace root
    if (ctx.workspaceRoot) {
      const hit = tryExact(ctx.workspaceRoot, rawTarget)
      if (hit) {
        return {
          status: 'resolved',
          path: hit.path,
          relPath: hit.relPath,
          heading: parsed.heading,
          ambiguous: false,
          candidates: [hit],
        }
      }
    }
  } else {
    // Basename matching (case-insensitive, extension optional)
    const wantedStem = stripMarkdownExt(rawTarget).toLowerCase()
    const matches = mdFiles.filter((f) => stripMarkdownExt(f.name).toLowerCase() === wantedStem)
    if (matches.length > 0) {
      const sorted = [...matches].sort((a, b) => {
        if (ctx.docPath) {
          const aSame = sameDir(a.path, ctx.docPath, os) ? 0 : 1
          const bSame = sameDir(b.path, ctx.docPath, os) ? 0 : 1
          if (aSame !== bSame) return aSame - bSame
        }
        const aNorm = a.relPath.replace(/\\/g, '/')
        const bNorm = b.relPath.replace(/\\/g, '/')
        if (aNorm.length !== bNorm.length) return aNorm.length - bNorm.length
        return aNorm.localeCompare(bNorm)
      })
      const best = sorted[0]
      return {
        status: 'resolved',
        path: best.path,
        relPath: best.relPath,
        heading: parsed.heading,
        ambiguous: sorted.length > 1,
        candidates: sorted,
      }
    }
  }

  // Missing target -> compute safe suggested creation path (Decision 1A).
  const unsafe = hasUnsafeTargetSegment(rawTarget)
  const fileWithExt = isMarkdownFileName(rawTarget) ? rawTarget : `${rawTarget}.md`
  const titleStem = stripMarkdownExt(baseNameOf(fileWithExt)).trim() || 'Untitled'

  let suggestedPath: string | null = null
  if (!unsafe) {
    const cleanRel = fileWithExt.replace(/^\.\//, '').replace(/\/+/g, '/')
    const baseDir = ctx.docPath
      ? dirOf(ctx.docPath, os)
      : ctx.workspaceRoot
        ? normalizeAbsolute(ctx.workspaceRoot, os)
        : null
    if (baseDir && cleanRel) {
      const candidate = normalizeAbsolute(`${baseDir}/${cleanRel}`, os)
      if (!ctx.workspaceRoot || isWithinRoot(candidate, ctx.workspaceRoot, os)) {
        suggestedPath = candidate
      }
    }
  }

  return {
    status: 'missing',
    suggestedPath,
    displayName: fileWithExt,
    initialTitle: titleStem,
    unsafePath: unsafe,
  }
}

/**
 * Computes the unambiguous Wikilink target string for `file` among `mdFiles`
 * (ADR 0017 §2.1): uses bare stem when unique, otherwise uses the full
 * workspace-relative path without extension so resolution from any document
 * in the workspace (and Rust backlink indexing) always hits the exact file.
 */
export function shortestUniqueWikiTarget(
  file: WorkspaceFile,
  mdFiles: readonly WorkspaceFile[],
): string {
  const stem = stripMarkdownExt(file.name)
  const stemLower = stem.toLowerCase()
  const sameName = mdFiles.filter((f) => stripMarkdownExt(f.name).toLowerCase() === stemLower)
  if (sameName.length <= 1) return stem
  return stripMarkdownExt(file.relPath.replace(/\\/g, '/'))
}

/**
 * Pre-indexed O(1) lookup table for hybrid-mode WikiLink existence checks
 * (ADR 0001 §6: zero per-keystroke workspace scans). Built once per
 * `workspaceFilesVersion` change.
 */
export interface WikiLinkLookup {
  exists(parsed: ParsedWikiLink, docPath: string | null): boolean
}

export function createWikiLinkLookup(
  workspaceFiles: readonly WorkspaceFile[],
  workspaceRoot: string | null,
  os: PlatformOS = 'mac',
): WikiLinkLookup {
  const stems = new Set<string>()
  const absPaths = new Set<string>()
  for (const f of workspaceFiles) {
    if (!isMarkdownFileName(f.name)) continue
    stems.add(stripMarkdownExt(f.name).toLowerCase())
    absPaths.add(pathKey(f.path, os))
  }
  const hasAbs = (baseDir: string, rel: string): boolean => {
    const cleanRel = rel.replace(/^\/+/, '')
    const candidates = isMarkdownFileName(cleanRel)
      ? [cleanRel]
      : [`${cleanRel}.md`, `${cleanRel}.markdown`]
    for (const c of candidates) {
      const full = normalizeAbsolute(`${baseDir}/${c}`, os)
      if (workspaceRoot && !isWithinRoot(full, workspaceRoot, os)) continue
      if (absPaths.has(pathKey(full, os))) return true
    }
    return false
  }
  return {
    exists(parsed: ParsedWikiLink, docPath: string | null): boolean {
      if (!parsed.target && parsed.heading) return true
      const raw = parsed.target.replace(/\\/g, '/').trim()
      if (!raw || hasControlChar(raw) || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) {
        return false
      }
      if (raw.includes('/') || raw.startsWith('./') || raw.startsWith('../')) {
        if (docPath && hasAbs(dirOf(docPath, os), raw)) return true
        if (workspaceRoot && hasAbs(workspaceRoot, raw)) return true
        return false
      }
      return stems.has(stripMarkdownExt(raw).toLowerCase())
    },
  }
}

/**
 * Computes a relative HTML export href from `docPath` to `targetPath`
 * (mapping `.md`/`.markdown` to `.html` and appending `#slug` if present).
 */
export function relativeExportWikiHref(
  docPath: string | null,
  targetPath: string,
  heading: string | null,
  os: PlatformOS = 'mac',
): string {
  const slug = heading ? exportHeadingId(heading) : ''
  const hash = slug ? `#${slug}` : ''
  const targetHtml = targetPath.replace(MD_EXT_RE, '.html')
  // The path is a literal file name. Encode URL delimiters and entity
  // introducers here, leaving the separately computed fragment intact.
  const href = (path: string) => path.replace(/[%#?&]/g, encodeURIComponent) + hash
  if (!docPath) {
    return href(baseNameOf(targetHtml))
  }
  const fromParts = dirOf(docPath, os).split('/').filter(Boolean)
  const toParts = normalizeAbsolute(targetHtml, os).split('/').filter(Boolean)
  let common = 0
  while (
    common < fromParts.length &&
    common < toParts.length &&
    (os === 'mac' || os === 'windows'
      ? fromParts[common].toLowerCase() === toParts[common].toLowerCase()
      : fromParts[common] === toParts[common])
  ) {
    common++
  }
  const up = Array(fromParts.length - common).fill('..')
  const down = toParts.slice(common)
  const rel = [...up, ...down].join('/')
  return href(rel || baseNameOf(targetHtml))
}
