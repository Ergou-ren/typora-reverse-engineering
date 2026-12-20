// Workspace search panel (§6.3, ADR 0005 §2.5, ADR 0009 §2.6, ADR 0016 §2.4):
// input + case/regex/word toggles, debounced on-demand Markdown scanning merged
// with SQLite FTS5 & annotation search for opened PDFs and EPUBs.
import { t, tn } from '../../i18n'
import { FolderOpen, Icon, MessageSquare, Search } from '../../ui/Icon'
import { EmptyState } from '../../ui/EmptyState'
import { activeScopes, runCommand } from '../../commands'
import { useEffect, useMemo, useRef, useState } from 'react'
import { platform } from '../../platform'
import { flashAt } from '../../modules/markdown/searchFlash'
import type { CardManager } from '../cardManager'
import { isMarkdownCard } from '../markdownGuard'
import { getUi, subscribeUi } from '../uiStore'
import { useSyncExternalStore } from 'react'
import {
  searchText,
  mergeResults,
  countTotals,
  clipLine,
  fileDisplayName,
  pdfResultsToFileResults,
  epubResultsToFileResults,
  searchRegexError,
  type FileResult,
  type LineMatch,
  type SearchOptions,
  type MatchRange,
} from './searchModel'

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
  const inputRef = useRef<HTMLInputElement>(null)
  const activeRequest = useRef(0)
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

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

  const root = ui.workspaceRoot

  useEffect(() => {
    const unResult = platform.onSearchResult((p) => {
      if (p.requestId !== activeRequest.current) return
      setDiskResults((prev) => [
        ...prev.filter((r) => r.path !== p.path),
        {
          path: p.path,
          source: 'disk',
          matches: p.matches.map((m) => ({
            line: m.line,
            lineNumber: m.lineNumber,
            ranges: m.ranges.map(([start, end]) => ({ start, end })),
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
  }, [])

  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    debounceTimer.current = setTimeout(() => {
      const trimmed = query.trim()
      const id = ++requestCounter
      activeRequest.current = id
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

  const trimmedQuery = query.trim()
  const openResults = useMemo(() => {
    const out: FileResult[] = []
    if (!trimmedQuery) return out
    for (const card of props.manager.cards) {
      const path = card.path()
      if (!path || !isMarkdownCard(card)) continue
      const r = searchText(path, card.view.state.doc.toString(), trimmedQuery, opts)
      if (r) out.push(r)
    }
    return out
  }, [trimmedQuery, opts, props.manager])

  const results = useMemo(
    () => (error ? [] : mergeResults(openResults, diskResults, pdfResults, epubResults)),
    [error, openResults, diskResults, pdfResults, epubResults],
  )
  const totals = countTotals(results)
  const showRegexPdfNotice =
    (opts.regex || Boolean(pdfMeta?.regexSkipped) || Boolean(epubMeta?.regexSkipped)) && !error
  const searchSettled =
    trimmedQuery.length > 0 &&
    !error &&
    (root ? done !== null : pdfMeta !== null && epubMeta !== null)

  const openAt = (file: FileResult, match: LineMatch): void => {
    const range: MatchRange = match.ranges[0] ?? { start: 0, end: 0 }
    void (async () => {
      const card = await props.manager.open(file.path, { mode: 'split' })
      if (!card) return
      if (file.source === 'pdf') {
        if (match.matchKind === 'annotation' && match.annotationId) {
          card.locate?.({ annotationId: match.annotationId, page: match.lineNumber })
        } else {
          card.locate?.({
            page: match.lineNumber,
            searchHighlight: {
              query: query.trim(),
              caseSensitive: opts.caseSensitive,
              wholeWord: opts.wholeWord,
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
              query: query.trim(),
              caseSensitive: opts.caseSensitive,
              wholeWord: opts.wholeWord,
            },
          })
        }
        card.focus()
        return
      }
      if (isMarkdownCard(card)) {
        const doc = card.view.state.doc
        const line = doc.line(Math.min(match.lineNumber, doc.lines))
        const pos = line.from + range.start
        const end = Math.min(line.from + range.end, line.to)
        card.view.dispatch({ selection: { anchor: pos, head: end }, scrollIntoView: true })
        card.focus()
        flashAt(card.view, pos, end)
      } else {
        card.locate?.({ line: match.lineNumber })
        card.focus()
      }
    })()
  }

  const toggle = (key: keyof SearchOptions, label: string, active: boolean, tip: string) => (
    <button
      key={key}
      className={`wb-searchtoggle ${active ? 'active' : ''}`}
      title={tip}
      onClick={() => setOpts((o) => ({ ...o, [key]: !o[key] }))}
    >
      {label}
    </button>
  )

  return (
    <div className="wb-searchpanel">
      <div className="wb-searchbar">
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
        <div className="wb-searchtoggles">
          {toggle('caseSensitive', 'Aa', opts.caseSensitive, t('search.matchCase'))}
          {toggle('regex', '.*', opts.regex, t('search.regex'))}
          {toggle('wholeWord', '⌈w⌉', opts.wholeWord, t('search.wholeWord'))}
        </div>
      </div>
      <div className="wb-searchhint">{t('search.pdfScopeHint')}</div>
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
            {t('search.summary', {
              files: tn('unit.files', totals.files),
              matches: tn('unit.matches', totals.matches),
            })}
            {(done?.truncated || pdfMeta?.truncated || epubMeta?.truncated) &&
              t('search.truncated')}
          </div>
        )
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
      <div className="wb-searchresults">
        {results.map((r) => (
          <div key={r.path} className="wb-searchfile" data-source={r.source}>
            <div className="wb-searchfilename" title={r.path}>
              {fileDisplayName(r.path)}
              <span className="wb-searchfilepath"> {r.path}</span>
            </div>
            {r.matches.map((m, i) => {
              const clipped =
                r.source === 'open'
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
                ? m.chapterTitle || t('search.epubChapter', { chapter: (m.spineIndex ?? 0) + 1 })
                : ''
              return (
                <div
                  key={i}
                  className={`wb-searchmatch ${isAnnot ? 'wb-searchmatch-annot' : ''}`}
                  onClick={() => openAt(r, m)}
                >
                  <span
                    className={isEpub ? 'wb-searchlineno wb-searchchapter' : 'wb-searchlineno'}
                    title={isEpub ? epubChapterLabel : undefined}
                  >
                    {isPdf
                      ? t('search.pdfPage', { page: m.lineNumber })
                      : isEpub
                        ? epubChapterLabel
                        : m.lineNumber}
                  </span>
                  {isAnnot && (
                    <span
                      className="wb-searchannoticon"
                      title={t('search.pdfAnnotationHit')}
                      aria-label={t('search.pdfAnnotationHit')}
                    >
                      <AnnotationIcon />
                    </span>
                  )}
                  <span className="wb-searchlinetext">
                    {clipped.clippedStart && '…'}
                    <HighlightedLine line={clipped.line} ranges={clipped.ranges} />
                    {clipped.clippedEnd && '…'}
                  </span>
                </div>
              )
            })}
            {r.totalInFile > r.matches.length && (
              <div className="wb-searchmore">
                {tn('unit.moreMatches', r.totalInFile - r.matches.length)}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function AnnotationIcon() {
  return <Icon icon={MessageSquare} size={12} />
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
