// Preferences window (§9 + settings service): separate small window opened
// with ⌘,. Sections: General (language, theme), Shelf & Motion (display
// mode, hover effect, swap animation, slow motion, demos), Keybindings
// (searchable editor with record/unbind/reset and conflict warnings).
// Everything is applied live through settings.json — no restart.

import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '../i18n'
import notices from '../../THIRD_PARTY_NOTICES.txt?raw'
import {
  useSettings,
  setSettings,
  isValidDailyNotesFolder,
  type DailyNotesFormat,
  type Settings,
} from '../settings/store'
import { wireSettings } from '../settings/wire'
import { platform } from '../platform'
import { listCommands, commandTitle } from '../commands/registry'
import { defaultTable, previewTable } from '../commands'
import { formatKey, type TableEntry } from '../commands/keymap'
import type { Binding, Scope } from '../commands/types'
import {
  buildRows,
  conflictEntry,
  conflictFor,
  recordKeyEvent,
  recordBinding,
  resolveRecordConflict,
  userConflicts,
  unbindAll,
  resetCommand,
  parseUserBindings,
  serializeBindings,
  fileHasComments,
} from './keybindingsModel'

type Section = 'general' | 'shelfMotion' | 'keybindings'

function Select<K extends string>(props: {
  value: K
  options: { value: K; label: string }[]
  onChange: (v: K) => void
}) {
  return (
    <select
      className="prefs-select"
      value={props.value}
      onChange={(e) => props.onChange(e.target.value as K)}
    >
      {props.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

function Row(props: { label: string; children: React.ReactNode }) {
  return (
    <div className="prefs-row">
      <div className="prefs-label">{props.label}</div>
      <div className="prefs-control">{props.children}</div>
    </div>
  )
}

function MetadataCleanupRow() {
  const [state, setState] = useState<{
    loading: boolean
    candidateIds: string[] | null
    message: string | null
  }>({ loading: true, candidateIds: null, message: null })

  const reload = async (showLoading = true) => {
    if (showLoading) {
      setState((s) => ({ ...s, loading: true, message: null }))
    }
    try {
      const candidateIds = await platform.metadataCleanupCandidates()
      setState({ loading: false, candidateIds, message: null })
    } catch (e) {
      setState({
        loading: false,
        candidateIds: null,
        message: t('prefs.cleanup.error', { error: e instanceof Error ? e.message : String(e) }),
      })
    }
  }

  useEffect(() => {
    let active = true
    platform
      .metadataCleanupCandidates()
      .then((candidateIds) => {
        if (active) setState({ loading: false, candidateIds, message: null })
      })
      .catch((e: unknown) => {
        if (!active) return
        setState({
          loading: false,
          candidateIds: null,
          message: t('prefs.cleanup.error', { error: e instanceof Error ? e.message : String(e) }),
        })
      })
    return () => {
      active = false
    }
  }, [])

  const runCleanup = async () => {
    if (state.loading || !state.candidateIds?.length) return
    const candidateIds = state.candidateIds
    const confirmed = await platform.confirmDialog(
      t('prefs.cleanup.confirm', { count: candidateIds.length }),
      t('prefs.cleanup.confirmAction'),
      t('prefs.cleanup.cancel'),
    )
    if (!confirmed) return
    setState((s) => ({ ...s, loading: true, message: null }))
    try {
      const deleted = await platform.metadataCleanupDocuments(candidateIds)
      const doneMessage = t('prefs.cleanup.done', { count: deleted })
      await reload()
      setState((s) => ({ ...s, message: doneMessage }))
    } catch (e) {
      setState({
        loading: false,
        candidateIds: null,
        message: t('prefs.cleanup.error', { error: e instanceof Error ? e.message : String(e) }),
      })
    }
  }

  return (
    <Row label={t('prefs.cleanup.label')}>
      <div className="prefs-cleanup">
        <span className="prefs-cleanup-count">
          {state.loading
            ? t('prefs.cleanup.loading')
            : state.candidateIds === null
              ? '—'
              : t('prefs.cleanup.count', { count: state.candidateIds.length })}
        </span>
        <button
          className="prefs-button"
          disabled={state.loading || !state.candidateIds?.length}
          onClick={() => void runCleanup()}
        >
          {t('prefs.cleanup.button')}
        </button>
        {state.message && <span className="prefs-cleanup-message">{state.message}</span>}
      </div>
    </Row>
  )
}

function DailyNotesFolderRow(props: { value: string }) {
  const [draft, setDraft] = useState(props.value)
  const [error, setError] = useState<string | null>(null)

  const commit = (next: string) => {
    const trimmed = next.trim()
    if (!isValidDailyNotesFolder(trimmed)) {
      setError(t('prefs.dailyNotesFolderInvalid'))
      return
    }
    setError(null)
    if (trimmed !== props.value) {
      void setSettings({ 'dailyNotes.folder': trimmed })
    }
  }

  return (
    <Row label={t('prefs.dailyNotesFolder')}>
      <div className="prefs-field">
        <input
          type="text"
          className={`prefs-input ${error ? 'invalid' : ''}`.trim()}
          value={draft}
          placeholder="daily"
          aria-label={t('prefs.dailyNotesFolder')}
          aria-invalid={error ? 'true' : undefined}
          onChange={(e) => {
            const val = e.target.value
            setDraft(val)
            const trimmed = val.trim()
            if (isValidDailyNotesFolder(trimmed)) {
              setError(null)
            } else {
              setError(t('prefs.dailyNotesFolderInvalid'))
            }
          }}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commit(e.currentTarget.value)
              e.currentTarget.blur()
            }
          }}
        />
        {error && (
          <div className="prefs-field-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </Row>
  )
}

function GeneralSection() {
  const s = useSettings()
  return (
    <div className="prefs-section">
      <h2>{t('prefs.general')}</h2>
      <Row label={t('prefs.language')}>
        <Select
          value={s.language}
          options={[
            { value: 'system', label: t('prefs.opt.system') },
            { value: 'zh', label: t('prefs.opt.zh') },
            { value: 'en', label: t('prefs.opt.en') },
          ]}
          onChange={(v) => void setSettings({ language: v })}
        />
      </Row>
      <Row label={t('prefs.theme')}>
        <Select
          value={s.theme}
          options={[
            { value: 'system', label: t('prefs.opt.system') },
            { value: 'light', label: t('prefs.opt.light') },
            { value: 'dark', label: t('prefs.opt.dark') },
          ]}
          onChange={(v) => void setSettings({ theme: v })}
        />
      </Row>
      <Row label={t('prefs.palette')}>
        <Select
          value={s['theme.palette']}
          options={[
            { value: 'warm', label: t('prefs.palette.warm') },
            { value: 'pure', label: t('prefs.palette.pure') },
          ]}
          onChange={(v) => void setSettings({ 'theme.palette': v })}
        />
      </Row>
      <Row label={t('prefs.codeBlockTheme')}>
        <Select
          value={s['editor.codeBlockTheme']}
          options={[
            { value: 'follow', label: t('prefs.codeBlockTheme.follow') },
            { value: 'dark', label: t('prefs.codeBlockTheme.dark') },
          ]}
          onChange={(v) => void setSettings({ 'editor.codeBlockTheme': v })}
        />
      </Row>
      <Row label={t('prefs.editorFontSize')}>
        <Select
          value={s['editor.fontSize']}
          options={[
            { value: '12', label: t('prefs.editorFontSize.12') },
            { value: '13', label: t('prefs.editorFontSize.13') },
            { value: '14', label: t('prefs.editorFontSize.14') },
            { value: '15', label: t('prefs.editorFontSize.15') },
            { value: '16', label: t('prefs.editorFontSize.16') },
            { value: '17', label: t('prefs.editorFontSize.17') },
            { value: '18', label: t('prefs.editorFontSize.18') },
            { value: '20', label: t('prefs.editorFontSize.20') },
          ]}
          onChange={(v) => void setSettings({ 'editor.fontSize': v })}
        />
      </Row>
      <Row label={t('prefs.editorLineWidth')}>
        <Select
          value={s['editor.lineWidth']}
          options={[
            { value: 'narrow', label: t('prefs.editorLineWidth.narrow') },
            { value: 'standard', label: t('prefs.editorLineWidth.standard') },
            { value: 'wide', label: t('prefs.editorLineWidth.wide') },
            { value: 'full', label: t('prefs.editorLineWidth.full') },
          ]}
          onChange={(v) => void setSettings({ 'editor.lineWidth': v })}
        />
      </Row>
      <Row label={t('prefs.editorTabSize')}>
        <Select
          value={s['editor.tabSize']}
          options={[
            { value: '2', label: t('prefs.editorTabSize.2') },
            { value: '4', label: t('prefs.editorTabSize.4') },
            { value: '8', label: t('prefs.editorTabSize.8') },
            { value: 'tab', label: t('prefs.editorTabSize.tab') },
          ]}
          onChange={(v) => void setSettings({ 'editor.tabSize': v })}
        />
      </Row>
      <Row label={t('prefs.exportKeepRawHtml')}>
        <input
          type="checkbox"
          checked={s['export.keepRawHtml']}
          onChange={(e) => void setSettings({ 'export.keepRawHtml': e.target.checked })}
        />
      </Row>
      <Row label={t('prefs.focusParagraph')}>
        <input
          type="checkbox"
          checked={s['editor.focusParagraph']}
          onChange={(e) => void setSettings({ 'editor.focusParagraph': e.target.checked })}
        />
      </Row>
      <Row label={t('prefs.typewriterMode')}>
        <input
          type="checkbox"
          checked={s['editor.typewriterMode']}
          onChange={(e) => void setSettings({ 'editor.typewriterMode': e.target.checked })}
        />
      </Row>
      <DailyNotesFolderRow key={s['dailyNotes.folder']} value={s['dailyNotes.folder']} />
      <Row label={t('prefs.dailyNotesFormat')}>
        <Select<DailyNotesFormat>
          value={s['dailyNotes.format']}
          options={[
            { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD' },
            { value: 'YYYY/MM/YYYY-MM-DD', label: 'YYYY/MM/YYYY-MM-DD' },
            { value: 'YYYY/YYYY-MM-DD', label: 'YYYY/YYYY-MM-DD' },
          ]}
          onChange={(v) => void setSettings({ 'dailyNotes.format': v })}
        />
      </Row>
      <MetadataCleanupRow />
      <details className="prefs-notices">
        <summary>{t('prefs.thirdPartyNotices')}</summary>
        <pre tabIndex={0}>{notices}</pre>
      </details>
    </div>
  )
}

function ShelfMotionSection() {
  const s = useSettings()
  return (
    <div className="prefs-section">
      <h2>{t('prefs.shelfMotion')}</h2>
      <Row label={t('prefs.shelfDisplay')}>
        <Select
          value={s['shelf.displayMode']}
          options={[
            { value: 'autoHide', label: t('prefs.shelfDisplay.autoHide') },
            { value: 'float', label: t('prefs.shelfDisplay.float') },
            { value: 'floatAvoid', label: t('prefs.shelfDisplay.floatAvoid') },
          ]}
          onChange={(v) => void setSettings({ 'shelf.displayMode': v })}
        />
      </Row>
      <Row label={t('prefs.hoverEffect')}>
        <Select
          value={s['shelf.hoverEffect']}
          options={[
            { value: 'dock', label: t('prefs.hoverEffect.dock') },
            { value: 'fan', label: t('prefs.hoverEffect.fan') },
            { value: 'pull', label: t('prefs.hoverEffect.pull') },
          ]}
          onChange={(v) => void setSettings({ 'shelf.hoverEffect': v })}
        />
      </Row>
      <Row label={t('prefs.swap')}>
        <Select
          value={s['motion.swap']}
          options={[
            { value: 'stage', label: t('prefs.swap.stage') },
            { value: 'morph', label: t('prefs.swap.morph') },
            { value: 'flip', label: t('prefs.swap.flip') },
            { value: 'fade', label: t('prefs.swap.fade') },
            { value: 'none', label: t('prefs.swap.none') },
          ]}
          onChange={(v) => void setSettings({ 'motion.swap': v })}
        />
      </Row>
      <Row label={t('prefs.slowMotion')}>
        <input
          type="checkbox"
          checked={s['motion.slow']}
          onChange={(e) => void setSettings({ 'motion.slow': e.target.checked })}
        />
      </Row>
      <Row label="">
        <div className="prefs-demos">
          <button
            className="prefs-button"
            onClick={() => void platform.emitAppEvent('prefs-preview', { kind: 'swap' })}
          >
            {t('prefs.previewSwap')}
          </button>
          <button
            className="prefs-button"
            onClick={() => void platform.emitAppEvent('prefs-preview', { kind: 'thumbs' })}
          >
            {t('prefs.previewThumbs')}
          </button>
        </div>
      </Row>
    </div>
  )
}

// ---------- keybindings editor ----------

interface KbState {
  bindings: Binding[]
  originalText: string | null
  loaded: boolean
  noticeShown: boolean
}

function KeybindingsSection() {
  const [query, setQuery] = useState('')
  const [kb, setKb] = useState<KbState>({
    bindings: [],
    originalText: null,
    loaded: false,
    noticeShown: false,
  })
  const [recording, setRecording] = useState<string | null>(null)
  const [recordError, setRecordError] = useState<string | null>(null)
  const [pendingConflict, setPendingConflict] = useState<{
    commandId: string
    scope: Scope
    key: string
    normalized: string
    holder: TableEntry
  } | null>(null)

  useEffect(() => {
    void (async () => {
      const res = await platform.readKeybindings()
      setKb((k) => ({
        ...k,
        originalText: res.text,
        bindings: parseUserBindings(res.text),
        loaded: true,
      }))
    })()
  }, [])

  const commands = useMemo(() => listCommands().filter((c) => c.title || c.titleKey), [])
  const effTable = useMemo(() => previewTable(kb.bindings), [kb.bindings])
  const defTable = useMemo(() => defaultTable(), [])
  const rows = useMemo(
    () =>
      buildRows(
        commands.map((c) => ({ id: c.id, title: commandTitle(c), scope: c.scope })),
        effTable,
        defTable,
      ),
    [commands, effTable, defTable],
  )

  const commandScopes = useMemo(() => new Map(commands.map((c) => [c.id, c.scope])), [commands])
  const titleById = useMemo(() => new Map(rows.map((r) => [r.commandId, r.title])), [rows])
  // Conflicts already in the hand-written file: entries skipped by the merge
  // (first wins) and entries that shadow a default.
  const rowConflicts = useMemo(
    () => userConflicts(kb.bindings, effTable, defTable, platform.os, commandScopes),
    [kb.bindings, effTable, defTable, commandScopes],
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return rows
    return rows.filter(
      (r) => r.title.toLowerCase().includes(q) || r.commandId.toLowerCase().includes(q),
    )
  }, [rows, query])

  const grouped = useMemo(() => {
    const out = new Map<Scope, typeof filtered>()
    for (const r of filtered) {
      const arr = out.get(r.scope) ?? []
      arr.push(r)
      out.set(r.scope, arr)
    }
    return out
  }, [filtered])

  function persist(next: Binding[]) {
    // one-time notice when the existing file has comments
    if (!kb.noticeShown && fileHasComments(kb.originalText)) {
      window.alert(t('prefs.kb.commentsNotice'))
      setKb((k) => ({ ...k, noticeShown: true }))
    }
    setKb((k) => ({ ...k, bindings: next }))
    void (async () => {
      await platform.writeKeybindings(serializeBindings(next))
      // the main window reloads its table + menu accelerators
      await platform.emitAppEvent('keybindings-written', {})
    })()
  }

  // Recording capture: a focused input receives the keydown — element-level
  // React handler, not a window listener (architecture guard).
  const onRecordKey = (e: React.KeyboardEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!recording) return
    if (e.key === 'Escape') {
      setRecording(null)
      setRecordError(null)
      return
    }
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return
    const result = recordKeyEvent(e, platform.os)
    if (result.kind === 'ok') {
      const row = rows.find((r) => r.commandId === recording)
      if (!row) return
      setRecording(null)
      setRecordError(null)
      const holder = conflictEntry(effTable, result.normalized, row.scope, row.commandId)
      if (holder) {
        setPendingConflict({
          commandId: row.commandId,
          scope: row.scope,
          key: result.key,
          normalized: result.normalized,
          holder,
        })
        return
      }
      persist(
        recordBinding(kb.bindings, {
          command: row.commandId,
          key: result.key,
          scope: row.scope,
          os: platform.os,
          commandScopes,
          defaults: defTable,
        }),
      )
    } else if (result.kind === 'reserved') {
      setRecordError(t('prefs.kb.reserved'))
    }
  }

  function resolvePending(resolution: 'replace' | 'cancel') {
    if (!pendingConflict) return
    if (resolution === 'replace') {
      persist(
        resolveRecordConflict(kb.bindings, 'replace', {
          command: pendingConflict.commandId,
          key: pendingConflict.key,
          scope: pendingConflict.scope,
          os: platform.os,
          commandScopes,
          defaults: defTable,
          holder: pendingConflict.holder,
        }),
      )
    }
    setPendingConflict(null)
  }

  if (!kb.loaded) return null

  return (
    <div className="prefs-section prefs-kb">
      <h2>{t('prefs.keybindings')}</h2>
      <input
        className="prefs-kb-search"
        placeholder={t('prefs.kb.search')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {[...grouped.entries()].map(([scope, scopeRows]) => (
        <div key={scope} className="prefs-kb-group">
          <div className="prefs-kb-scope">
            {scope === 'global'
              ? t('prefs.kb.global')
              : scope.endsWith(':pdf')
                ? t('prefs.kb.pdf')
                : scope.endsWith(':terminal')
                  ? t('prefs.kb.terminal')
                  : t('prefs.kb.module')}
          </div>
          {scopeRows.map((row) => {
            const isRec = recording === row.commandId
            return (
              <div key={row.commandId} className="prefs-kb-row">
                <div className="prefs-kb-title">
                  {row.title}
                  {row.modified && (
                    <span className="prefs-kb-modified">{t('prefs.kb.modified')}</span>
                  )}
                </div>
                <div className="prefs-kb-keys">
                  {row.keys.map((k) => {
                    const conflict = conflictFor(effTable, k, row.scope, row.commandId)
                    const conflictRow = conflict ? rows.find((r) => r.commandId === conflict) : null
                    return (
                      <span
                        key={k}
                        className={`prefs-kb-key ${conflict ? 'conflict' : ''}`}
                        title={
                          conflictRow ? t('prefs.kb.conflict', { command: conflictRow.title }) : ''
                        }
                      >
                        {formatKey(k, platform.os)}
                        {conflict && ' ⚠'}
                      </span>
                    )
                  })}
                  {row.keys.length === 0 && <span className="prefs-kb-none">—</span>}
                </div>
                <div className="prefs-kb-actions">
                  {isRec ? (
                    <span className="prefs-kb-recording">
                      {t('prefs.kb.recording')}
                      <input
                        className="prefs-kb-capture"
                        autoFocus
                        value=""
                        onChange={() => {}}
                        onKeyDown={onRecordKey}
                        onBlur={() => {
                          setRecording(null)
                          setRecordError(null)
                        }}
                      />
                    </span>
                  ) : (
                    <>
                      <button
                        className="prefs-button small"
                        onClick={() => {
                          setRecording(row.commandId)
                          setRecordError(null)
                          setPendingConflict(null)
                        }}
                      >
                        {t('prefs.kb.record')}
                      </button>
                      {row.keys.length > 0 && (
                        <button
                          className="prefs-button small"
                          onClick={() => persist(unbindAll(kb.bindings, row.commandId, row.keys))}
                        >
                          {t('prefs.kb.unbind')}
                        </button>
                      )}
                      {row.modified && (
                        <button
                          className="prefs-button small"
                          onClick={() => persist(resetCommand(kb.bindings, row.commandId))}
                        >
                          {t('prefs.kb.reset')}
                        </button>
                      )}
                    </>
                  )}
                </div>
                {isRec && recordError && <div className="prefs-kb-error">{recordError}</div>}
                {pendingConflict?.commandId === row.commandId && (
                  <div className="prefs-kb-conflict" role="alert">
                    <span>
                      {t('prefs.kb.takenBy', {
                        key: formatKey(pendingConflict.normalized, platform.os),
                        command:
                          titleById.get(pendingConflict.holder.command) ??
                          pendingConflict.holder.command,
                      })}
                    </span>
                    <button
                      className="prefs-button small"
                      onClick={() => resolvePending('replace')}
                    >
                      {t('prefs.kb.replace')}
                    </button>
                    <button className="prefs-button small" onClick={() => resolvePending('cancel')}>
                      {t('prefs.kb.cancel')}
                    </button>
                  </div>
                )}
                {(rowConflicts.get(row.commandId) ?? []).map((c) => (
                  <div className="prefs-kb-warning" key={`${c.key}|${c.command}`}>
                    {t('prefs.kb.rowConflict', {
                      key: formatKey(c.key, platform.os),
                      command: titleById.get(c.command) ?? c.command,
                    })}
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

export default function PreferencesApp() {
  const [section, setSection] = useState<Section>('general')
  const [, rerender] = useState(0)
  const ready = useRef(false)

  useEffect(() => {
    void wireSettings().then(() => {
      ready.current = true
      rerender((n) => n + 1)
    })
  }, [])

  // re-render on any settings change so selects reflect live edits
  const settings = useSettings()
  void settings

  return (
    <div className="prefs-root">
      <nav className="prefs-nav">
        {(
          [
            ['general', t('prefs.general')],
            ['shelfMotion', t('prefs.shelfMotion')],
            ['keybindings', t('prefs.keybindings')],
          ] as [Section, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            className={`prefs-navitem ${section === id ? 'active' : ''}`}
            onClick={() => setSection(id)}
          >
            {label}
          </button>
        ))}
      </nav>
      <main className="prefs-main">
        {section === 'general' && <GeneralSection />}
        {section === 'shelfMotion' && <ShelfMotionSection />}
        {section === 'keybindings' && <KeybindingsSection />}
      </main>
    </div>
  )
}

export type { Settings }
