// Lazily imported block HTML renderer (ADR 0013 §2.1 & §2.2, Issue #57).
// Renders single-node HTML blocks directly and multi-block HTML containers
// (e.g. `<details>...\n\nMarkdown\n\n</details>`) via the shared export
// renderer `renderHtml`, then filters everything through
// `sanitizeForEditorHtml` with `mode: 'all'` and `images.ts` resolution.
//
// Results are memoized in a bounded LRU cache so scroll/rebuilds do not re-run
// DOMPurify for unchanged blocks.
import { renderHtml } from '../../export/renderHtml'
import { sanitizeForEditorHtml } from '../../export/sanitize'
import { resolveImageSrc } from '../images'
import type { EmojiNames } from '../emoji'

const MAX_CACHE_ENTRIES = 512
const renderCache = new Map<string, string>()
const objectIds = new WeakMap<object, number>()
let nextObjectId = 1

function idOf(obj: object | null): number {
  if (!obj) return 0
  let id = objectIds.get(obj)
  if (id === undefined) {
    id = nextObjectId++
    objectIds.set(obj, id)
  }
  return id
}

/** Clears the block HTML LRU cache (primarily for unit tests). */
export function clearBlockHtmlCache(): void {
  renderCache.clear()
}

const IMG_TAG_RE = /<img\b/i

/**
 * Returns true when sanitized block HTML has no visible content (no
 * non-whitespace text, no surviving `<img src=...>`, and no `<hr>`).
 * Uses an inert `<template>` element so attribute values containing `>` or
 * `src=` (e.g. `alt="a>b"`, `alt="copy src=foo"`, `title="a>b"`) are parsed
 * with real HTML semantics rather than regexes. Per ADR 0013 §2.1, blocks
 * whose filtered content is empty fall back to raw source.
 */
export function isVisiblyEmptyBlockHtml(sanitized: string): boolean {
  if (!sanitized.trim()) return true
  if (typeof document !== 'undefined') {
    const tpl = document.createElement('template')
    tpl.innerHTML = sanitized
    const root = tpl.content
    if ((root.textContent ?? '').trim() !== '') return false
    if (root.querySelector('hr')) return false
    const imgs = root.querySelectorAll('img')
    for (let i = 0; i < imgs.length; i++) {
      if ((imgs[i].getAttribute('src') ?? '').trim() !== '') return false
    }
    return true
  }
  return false
}

function cacheKey(
  raw: string,
  multiBlock: boolean,
  docPath: string | null,
  localImageUrl: (path: string) => string | null,
  emojiNames: EmojiNames | null,
): string {
  const needsImg = multiBlock || IMG_TAG_RE.test(raw)
  const imgFnId = needsImg ? idOf(localImageUrl) : 0
  const emojiId = multiBlock ? idOf(emojiNames) : 0
  return `${multiBlock ? 1 : 0}\0${docPath ?? ''}\0${emojiId}\0${imgFnId}\0${raw}`
}

/** Looks up a previously rendered block HTML string without triggering work. */
export function cachedBlockHtml(
  raw: string,
  multiBlock: boolean,
  docPath: string | null,
  localImageUrl: (path: string) => string | null,
  emojiNames: EmojiNames | null,
): string | undefined {
  return renderCache.get(cacheKey(raw, multiBlock, docPath, localImageUrl, emojiNames))
}

/**
 * Renders and sanitizes a block HTML slice for insertion into the editor DOM.
 * Returns `''` when filtered output is visibly empty so the editor shows raw
 * source (ADR 0013 §2.1).
 */
export function renderBlockHtml(
  raw: string,
  multiBlock: boolean,
  docPath: string | null,
  localImageUrl: (path: string) => string | null,
  emojiNames: EmojiNames | null,
): string {
  const key = cacheKey(raw, multiBlock, docPath, localImageUrl, emojiNames)
  const hit = renderCache.get(key)
  if (hit !== undefined) {
    renderCache.delete(key)
    renderCache.set(key, hit)
    return hit
  }

  const resolveImgSrc = (rawSrc: string): string | null => {
    const resolved = resolveImageSrc(rawSrc, docPath)
    if (resolved.kind === 'remote') return resolved.url
    if (resolved.kind === 'local') return localImageUrl(resolved.path)
    return null
  }

  const html = multiBlock ? renderHtml(raw, { emojiNames }).body : raw
  const sanitized = sanitizeForEditorHtml(html, { mode: 'all', resolveImgSrc })
  const result = isVisiblyEmptyBlockHtml(sanitized) ? '' : sanitized

  if (renderCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = renderCache.keys().next().value
    if (oldest !== undefined) renderCache.delete(oldest)
  }
  renderCache.set(key, result)
  return result
}
