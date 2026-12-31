// Preferences window (§9 + Issue #286 Scheme 1 — macOS grouped floating cards):
// 4 icon-nav sections (Appearance & General, Editor & Typography, Shelf & Motion,
// Keybindings) on neutral canvas with pure white grouped cards, segmented controls,
// C1 switches (`role="switch"`), pill selects, and pure white keycap shortcuts.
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
import { Icon, Keyboard, PanelRight, Search, SlidersHorizontal, Type } from '../ui/Icon'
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

type Section = 'appearance' | 'editor' | 'shelfMotion' | 'keybindings'

function Select<K extends string>(props: {
  value: K
  label: string
  options: { value: K; label: string }[]
  onChange: (v: K) => void
}) {
  return (
    <select
      className="prefs-select"
      aria-label={props.label}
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

function SegmentedControl<K extends string>(props: {
  value: K
  label: string
  options: { value: K; label: string; title?: string }[]
  onChange: (v: K) => void
}) {
  const { value, label, options, onChange } = props
  return (
    <div className="prefs-seg" role="radiogroup" aria-label={label}>
      {options.map((o, idx) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={o.title ?? o.label}
            className={`prefs-seg-btn${active ? ' active' : ''}`}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault()
                const next = options[(idx + 1) % options.length]
                onChange(next.value)
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault()
                const prev = options[(idx - 1 + options.length) % options.length]
                onChange(prev.value)
              }
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

function ToggleSwitch(props: {
  checked: boolean
  label: string
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      className={`prefs-switch${props.checked ? ' on' : ''}`}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="prefs-switch-thumb" aria-hidden="true" />
    </button>
  )
}

function GroupCard(props: { title: string; children: React.ReactNode }) {
  return (
    <section className="prefs-group">
      <div className="prefs-group-title">{props.title}</div>
      <div className="prefs-card">{props.children}</div>
    </section>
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
          type="button"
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

function AppearanceGeneralSection() {
  const s = useSettings()
  return (
    <div className="prefs-section" data-prefs-panel="appearance">
      <GroupCard title={t('prefs.group.appearance')}>
        <Row label={t('prefs.language')}>
          <Select
            label={t('prefs.language')}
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
          <SegmentedControl
            label={t('prefs.theme')}
            value={s.theme}
            options={[
              { value: 'system', label: t('prefs.opt.follow'), title: t('prefs.opt.system') },
              { value: 'light', label: t('prefs.opt.light') },
              { value: 'dark', label: t('prefs.opt.dark') },
            ]}
            onChange={(v) => void setSettings({ theme: v })}
          />
        </Row>
        <Row label={t('prefs.palette')}>
          <SegmentedControl
            label={t('prefs.palette')}
            value={s['theme.palette']}
            options={[
              { value: 'warm', label: t('prefs.palette.warm') },
              {
                value: 'pure',
                label: t('prefs.palette.pureShort'),
                title: t('prefs.palette.pure'),
              },
            ]}
            onChange={(v) => void setSettings({ 'theme.palette': v })}
          />
        </Row>
        <Row label={t('prefs.codeBlockTheme')}>
          <SegmentedControl
            label={t('prefs.codeBlockTheme')}
            value={s['editor.codeBlockTheme']}
            options={[
              {
                value: 'follow',
                label: t('prefs.codeBlockTheme.followShort'),
                title: t('prefs.codeBlockTheme.follow'),
              },
              {
                value: 'dark',
                label: t('prefs.codeBlockTheme.darkShort'),
                title: t('prefs.codeBlockTheme.dark'),
              },
            ]}
            onChange={(v) => void setSettings({ 'editor.codeBlockTheme': v })}
          />
        </Row>
        <Row label={t('prefs.agentDefaultTarget')}>
          <SegmentedControl
            label={t('prefs.agentDefaultTarget')}
            value={s['agent.defaultTarget']}
            options={[
              {
                value: 'lastActive',
                label: t('prefs.agentDefaultTarget.lastActive'),
              },
              {
                value: 'antigravity',
                label: t('prefs.agentDefaultTarget.antigravity'),
              },
              {
                value: 'codex',
                label: t('prefs.agentDefaultTarget.codex'),
              },
            ]}
            onChange={(v) => void setSettings({ 'agent.defaultTarget': v })}
          />
        </Row>
      </GroupCard>

      <GroupCard title={t('prefs.group.data')}>
        <MetadataCleanupRow />
        <div className="prefs-row prefs-row-notices">
          <details className="prefs-notices">
            <summary>{t('prefs.thirdPartyNotices')}</summary>
            <pre tabIndex={0}>{notices}</pre>
          </details>
        </div>
      </GroupCard>
    </div>
  )
}

function EditorTypographySection() {
  const s = useSettings()
  return (
    <div className="prefs-section" data-prefs-panel="editor">
      <GroupCard title={t('prefs.group.typography')}>
        <Row label={t('prefs.editorFontSize')}>
          <Select
            label={t('prefs.editorFontSize')}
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
          <SegmentedControl
            label={t('prefs.editorLineWidth')}
            value={s['editor.lineWidth']}
            options={[
              {
                value: 'narrow',
                label: t('prefs.editorLineWidth.narrowShort'),
                title: t('prefs.editorLineWidth.narrow'),
              },
              {
                value: 'standard',
                label: t('prefs.editorLineWidth.standardShort'),
                title: t('prefs.editorLineWidth.standard'),
              },
              {
                value: 'wide',
                label: t('prefs.editorLineWidth.wideShort'),
                title: t('prefs.editorLineWidth.wide'),
              },
              {
                value: 'full',
                label: t('prefs.editorLineWidth.fullShort'),
                title: t('prefs.editorLineWidth.full'),
              },
            ]}
            onChange={(v) => void setSettings({ 'editor.lineWidth': v })}
          />
        </Row>
        <Row label={t('prefs.editorTabSize')}>
          <SegmentedControl
            label={t('prefs.editorTabSize')}
            value={s['editor.tabSize']}
            options={[
              { value: '2', label: '2', title: t('prefs.editorTabSize.2') },
              { value: '4', label: '4', title: t('prefs.editorTabSize.4') },
              { value: '8', label: '8', title: t('prefs.editorTabSize.8') },
              {
                value: 'tab',
                label: t('prefs.editorTabSize.tabShort'),
                title: t('prefs.editorTabSize.tab'),
              },
            ]}
            onChange={(v) => void setSettings({ 'editor.tabSize': v })}
          />
        </Row>
      </GroupCard>

      <GroupCard title={t('prefs.group.writing')}>
        <Row label={t('prefs.focusParagraph')}>
          <ToggleSwitch
            label={t('prefs.focusParagraph')}
            checked={s['editor.focusParagraph']}
            onChange={(next) => void setSettings({ 'editor.focusParagraph': next })}
          />
        </Row>
        <Row label={t('prefs.typewriterMode')}>
          <ToggleSwitch
            label={t('prefs.typewriterMode')}
            checked={s['editor.typewriterMode']}
            onChange={(next) => void setSettings({ 'editor.typewriterMode': next })}
          />
        </Row>
        <DailyNotesFolderRow key={s['dailyNotes.folder']} value={s['dailyNotes.folder']} />
        <Row label={t('prefs.dailyNotesFormat')}>
          <Select<DailyNotesFormat>
            label={t('prefs.dailyNotesFormat')}
            value={s['dailyNotes.format']}
            options={[
              { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD' },
              { value: 'YYYY/MM/YYYY-MM-DD', label: 'YYYY/MM/YYYY-MM-DD' },
              { value: 'YYYY/YYYY-MM-DD', label: 'YYYY/YYYY-MM-DD' },
            ]}
            onChange={(v) => void setSettings({ 'dailyNotes.format': v })}
          />
        </Row>
      </GroupCard>

      <GroupCard title={t('prefs.group.export')}>
        <Row label={t('prefs.exportKeepRawHtml')}>
          <ToggleSwitch
            label={t('prefs.exportKeepRawHtml')}
            checked={s['export.keepRawHtml']}
            onChange={(next) => void setSettings({ 'export.keepRawHtml': next })}
          />
        </Row>
      </GroupCard>
    </div>
  )
}

function ShelfMotionSection() {
  const s = useSettings()
  return (
    <div className="prefs-section" data-prefs-panel="shelfMotion">
      <GroupCard title={t('prefs.group.shelf')}>
        <Row label={t('prefs.shelfDisplay')}>
          <SegmentedControl
            label={t('prefs.shelfDisplay')}
            value={s['shelf.displayMode']}
            options={[
              { value: 'autoHide', label: t('prefs.shelfDisplay.autoHide') },
              {
                value: 'float',
                label: t('prefs.shelfDisplay.floatShort'),
                title: t('prefs.shelfDisplay.float'),
              },
              {
                value: 'floatAvoid',
                label: t('prefs.shelfDisplay.floatAvoidShort'),
                title: t('prefs.shelfDisplay.floatAvoid'),
              },
            ]}
            onChange={(v) => void setSettings({ 'shelf.displayMode': v })}
          />
        </Row>
        <Row label={t('prefs.hoverEffect')}>
          <SegmentedControl
            label={t('prefs.hoverEffect')}
            value={s['shelf.hoverEffect']}
            options={[
              {
                value: 'dock',
                label: t('prefs.hoverEffect.dockShort'),
                title: t('prefs.hoverEffect.dock'),
              },
              {
                value: 'fan',
                label: t('prefs.hoverEffect.fanShort'),
                title: t('prefs.hoverEffect.fan'),
              },
              {
                value: 'pull',
                label: t('prefs.hoverEffect.pullShort'),
                title: t('prefs.hoverEffect.pull'),
              },
            ]}
            onChange={(v) => void setSettings({ 'shelf.hoverEffect': v })}
          />
        </Row>
      </GroupCard>

      <GroupCard title={t('prefs.group.motion')}>
        <Row label={t('prefs.swap')}>
          <Select
            label={t('prefs.swap')}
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
          <ToggleSwitch
            label={t('prefs.slowMotion')}
            checked={s['motion.slow']}
            onChange={(next) => void setSettings({ 'motion.slow': next })}
          />
        </Row>
        <Row label={t('prefs.previewLabel')}>
          <div className="prefs-demos">
            <button
              type="button"
              className="prefs-button primary"
              onClick={() => void platform.emitAppEvent('prefs-preview', { kind: 'thumbs' })}
            >
              {t('prefs.previewThumbs')}
            </button>
            <button
              type="button"
              className="prefs-button"
              onClick={() => void platform.emitAppEvent('prefs-preview', { kind: 'swap' })}
            >
              {t('prefs.previewSwap')}
            </button>
          </div>
        </Row>
      </GroupCard>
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
    if (!kb.noticeShown && fileHasComments(kb.originalText)) {
      window.alert(t('prefs.kb.commentsNotice'))
      setKb((k) => ({ ...k, noticeShown: true }))
    }
    setKb((k) => ({ ...k, bindings: next }))
    void (async () => {
      await platform.writeKeybindings(serializeBindings(next))
      await platform.emitAppEvent('keybindings-written', {})
    })()
  }

  // Recording capture: element-level React handler (never a window listener).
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
    <div className="prefs-section prefs-kb" data-prefs-panel="keybindings">
      <div className="prefs-kb-searchbox">
        <span className="prefs-kb-search-icon" aria-hidden="true">
          <Icon icon={Search} size={13} />
        </span>
        <input
          className="prefs-kb-search"
          placeholder={t('prefs.kb.search')}
          aria-label={t('prefs.kb.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {[...grouped.entries()].map(([scope, scopeRows]) => {
        const scopeLabel =
          scope === 'global'
            ? t('prefs.kb.global')
            : scope.endsWith(':pdf')
              ? t('prefs.kb.pdf')
              : scope.endsWith(':terminal')
                ? t('prefs.kb.terminal')
                : t('prefs.kb.module')
        return (
          <section key={scope} className="prefs-group prefs-kb-group">
            <div className="prefs-group-title prefs-kb-scope">{scopeLabel}</div>
            <div className="prefs-card">
              {scopeRows.map((row) => {
                const isRec = recording === row.commandId
                const existingConflicts = rowConflicts.get(row.commandId) ?? []
                const hasConflict =
                  pendingConflict?.commandId === row.commandId ||
                  existingConflicts.length > 0 ||
                  row.keys.some((k) => Boolean(conflictFor(effTable, k, row.scope, row.commandId)))
                return (
                  <div
                    key={row.commandId}
                    className={`prefs-kb-row${hasConflict ? ' has-conflict' : ''}`}
                  >
                    <div className="prefs-kb-title">
                      <span>{row.title}</span>
                      {row.modified && (
                        <span className="prefs-kb-modified">{t('prefs.kb.modified')}</span>
                      )}
                    </div>
                    <div className="prefs-kb-keys">
                      {row.keys.map((k) => {
                        const conflict = conflictFor(effTable, k, row.scope, row.commandId)
                        const conflictRow = conflict
                          ? rows.find((r) => r.commandId === conflict)
                          : null
                        return (
                          <kbd
                            key={k}
                            className={`prefs-kb-key ${conflict ? 'conflict' : ''}`.trim()}
                            title={
                              conflictRow
                                ? t('prefs.kb.conflict', { command: conflictRow.title })
                                : ''
                            }
                          >
                            {formatKey(k, platform.os)}
                          </kbd>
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
                            type="button"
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
                              type="button"
                              className="prefs-button small"
                              onClick={() =>
                                persist(unbindAll(kb.bindings, row.commandId, row.keys))
                              }
                            >
                              {t('prefs.kb.unbind')}
                            </button>
                          )}
                          {row.modified && (
                            <button
                              type="button"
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
                          type="button"
                          className="prefs-button small primary"
                          onClick={() => resolvePending('replace')}
                        >
                          {t('prefs.kb.replace')}
                        </button>
                        <button
                          type="button"
                          className="prefs-button small"
                          onClick={() => resolvePending('cancel')}
                        >
                          {t('prefs.kb.cancel')}
                        </button>
                      </div>
                    )}
                    {existingConflicts.map((c) => (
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
          </section>
        )
      })}
    </div>
  )
}

export default function PreferencesApp() {
  const [section, setSection] = useState<Section>('appearance')
  const [, rerender] = useState(0)
  const ready = useRef(false)

  useEffect(() => {
    void wireSettings().then(() => {
      ready.current = true
      rerender((n) => n + 1)
    })
  }, [])

  // re-render on any settings change so controls reflect live edits
  const settings = useSettings()
  void settings

  const navItems: Array<{ id: Section; label: string; icon: typeof SlidersHorizontal }> = [
    { id: 'appearance', label: t('prefs.appearanceGeneral'), icon: SlidersHorizontal },
    { id: 'editor', label: t('prefs.editorTypography'), icon: Type },
    { id: 'shelfMotion', label: t('prefs.shelfMotion'), icon: PanelRight },
    { id: 'keybindings', label: t('prefs.keybindings'), icon: Keyboard },
  ]

  return (
    <div className="prefs-root">
      <nav className="prefs-nav" aria-label={t('prefs.title')}>
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            data-prefs-section={item.id}
            aria-current={section === item.id ? 'page' : undefined}
            className={`prefs-navitem ${section === item.id ? 'active' : ''}`.trim()}
            onClick={() => setSection(item.id)}
          >
            <span className="prefs-navicon" aria-hidden="true">
              <Icon icon={item.icon} size={14} />
            </span>
            <span className="prefs-navlabel">{item.label}</span>
          </button>
        ))}
      </nav>
      <main className="prefs-main">
        {section === 'appearance' && <AppearanceGeneralSection />}
        {section === 'editor' && <EditorTypographySection />}
        {section === 'shelfMotion' && <ShelfMotionSection />}
        {section === 'keybindings' && <KeybindingsSection />}
      </main>
    </div>
  )
}

export type { Settings }
