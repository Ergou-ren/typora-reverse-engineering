// Workspace search panel (§6.3, ADR 0005 §2.5, ADR 0009 §2.6, ADR 0016 §2.4):
// input + case/regex/word toggles, debounced on-demand Markdown scanning merged
// with SQLite FTS5 & annotation search for opened PDFs and EPUBs.
import { t, tn } from '../../i18n'
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Icon,
  MarkdownBadgeIcon,
  Search,
  X,
} from '../../ui/Icon'
import { EmptyState } from '../../ui/EmptyState'
import { activeScopes, runCommand } from '../../commands'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeDesc } from '@codemirror/state'
import { platform } from '../../platform'
import { flashAt } from '../../modules/markdown/searchFlash'
import type { CardManager } from '../cardManager'
import type { CardEvent, CardInstance } from '../types'
import { isMarkdownCard } from '../markdownGuard'
import { getUi, subscribeUi } from '../uiStore'
import { useSyncExternalStore } from 'react'
import {
  searchDoc,
  searchText,
  isPathInsideWorkspace,
  normalizeSearchPath,
  mergeResults,
  countTotals,
  clipLine,
  fileDisplayName,
  fileRelativeDir,
  pdfResultsToFileResults,
  epubResultsToFileResults,
  resolveMarkdownMatchInDoc,
  searchRegexError,
  type FileResult,
  type LineMatch,
  type SearchOptions,
  type MatchRange,
} from './searchModel'

const OPEN_REFRESH_COALESCE_MS = 30

type TrackedChanges = ChangeDesc | 'reset' | null

function appendChanges(previous: TrackedChanges, next: ChangeDesc | null): TrackedChanges {
  if (previous === 'reset' || !next) return 'reset'
  if (!previous) return next
  return previous.newLength === next.length ? previous.composeDesc(next) : 'reset'
}

let requestCounter = 0

export function SearchPanel(props: { manager: CardManager }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const [query, setQuery] = useState('')
  const [opts, setOpts] = useState<SearchOptions>({
    caseSensitive: false,
    regex: false,
    wholeWord: false,
  })
  const [diskResults, setDiskResults] = useState<FileResult[]>([])
  const [pdfResults, setPdfResults] = useState<FileResult[]>([])
  const [epubResults, setEpubResults] = useState<FileResult[]>([])
  const [done, setDone] = useState<{ truncated: boolean } | null>(null)
  const [pdfMeta, setPdfMeta] = useState<{ truncated: boolean; regexSkipped: boolean } | null>(null)
  const [epubMeta, setEpubMeta] = useState<{ truncated: boolean; regexSkipped: boolean } | null>(
    null,
  )
  const [error, setError] = useState<
    { kind: 'regex'; reason: string } | { kind: 'backend'; message: string } | null
  >(null)
  const [collapseState, setCollapseState] = useState<{ query: string; paths: Set<string> }>(() => ({
    query: '',
    paths: new Set(),
  }))
  const [activeHitState, setActiveHitState] = useState<{ query: string; key: string | null }>(
    () => ({ query: '', key: null }),
  )
  const inputRef = useRef<HTMLInputElement>(null)
  const activeRequest = useRef(0)
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const openRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const openDirtyWhileHidden = useRef(false)
  const prevOpenPathsRef = useRef<Set<string>>(new Set())
  const pendingDiskRecheckPathsRef = useRef<Set<string>>(new Set())
  const diskRecheckSeqRef = useRef<Map<string, number>>(new Map())
  const supersededPathsRef = useRef<Set<string>>(new Set())
  const cardChangeDescRef = useRef<Map<CardInstance, TrackedChanges>>(new Map())
  const unmountedRef = useRef(false)
  const [openVersion, setOpenVersion] = useState(0)

  const root = ui.workspaceRoot
  const trimmedQuery = query.trim()
  const panelVisible = ui.sidebarOpen && !ui.focusMode
  const trimmedQueryRef = useRef(trimmedQuery)
  const panelVisibleRef = useRef(panelVisible)
  const optsRef = useRef(opts)
  const rootRef = useRef(root)

  useEffect(() => {
    trimmedQueryRef.current = trimmedQuery
    panelVisibleRef.current = panelVisible
    optsRef.current = opts
    rootRef.current = root
  }, [trimmedQuery, panelVisible, opts, root])

  const recheckDiskPaths = useCallback(
    (paths: Iterable<string>) => {
      const q = trimmedQueryRef.current
      const o = optsRef.current
      const curRoot = rootRef.current
      if (!q || !curRoot || searchRegexError(q, o)) return
      const reqId = activeRequest.current
      for (const path of paths) {
        if (!isPathInsideWorkspace(path, curRoot)) continue
        supersededPathsRef.current.add(normalizeSearchPath(path))
        if (!panelVisibleRef.current) {
          pendingDiskRecheckPathsRef.current.add(path)
          continue
        }
        const seq = (diskRecheckSeqRef.current.get(path) ?? 0) + 1
        diskRecheckSeqRef.current.set(path, seq)
        void platform
          .readTextFile(path)
          .then((text) => {
            if (
              unmountedRef.current ||
              activeRequest.current !== reqId ||
              diskRecheckSeqRef.current.get(path) !== seq
            ) {
              return
            }
            const norm = normalizeSearchPath(path)
            if (
              props.manager.cards.some(
                (c) =>
                  isMarkdownCard(c) && c.path() !== null && normalizeSearchPath(c.path()!) === norm,
              )
            ) {
              return
            }
            const hit = searchText(path, text, q, o)
            if (hit) {
              const diskHit: FileResult = { ...hit, source: 'disk' }
              setDiskResults((prev) => [
                ...prev.filter((r) => normalizeSearchPath(r.path) !== norm),
                diskHit,
              ])
            } else {
              setDiskResults((prev) =>
                prev.some((r) => normalizeSearchPath(r.path) === norm)
                  ? prev.filter((r) => normalizeSearchPath(r.path) !== norm)
                  : prev,
              )
            }
          })
          .catch(() => {
            if (
              unmountedRef.current ||
              activeRequest.current !== reqId ||
              diskRecheckSeqRef.current.get(path) !== seq
            ) {
              return
            }
            const norm = normalizeSearchPath(path)
            setDiskResults((prev) =>
              prev.some((r) => normalizeSearchPath(r.path) === norm)
                ? prev.filter((r) => normalizeSearchPath(r.path) !== norm)
                : prev,
            )
          })
      }
    },
    [props.manager],
  )

  const refreshOpenNow = useCallback(() => {
    if (openRefreshTimer.current) {
      clearTimeout(openRefreshTimer.current)
      openRefreshTimer.current = null
    }
    openDirtyWhileHidden.current = false
    if (!unmountedRef.current) setOpenVersion((v) => v + 1)
  }, [])

  const scheduleOpenRefresh = useCallback(() => {
    if (!trimmedQueryRef.current) return
    if (!panelVisibleRef.current) {
      openDirtyWhileHidden.current = true
      return
    }
    if (openRefreshTimer.current) clearTimeout(openRefreshTimer.current)
    openRefreshTimer.current = setTimeout(() => {
      openRefreshTimer.current = null
      if (!unmountedRef.current) setOpenVersion((v) => v + 1)
    }, OPEN_REFRESH_COALESCE_MS)
  }, [])

  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
      if (openRefreshTimer.current) {
        clearTimeout(openRefreshTimer.current)
        openRefreshTimer.current = null
      }
    }
  }, [])

  // When the panel becomes visible again after edits or card closes occurred
  // while collapsed or in Focus Mode, refresh open-card and departed-disk hits.
  useEffect(() => {
    if (!panelVisible || !trimmedQuery) return
    if (openDirtyWhileHidden.current) {
      refreshOpenNow()
    }
    if (pendingDiskRecheckPathsRef.current.size > 0) {
      const pending = Array.from(pendingDiskRecheckPathsRef.current)
      pendingDiskRecheckPathsRef.current.clear()
      recheckDiskPaths(pending)
    }
  }, [panelVisible, trimmedQuery, refreshOpenNow, recheckDiskPaths])

  // Follow open Markdown card lifecycle and idle content updates (Issue #224).
  // Subscribing per card lets us ignore the synchronous clean->dirty event on
  // the first keystroke and react only to MarkdownCard's 300ms idle events
  // ('words' / 'structure') or path changes — zero per-keystroke doc scans and
  // zero workspace disk rescans (ADR 0001 §6). When a card closes or Save-As
  // moves it off a workspace path, re-check only that affected file on disk.
  useEffect(() => {
    const cardUnsubs = new Map<CardInstance, () => void>()
    const cardDocUnsubs = new Map<CardInstance, () => void>()

    const syncCardListeners = (notifyIfActive: boolean) => {
      const current = new Set<CardInstance>()
      const nextOpenPaths = new Set<string>()
      const nextOpenNormPaths = new Set<string>()
      for (const card of props.manager.cards) {
        if (!isMarkdownCard(card)) continue
        current.add(card)
        const p = card.path()
        if (p) {
          nextOpenPaths.add(p)
          nextOpenNormPaths.add(normalizeSearchPath(p))
        }
        if (!cardUnsubs.has(card) && typeof card.onChange === 'function') {
          const unsub = card.onChange((e: CardEvent) => {
            if (e.type === 'path') {
              syncCardListeners(true)
              return
            }
            if (e.type !== 'words' && e.type !== 'structure') return
            scheduleOpenRefresh()
          })
          cardUnsubs.set(card, unsub)
        }
        if (!cardDocUnsubs.has(card) && typeof card.onDocChanges === 'function') {
          const unsubDoc = card.onDocChanges((desc) => {
            if (!trimmedQueryRef.current || !panelVisibleRef.current) return
            const prev = cardChangeDescRef.current.get(card)
            if (prev !== undefined) cardChangeDescRef.current.set(card, appendChanges(prev, desc))
          })
          cardDocUnsubs.set(card, unsubDoc)
        }
      }
      for (const [card, unsub] of Array.from(cardUnsubs.entries())) {
        if (!current.has(card)) {
          unsub()
          cardUnsubs.delete(card)
        }
      }
      for (const [card, unsubDoc] of Array.from(cardDocUnsubs.entries())) {
        if (!current.has(card)) {
          unsubDoc()
          cardDocUnsubs.delete(card)
          cardChangeDescRef.current.delete(card)
        }
      }

      const departedPaths: string[] = []
      for (const prevPath of prevOpenPathsRef.current) {
        if (!nextOpenPaths.has(prevPath)) departedPaths.push(prevPath)
      }
      prevOpenPathsRef.current = nextOpenPaths

      if (nextOpenPaths.size > 0) {
        for (const p of nextOpenPaths) {
          if (trimmedQueryRef.current) {
            supersededPathsRef.current.add(normalizeSearchPath(p))
          }
          pendingDiskRecheckPathsRef.current.delete(p)
          // Invalidate any in-flight disk re-check for a path that just opened.
          if (diskRecheckSeqRef.current.has(p)) {
            diskRecheckSeqRef.current.set(p, (diskRecheckSeqRef.current.get(p) ?? 0) + 1)
          }
        }
        setDiskResults((prev) =>
          prev.some((r) => nextOpenNormPaths.has(normalizeSearchPath(r.path)))
            ? prev.filter((r) => !nextOpenNormPaths.has(normalizeSearchPath(r.path)))
            : prev,
        )
      }

      if (notifyIfActive) {
        if (departedPaths.length > 0) recheckDiskPaths(departedPaths)
        scheduleOpenRefresh()
      }
    }

    syncCardListeners(false)
    const unsubManager = props.manager.onChange?.(() => syncCardListeners(true))
    return () => {
      unsubManager?.()
      for (const unsub of cardUnsubs.values()) unsub()
      cardUnsubs.clear()
      for (const unsubDoc of cardDocUnsubs.values()) unsubDoc()
      cardDocUnsubs.clear()
    }
  }, [props.manager, scheduleOpenRefresh, recheckDiskPaths])

  // Focus on mount (the panel often mounts BECAUSE search.focus fired).
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  // search.focus bumps searchFocusVersion → focus the input.
  const lastFocusVersion = useRef(ui.searchFocusVersion)
  useEffect(() => {
    if (ui.searchFocusVersion !== lastFocusVersion.current) {
      lastFocusVersion.current = ui.searchFocusVersion
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [ui.searchFocusVersion])

  useEffect(() => {
    const unResult = platform.onSearchResult((p) => {
      if (p.requestId !== activeRequest.current) return
      const normPath = normalizeSearchPath(p.path)
      // Never let a late-arriving disk hit resurrect matches for a path already
      // taken over by an open Markdown card or single-file disk recheck in this
      // query (Issue #224).
      if (supersededPathsRef.current.has(normPath)) return
      if (
        props.manager.cards.some(
          (c) =>
            isMarkdownCard(c) && c.path() !== null && normalizeSearchPath(c.path()!) === normPath,
        )
      ) {
        supersededPathsRef.current.add(normPath)
        return
      }
      setDiskResults((prev) => [
        ...prev.filter((r) => normalizeSearchPath(r.path) !== normPath),
        {
          path: p.path,
          source: 'disk',
          matches: p.matches.map((m) => ({
            line: m.line,
            lineNumber: m.lineNumber,
            ranges: m.ranges.map(([start, end]) => ({ start, end })),
            clippedStart: Boolean(m.clippedStart ?? m.clipped),
            clippedEnd: Boolean(m.clippedEnd),
            ...(m.snippetOffset !== undefined ? { snippetOffset: m.snippetOffset } : {}),
          })),
          totalInFile: p.totalInFile ?? p.total ?? 0,
        },
      ])
    })
    const unDone = platform.onSearchDone((p) => {
      if (p.requestId !== activeRequest.current) return
      setDone({ truncated: p.truncated })
    })
    const unError = platform.onSearchError((p) => {
      if (p.requestId !== activeRequest.current) return
      setDiskResults([])
      setPdfResults([])
      setEpubResults([])
      setPdfMeta(null)
      setEpubMeta(null)
      setDone(null)
      setError({ kind: 'backend', message: p.error })
    })
    return () => {
      unResult()
      unDone()
      unError()
    }
  }, [props.manager])

  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    debounceTimer.current = setTimeout(() => {
      const trimmed = query.trim()
      const id = ++requestCounter
      activeRequest.current = id
      pendingDiskRecheckPathsRef.current.clear()
      supersededPathsRef.current.clear()
      setDiskResults([])
      setPdfResults([])
      setEpubResults([])
      setDone(null)
      setPdfMeta(null)
      setEpubMeta(null)
      setError(null)
      if (!trimmed) return
      const invalidReason = searchRegexError(trimmed, opts)
      if (invalidReason) {
        setError({ kind: 'regex', reason: invalidReason })
        return
      }
      if (root) {
        const excludePaths = props.manager.cards
          .filter(isMarkdownCard)
          .map((c) => c.path())
          .filter((p): p is string => !!p)
        for (const p of excludePaths) supersededPathsRef.current.add(normalizeSearchPath(p))
        void platform.searchWorkspace(id, root, trimmed, opts, excludePaths).catch(() => {})
      }
      void platform
        .metadataSearchPdf(trimmed, opts)
        .then((res) => {
          if (activeRequest.current !== id) return
          setPdfResults(pdfResultsToFileResults(res.results))
          setPdfMeta({ truncated: res.truncated, regexSkipped: res.regexSkipped })
        })
        .catch(() => {})
      void platform
        .metadataSearchEpub(trimmed, opts)
        .then((res) => {
          if (activeRequest.current !== id) return
          setEpubResults(epubResultsToFileResults(res.results))
          setEpubMeta({ truncated: res.truncated, regexSkipped: res.regexSkipped })
        })
        .catch(() => {})
    }, 200)
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current)
    }
  }, [query, opts, root, props.manager])

  const openState = useMemo(() => {
    const openResults: FileResult[] = []
    const openMarkdownPaths = new Set<string>()
    const snapshotDocs = new Map<CardInstance, unknown>()
    for (const card of props.manager.cards) {
      if (!isMarkdownCard(card)) continue
      const path = card.path()
      if (!path) continue
      openMarkdownPaths.add(path)
      if (!trimmedQuery || !panelVisible) continue
      snapshotDocs.set(card, card.view.state.doc)
      const r = searchDoc(path, card.view.state.doc, trimmedQuery, opts)
      if (r) openResults.push(r)
    }
    return { openResults, openMarkdownPaths, snapshotDocs, version: openVersion }
  }, [trimmedQuery, opts, props.manager, panelVisible, openVersion])

  // Reset per-card ChangeDesc accumulators once each snapshot commits so
  // subsequent edits map cleanly from that snapshot without accessing refs in render.
  useEffect(() => {
    for (const [card, snapDoc] of openState.snapshotDocs) {
      if (isMarkdownCard(card) && card.view.state.doc === snapDoc) {
        cardChangeDescRef.current.set(card, null)
      }
    }
  }, [openState])

  const results = useMemo(
    () =>
      error
        ? []
        : mergeResults(
            openState.openResults,
            diskResults,
            pdfResults,
            epubResults,
            openState.openMarkdownPaths,
          ),
    [error, openState, diskResults, pdfResults, epubResults],
  )
  const totals = countTotals(results)
  const showRegexPdfNotice =
    (opts.regex || Boolean(pdfMeta?.regexSkipped) || Boolean(epubMeta?.regexSkipped)) && !error
  const searchSettled =
    trimmedQuery.length > 0 &&
    !error &&
    (root ? done !== null : pdfMeta !== null && epubMeta !== null)

  const openAt = (file: FileResult, match: LineMatch): void => {
    const clickQuery = query.trim()
    const clickOpts = opts
    void (async () => {
      // Opening can outlive the result list. Keep mapping from the clicked
      // snapshot even when a refresh resets the panel's change accumulator.
      const origin =
        file.source === 'open'
          ? Array.from(openState.snapshotDocs.keys()).find((c) => c.path() === file.path)
          : undefined
      let tracked = origin ? cardChangeDescRef.current.get(origin) : undefined
      const unsubscribe = isMarkdownCard(origin)
        ? origin.onDocChanges((desc) => {
            if (tracked !== undefined) tracked = appendChanges(tracked, desc)
          })
        : undefined
      let card: CardInstance | null
      try {
        card = await props.manager.open(file.path, { mode: 'split' })
      } finally {
        unsubscribe?.()
      }
      if (!card || unmountedRef.current) return
      if (
        tracked === 'reset' ||
        (file.source === 'open' && (origin !== card || tracked === undefined))
      ) {
        refreshOpenNow()
        return
      }
      if (file.source === 'pdf') {
        if (match.matchKind === 'annotation' && match.annotationId) {
          card.locate?.({ annotationId: match.annotationId, page: match.lineNumber })
        } else {
          card.locate?.({
            page: match.lineNumber,
            searchHighlight: {
              query: clickQuery,
              caseSensitive: clickOpts.caseSensitive,
              wholeWord: clickOpts.wholeWord,
            },
          })
        }
        card.focus()
        return
      }
      if (file.source === 'epub') {
        const spineIndex = match.spineIndex ?? Math.max(0, match.lineNumber - 1)
        if (match.matchKind === 'annotation' && match.annotationId) {
          card.locate?.({ annotationId: match.annotationId, spineIndex })
        } else {
          card.locate?.({
            spineIndex,
            searchHighlight: {
              query: clickQuery,
              caseSensitive: clickOpts.caseSensitive,
              wholeWord: clickOpts.wholeWord,
            },
          })
        }
        card.focus()
        return
      }
      if (isMarkdownCard(card)) {
        const resolved = resolveMarkdownMatchInDoc(
          card.view.state.doc,
          match,
          clickQuery,
          clickOpts,
          tracked,
        )
        if (!resolved) {
          // Stale result clicked before idle refresh: refresh immediately
          // without mutating selection, flashing wrong text, or throwing.
          if (!unmountedRef.current) {
            if (file.source === 'disk') {
              setDiskResults((prev) => prev.filter((r) => r.path !== file.path))
            }
            refreshOpenNow()
          }
          return
        }
        card.view.dispatch({
          selection: { anchor: resolved.from, head: resolved.to },
          scrollIntoView: true,
        })
        card.focus()
        flashAt(card.view, resolved.from, resolved.to)
        if (resolved.relocated && !unmountedRef.current) {
          refreshOpenNow()
        }
      } else {
        card.locate?.({ line: match.lineNumber })
        card.focus()
      }
    })()
  }

  const collapsedPaths = useMemo(
    () => (collapseState.query === trimmedQuery ? collapseState.paths : new Set<string>()),
    [collapseState, trimmedQuery],
  )
  const activeHitKey = activeHitState.query === trimmedQuery ? activeHitState.key : null
  const allCollapsed = results.length > 0 && results.every((r) => collapsedPaths.has(r.path))

  const toggleFileCollapsed = (path: string) => {
    setCollapseState((prev) => {
      const base = prev.query === trimmedQuery ? prev.paths : new Set<string>()
      const next = new Set(base)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return { query: trimmedQuery, paths: next }
    })
  }

  const toggleAllCollapsed = () => {
    if (allCollapsed) {
      setCollapseState({ query: trimmedQuery, paths: new Set() })
    } else {
      setCollapseState({ query: trimmedQuery, paths: new Set(results.map((r) => r.path)) })
    }
  }

  const toggle = (key: keyof SearchOptions, label: string, active: boolean, tip: string) => (
    <button
      key={key}
      type="button"
      className={`wb-searchtoggle ${active ? 'active' : ''}`}
      title={tip}
      aria-pressed={active}
      onClick={() => setOpts((o) => ({ ...o, [key]: !o[key] }))}
    >
      {label}
    </button>
  )

  return (
    <div className="wb-searchpanel">
      <div className="wb-searchbar">
        <div className={`wb-searchbox ${trimmedQuery ? 'has-query' : ''}`.trim()}>
          <span className="wb-searchbox-icon" aria-hidden="true">
            <Icon icon={Search} size={13} />
          </span>
          <input
            ref={inputRef}
            className="wb-searchinput"
            placeholder={t('search.placeholder')}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query.length > 0 && (
            <button
              type="button"
              className="wb-searchclear"
              title={t('empty.search.clearQuery')}
              aria-label={t('empty.search.clearQuery')}
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
            >
              <Icon icon={X} size={10} />
            </button>
          )}
          <div className="wb-searchtoggles">
            {toggle('caseSensitive', 'Aa', opts.caseSensitive, t('search.matchCase'))}
            {toggle('regex', '.*', opts.regex, t('search.regex'))}
            {toggle('wholeWord', 'W', opts.wholeWord, t('search.wholeWord'))}
          </div>
        </div>
      </div>
      {error ? (
        <div className="wb-searchsummary" role="alert">
          <span className="wb-searcherror">
            {error.kind === 'regex'
              ? t('search.invalidRegex', { reason: error.reason })
              : t('search.failed', { message: error.message })}
          </span>
        </div>
      ) : (
        trimmedQuery &&
        (root || results.length > 0 || pdfMeta || epubMeta) && (
          <div className="wb-searchsummary">
            <span className="wb-searchsummary-text">
              {t('search.summary', {
                files: tn('unit.files', totals.files),
                matches: tn('unit.matches', totals.matches),
              })}
              {(done?.truncated || pdfMeta?.truncated || epubMeta?.truncated) &&
                t('search.truncated')}
            </span>
            {results.length > 0 && (
              <button type="button" className="wb-search-collapseall" onClick={toggleAllCollapsed}>
                {allCollapsed ? t('search.expandAll') : t('search.collapseAll')}
              </button>
            )}
          </div>
        )
      )}
      <div className="wb-searchdiv" />
      {showRegexPdfNotice && (
        <div className="wb-searchnotice" role="status">
          {t('search.regexExcludesPdf')}
        </div>
      )}
      {!root && !trimmedQuery && (
        <EmptyState
          variant="panel"
          className="wb-searchempty"
          icon={FolderOpen}
          description={t('search.openFolderFirst')}
          action={{
            label: t('cmd.workspace.openFolder'),
            onClick: () =>
              runCommand('workspace.openFolder', { editor: null, card: null }, activeScopes()),
          }}
        />
      )}
      {root && !trimmedQuery && !error && (
        <div className="wb-search-idle" data-testid="search-idle">
          <div className="wb-search-idle-ico" aria-hidden="true">
            <Icon icon={Search} size={18} />
          </div>
          <div className="wb-search-idle-title">{t('search.idleTitle')}</div>
          <div className="wb-searchhint wb-search-idle-desc">{t('search.pdfScopeHint')}</div>
          <div className="wb-search-idle-chips" aria-hidden="true">
            <span className="wb-search-idle-chip">{`Aa ${t('search.chipCase')}`}</span>
            <span className="wb-search-idle-chip">{`.* ${t('search.chipRegex')}`}</span>
            <span className="wb-search-idle-chip">{`W ${t('search.chipWord')}`}</span>
          </div>
        </div>
      )}
      {searchSettled && results.length === 0 && (
        <EmptyState
          variant="panel"
          className="wb-searchempty"
          icon={Search}
          title={t('empty.search.noResultsTitle')}
          description={t('empty.search.noResultsDesc')}
          action={{
            label: t('empty.search.clearQuery'),
            onClick: () => {
              setQuery('')
              inputRef.current?.focus()
            },
          }}
        />
      )}
      {results.length > 0 && (
        <div className="wb-searchresults">
          {results.map((r) => {
            const isCollapsed = collapsedPaths.has(r.path)
            const isReader = r.source === 'pdf' || r.source === 'epub'
            const relDir = fileRelativeDir(r.path, root)
            return (
              <div
                key={r.path}
                className={`wb-searchfile ${isCollapsed ? 'collapsed' : ''}`.trim()}
                data-source={r.source}
              >
                <button
                  type="button"
                  className="wb-searchfilename"
                  title={r.path}
                  aria-expanded={!isCollapsed}
                  onClick={() => toggleFileCollapsed(r.path)}
                >
                  <span className="wb-searchfile-caret" aria-hidden="true">
                    <Icon icon={isCollapsed ? ChevronRight : ChevronDown} size={11} />
                  </span>
                  <span
                    className={`wb-searchfile-icon ${isReader ? 'is-reader' : 'is-md'}`}
                    aria-hidden="true"
                  >
                    {isReader ? (
                      <Icon icon={BookOpen} size={13} />
                    ) : (
                      <MarkdownBadgeIcon size={13} />
                    )}
                  </span>
                  <span className="wb-searchfile-base">{fileDisplayName(r.path)}</span>
                  {relDir && <span className="wb-searchfilepath">{relDir}</span>}
                  <span className="wb-searchfile-count">{r.totalInFile}</span>
                </button>
                {!isCollapsed && (
                  <>
                    {r.matches.map((m, i) => {
                      const clipped =
                        r.source === 'open' ||
                        (r.source === 'disk' &&
                          !m.clippedStart &&
                          !m.clippedEnd &&
                          m.line.length > 300)
                          ? clipLine(m.line, m.ranges)
                          : {
                              line: m.line,
                              lineNumber: m.lineNumber,
                              ranges: m.ranges,
                              clippedStart: Boolean(m.clippedStart),
                              clippedEnd: Boolean(m.clippedEnd),
                            }
                      const isPdf = r.source === 'pdf'
                      const isEpub = r.source === 'epub'
                      const isAnnot = (isPdf || isEpub) && m.matchKind === 'annotation'
                      const epubChapterLabel = isEpub
                        ? m.chapterTitle ||
                          t('search.epubChapter', { chapter: (m.spineIndex ?? 0) + 1 })
                        : ''
                      const hitKey = `${r.path}:${m.lineNumber}:${m.matchKind ?? ''}:${m.annotationId ?? ''}:${i}`
                      const isActive = activeHitKey === hitKey
                      return (
                        <div
                          key={i}
                          className={`wb-searchmatch ${isAnnot ? 'wb-searchmatch-annot' : ''} ${isActive ? 'active' : ''}`.trim()}
                          onClick={() => {
                            setActiveHitState({ query: trimmedQuery, key: hitKey })
                            openAt(r, m)
                          }}
                        >
                          <div className="wb-searchmatch-meta">
                            <span
                              className={
                                isEpub
                                  ? 'wb-searchlineno wb-searchchapter'
                                  : isPdf
                                    ? 'wb-searchlineno wb-searchpage'
                                    : 'wb-searchlineno'
                              }
                              title={isEpub ? epubChapterLabel : undefined}
                            >
                              {isPdf
                                ? t('search.pdfPage', { page: m.lineNumber })
                                : isEpub
                                  ? epubChapterLabel
                                  : m.lineNumber}
                            </span>
                            <span className="wb-searchmatch-badges">
                              {isAnnot && (
                                <span
                                  className="wb-searchannoticon"
                                  title={t('search.pdfAnnotationHit')}
                                  aria-label={t('search.pdfAnnotationHit')}
                                >
                                  {t('search.annotBadge')}
                                </span>
                              )}
                              {isActive && (
                                <span className="wb-searchmatch-arrow" aria-hidden="true">
                                  <Icon icon={ArrowUpRight} size={11} />
                                </span>
                              )}
                            </span>
                          </div>
                          <span className="wb-searchlinetext">
                            {clipped.clippedStart && '…'}
                            <HighlightedLine line={clipped.line} ranges={clipped.ranges} />
                            {clipped.clippedEnd && '…'}
                          </span>
                        </div>
                      )
                    })}
                    <MoreMatches result={r} />
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function MoreMatches({ result }: { result: FileResult }) {
  const shown =
    result.source === 'open' || result.source === 'disk'
      ? result.matches.reduce((n, m) => n + Math.max(1, m.ranges.length), 0)
      : result.matches.length
  const remaining = result.totalInFile - shown
  return remaining > 0 ? (
    <div className="wb-searchmore">{tn('unit.moreMatches', remaining)}</div>
  ) : null
}

function HighlightedLine(props: { line: string; ranges: MatchRange[] }) {
  const parts: React.ReactNode[] = []
  let pos = 0
  const sorted = [...props.ranges].sort((a, b) => a.start - b.start)
  sorted.forEach((r, i) => {
    if (r.start > pos) parts.push(props.line.slice(pos, r.start))
    parts.push(
      <mark key={i} className="wb-searchhit">
        {props.line.slice(r.start, r.end)}
      </mark>,
    )
    pos = Math.max(pos, r.end)
  })
  if (pos < props.line.length) parts.push(props.line.slice(pos))
  return <>{parts}</>
}
