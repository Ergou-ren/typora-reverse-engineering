// Workspace search panel (§6.3): input + case/regex/word toggles, debounced
// on-demand scanning. Open documents are searched over their in-memory text
// and excluded from the Rust disk scan; results merge into one grouped list.
import { t, tn } from '../../i18n'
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
  type FileResult,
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
  const [done, setDone] = useState<{ truncated: boolean; error?: string } | null>(null)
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
      setDone({ truncated: p.truncated, error: p.error })
    })
    return () => {
      unResult()
      unDone()
    }
  }, [])

  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    debounceTimer.current = setTimeout(() => {
      const trimmed = query.trim()
      if (!trimmed || !root) {
        setDiskResults([])
        setDone(null)
        activeRequest.current = ++requestCounter
        return
      }
      const id = ++requestCounter
      activeRequest.current = id
      setDiskResults([])
      setDone(null)
      const excludePaths = props.manager.cards
        .filter(isMarkdownCard)
        .map((c) => c.path())
        .filter((p): p is string => !!p)
      void platform.searchWorkspace(id, root, trimmed, opts, excludePaths).catch(() => {})
    }, 200)
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current)
    }
  }, [query, opts, root, props.manager])

  const openResults = useMemo(() => {
    const out: FileResult[] = []
    if (!query.trim()) return out
    for (const card of props.manager.cards) {
      const path = card.path()
      if (!path || !isMarkdownCard(card)) continue
      const r = searchText(path, card.view.state.doc.toString(), query, opts)
      if (r) out.push(r)
    }
    return out
  }, [query, opts, props.manager])

  const results = useMemo(() => mergeResults(openResults, diskResults), [openResults, diskResults])
  const totals = countTotals(results)

  const openAt = (path: string, lineNumber: number, range: MatchRange): void => {
    void (async () => {
      const card = await props.manager.open(path, { mode: 'split' })
      if (!card) return
      if (isMarkdownCard(card)) {
        const doc = card.view.state.doc
        const line = doc.line(Math.min(lineNumber, doc.lines))
        const pos = line.from + range.start
        const end = Math.min(line.from + range.end, line.to)
        card.view.dispatch({ selection: { anchor: pos, head: end }, scrollIntoView: true })
        card.focus()
        flashAt(card.view, pos, end)
      } else {
        card.locate?.({ line: lineNumber })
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
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="wb-searchtoggles">
          {toggle('caseSensitive', 'Aa', opts.caseSensitive, t('search.matchCase'))}
          {toggle('regex', '.*', opts.regex, t('search.regex'))}
          {toggle('wholeWord', '⌈w⌉', opts.wholeWord, t('search.wholeWord'))}
        </div>
      </div>
      {!root && <div className="wb-searchempty">{t('search.openFolderFirst')}</div>}
      {root && query.trim() && (
        <div className="wb-searchsummary">
          {t('search.summary', {
            files: tn('unit.files', totals.files),
            matches: tn('unit.matches', totals.matches),
          })}
          {done?.truncated && t('search.truncated')}
          {done?.error && <span className="wb-searcherror"> · {done.error}</span>}
        </div>
      )}
      <div className="wb-searchresults">
        {results.map((r) => (
          <div key={r.path} className="wb-searchfile">
            <div className="wb-searchfilename" title={r.path}>
              {r.path.split('/').pop()}
              <span className="wb-searchfilepath"> {r.path.replace(/^.*\//, '') && r.path}</span>
            </div>
            {r.matches.map((m, i) => {
              const clipped =
                r.source === 'open'
                  ? clipLine(m.line, m.ranges)
                  : {
                      line: m.line,
                      lineNumber: m.lineNumber,
                      ranges: m.ranges,
                      clippedStart: false,
                    }
              return (
                <div
                  key={i}
                  className="wb-searchmatch"
                  onClick={() => openAt(r.path, m.lineNumber, m.ranges[0] ?? { start: 0, end: 0 })}
                >
                  <span className="wb-searchlineno">{m.lineNumber}</span>
                  <span className="wb-searchlinetext">
                    {clipped.clippedStart && '…'}
                    <HighlightedLine line={clipped.line} ranges={clipped.ranges} />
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
