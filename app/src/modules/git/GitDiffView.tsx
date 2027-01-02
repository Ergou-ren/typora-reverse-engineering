// Main Stage Git Diff View — Scheme 3 v2 default Split Diff + Unified toggle
// with word-level inline highlights, hunk-level stage/unstage/discard, historical
// commit read-only diff, and open-file action (ADR 0023, Issues #318, #359).
// Lazily bundled with `modules/git/`.
import './styles.css'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { t } from '../../i18n'
import type { GitFileDiffResult, Platform } from '../../platform/types'
import { requestAgentReviewFileDiff } from '../../shell/gitAgentHandoff'
import { getGitState, refreshGitStatus, subscribeGit } from '../../shell/gitStore'
import { splitGitRelPath } from '../../shell/gitTreeModel'
import { openConfirmDialog } from '../../shell/uiStore'
import { Icon, Sparkles } from '../../ui/Icon'
import { buildSplitDiffRows, type DiffWordSegment } from './diffModel'

export interface GitDiffViewProps {
  platform: Platform
  workspaceRoot: string
  relPath: string
  staged: boolean
  commitSha?: string
  commitTitle?: string
  onStagedChange?: (nextStaged: boolean) => void
  onOpenOriginal?: (absPath: string) => void
  onNotify?: (level: 'info' | 'success' | 'warning' | 'error', msg: string) => void
}

function renderSegments(
  segments: DiffWordSegment[] | undefined,
  fallback: string,
  kind: 'add' | 'del' | 'context',
) {
  if (!segments || segments.length === 0) return fallback
  const markClass = kind === 'del' ? 'wb-gitdiff-mark-del' : 'wb-gitdiff-mark-add'
  return segments.map((seg, i) =>
    seg.changed ? (
      <mark key={i} className={markClass}>
        {seg.text}
      </mark>
    ) : (
      <span key={i}>{seg.text}</span>
    ),
  )
}

export function GitDiffView({
  platform,
  workspaceRoot,
  relPath,
  staged,
  commitSha,
  commitTitle,
  onStagedChange,
  onOpenOriginal,
  onNotify,
}: GitDiffViewProps) {
  const gitState = useSyncExternalStore(subscribeGit, getGitState)
  const isHistory = Boolean(commitSha)
  const [mode, setMode] = useState<'split' | 'unified'>('split')
  const [diff, setDiff] = useState<GitFileDiffResult | null>(null)
  const [historyMeta, setHistoryMeta] = useState<{ shortSha: string; title: string } | null>(
    commitSha ? { shortSha: commitSha.slice(0, 7), title: commitTitle ?? '' } : null,
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    if (commitSha) {
      void platform
        .gitCommitDiff(workspaceRoot, commitSha, relPath)
        .then((res) => {
          if (cancelled) return
          setHistoryMeta({ shortSha: res.shortSha, title: res.title })
          setDiff(res.selectedFile)
          setError(null)
          setLoading(false)
        })
        .catch((err) => {
          if (cancelled) return
          setError(err instanceof Error ? err.message : String(err))
          setLoading(false)
        })
    } else {
      void platform
        .gitFileDiff(workspaceRoot, relPath, staged)
        .then((res) => {
          if (cancelled) return
          setDiff(res)
          setError(null)
          setLoading(false)
        })
        .catch((err) => {
          if (cancelled) return
          setError(err instanceof Error ? err.message : String(err))
          setLoading(false)
        })
    }
    return () => {
      cancelled = true
    }
  }, [platform, workspaceRoot, relPath, staged, commitSha, gitState.revision, reloadTick])

  const { name } = splitGitRelPath(relPath)
  const absPath = `${workspaceRoot.replace(/\/+$/, '')}/${relPath.replace(/^\/+/, '')}`

  const splitHunks = useMemo(
    () => (diff ? diff.hunks.map((h) => ({ hunk: h, rows: buildSplitDiffRows(h) })) : []),
    [diff],
  )

  const handleToggleStage = async () => {
    if (busy || isHistory) return
    setBusy(true)
    try {
      if (staged) {
        await platform.gitUnstage(workspaceRoot, [relPath])
        onStagedChange?.(false)
      } else {
        await platform.gitStage(workspaceRoot, [relPath])
        onStagedChange?.(true)
      }
      await refreshGitStatus(workspaceRoot, platform)
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleHunkAction = async (kind: 'stage' | 'unstage' | 'discard', hunkIndex: number) => {
    if (busy || isHistory) return
    if (kind === 'discard') {
      const confirmed = await openConfirmDialog({
        title: t('git.diff.hunkDiscardConfirmTitle'),
        message: t('git.diff.hunkDiscardConfirmMessage', {
          path: relPath,
          index: hunkIndex + 1,
        }),
        confirmLabel: t('git.diff.hunkDiscardConfirmAction'),
        cancelLabel: t('dialog.cancel'),
        tone: 'danger',
      })
      if (!confirmed) return
    }
    setBusy(true)
    try {
      if (kind === 'stage') {
        await platform.gitStageHunk(workspaceRoot, relPath, hunkIndex)
        onNotify?.('info', t('git.toast.hunkStaged'))
      } else if (kind === 'unstage') {
        await platform.gitUnstageHunk(workspaceRoot, relPath, hunkIndex)
        onNotify?.('info', t('git.toast.hunkUnstaged'))
      } else {
        await platform.gitDiscardHunk(workspaceRoot, relPath, hunkIndex)
        onNotify?.('info', t('git.toast.hunkDiscarded'))
      }
      await refreshGitStatus(workspaceRoot, platform)
      setReloadTick((n) => n + 1)
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleReviewWithAgent = async () => {
    if (busy || isHistory) return
    setBusy(true)
    try {
      await requestAgentReviewFileDiff({
        workspaceRoot,
        relPath,
        staged,
        diff,
        plat: platform,
      })
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const renderHunkActions = (hunkIndex: number) => {
    if (isHistory) return null
    return (
      <span className="wb-gitdiff-hunk-actions">
        {staged ? (
          <button
            type="button"
            className="wb-gitdiff-hunk-btn is-soft"
            data-action="git-hunk-unstage"
            data-hunk-index={hunkIndex}
            disabled={busy}
            onClick={() => void handleHunkAction('unstage', hunkIndex)}
          >
            {t('git.diff.hunkUnstage')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="wb-gitdiff-hunk-btn is-soft"
              data-action="git-hunk-stage"
              data-hunk-index={hunkIndex}
              disabled={busy}
              onClick={() => void handleHunkAction('stage', hunkIndex)}
            >
              {t('git.diff.hunkStage')}
            </button>
            <button
              type="button"
              className="wb-gitdiff-hunk-btn is-danger"
              data-action="git-hunk-discard"
              data-hunk-index={hunkIndex}
              disabled={busy}
              onClick={() => void handleHunkAction('discard', hunkIndex)}
            >
              {t('git.diff.hunkDiscard')}
            </button>
          </>
        )}
      </span>
    )
  }

  const leftColLabel = isHistory
    ? (diff?.oldLabel ?? 'Parent')
    : staged
      ? t('git.diff.headBefore')
      : t('git.diff.indexBefore')
  const rightColLabel = isHistory
    ? (diff?.newLabel ?? historyMeta?.shortSha ?? '')
    : staged
      ? t('git.diff.stagedVersion')
      : t('git.diff.workingVersion')

  return (
    <div
      className="wb-gitdiff-root"
      data-testid="git-diff-view"
      data-diff-mode={mode}
      data-diff-history={isHistory ? 'true' : 'false'}
    >
      <div className="wb-gitdiff-header">
        <div className="wb-gitdiff-fileinfo">
          {isHistory && historyMeta && (
            <span className="wb-gitdiff-commit-pill" data-testid="git-diff-commit-sha">
              {historyMeta.shortSha}
            </span>
          )}
          <span className="wb-gitdiff-filename">{name}</span>
          <span className="wb-gitdiff-relpath" title={relPath}>
            {relPath}
          </span>
          {isHistory && historyMeta?.title && (
            <span className="wb-gitdiff-commit-title" title={historyMeta.title}>
              {historyMeta.title}
            </span>
          )}
          {diff && !diff.isBinary && !diff.isTooLarge && (
            <span className="wb-gitdiff-stats" data-testid="git-diff-stats">
              <span className="wb-gitdiff-stat-add">+{diff.added}</span>
              <span className="wb-gitdiff-stat-del">−{diff.deleted}</span>
            </span>
          )}
        </div>

        <div className="wb-gitdiff-actions">
          <div className="wb-gitdiff-seg" role="tablist" aria-label={t('git.diff.viewModeAria')}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'unified'}
              className={`wb-gitdiff-seg-btn${mode === 'unified' ? ' is-active' : ''}`}
              data-diff-mode-btn="unified"
              onClick={() => setMode('unified')}
            >
              {t('git.diff.unified')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'split'}
              className={`wb-gitdiff-seg-btn${mode === 'split' ? ' is-active' : ''}`}
              data-diff-mode-btn="split"
              onClick={() => setMode('split')}
            >
              {t('git.diff.split')}
            </button>
          </div>

          {!isHistory && (
            <>
              <button
                type="button"
                className="wb-gitdiff-btn is-soft"
                data-action="git-diff-review-agent"
                disabled={busy || loading || Boolean(error)}
                title={t('git.diff.reviewWithAgentTooltip')}
                onClick={() => void handleReviewWithAgent()}
              >
                <Icon icon={Sparkles} size={12} />
                <span>{t('git.diff.reviewWithAgent')}</span>
              </button>

              <button
                type="button"
                className="wb-gitdiff-btn is-soft"
                data-action="git-diff-toggle-stage"
                disabled={busy}
                onClick={() => void handleToggleStage()}
              >
                {staged ? t('git.action.unstage') : t('git.action.stage')}
              </button>
            </>
          )}

          {onOpenOriginal && diff?.status !== 'D' && (
            <button
              type="button"
              className="wb-gitdiff-btn"
              data-action="git-diff-open-file"
              onClick={() => onOpenOriginal(absPath)}
            >
              {t('git.diff.openOriginal')}
            </button>
          )}
        </div>
      </div>

      <div className={`wb-gitdiff-subhead${mode === 'unified' ? ' is-unified' : ''}`}>
        {mode === 'split' ? (
          <>
            <div className="wb-gitdiff-subhead-col">
              <span>{leftColLabel}</span>
              {!isHistory && diff?.headShort && (
                <span className="wb-gitdiff-sha">{diff.headShort}</span>
              )}
            </div>
            <div className="wb-gitdiff-subhead-col">
              <span>{rightColLabel}</span>
              <span className="wb-gitdiff-stagepill">
                {isHistory
                  ? t('git.diff.historyBadge')
                  : staged
                    ? t('git.diff.badgeStaged')
                    : t('git.diff.badgeUnstaged')}
              </span>
            </div>
          </>
        ) : (
          <div className="wb-gitdiff-subhead-col">
            <span>
              {leftColLabel} → {rightColLabel}
            </span>
            <span className="wb-gitdiff-stagepill">
              {isHistory
                ? t('git.diff.historyBadge')
                : staged
                  ? t('git.diff.badgeStaged')
                  : t('git.diff.badgeUnstaged')}
            </span>
          </div>
        )}
      </div>

      {loading && !diff ? (
        <div className="wb-gitdiff-state">{t('git.diff.loading')}</div>
      ) : error ? (
        <div className="wb-gitdiff-state" role="alert">
          <div className="wb-gitdiff-state-title">{t('git.diff.errorTitle')}</div>
          <div>{error}</div>
        </div>
      ) : diff?.isBinary ? (
        <div className="wb-gitdiff-state" data-testid="git-diff-binary">
          <div className="wb-gitdiff-state-title">{t('git.diff.binaryTitle')}</div>
          <div>{t('git.diff.binaryDesc')}</div>
        </div>
      ) : diff?.isTooLarge ? (
        <div className="wb-gitdiff-state" data-testid="git-diff-large">
          <div className="wb-gitdiff-state-title">{t('git.diff.largeTitle')}</div>
          <div>{t('git.diff.largeDesc')}</div>
        </div>
      ) : !diff || diff.hunks.length === 0 ? (
        <div className="wb-gitdiff-state" data-testid="git-diff-empty">
          <div className="wb-gitdiff-state-title">{t('git.diff.emptyTitle')}</div>
          <div>{t('git.diff.emptyDesc')}</div>
        </div>
      ) : mode === 'split' ? (
        <div className="wb-gitdiff-scroll" data-testid="git-diff-split-body">
          {splitHunks.map(({ hunk, rows }, hi) => (
            <div key={hi} className="wb-gitdiff-hunk">
              <div className="wb-gitdiff-hunk-bar">
                <div className="wb-gitdiff-hunk-cell">
                  <span className="wb-gitdiff-hunk-header-text">{hunk.header}</span>
                </div>
                <div className="wb-gitdiff-hunk-cell is-with-actions">
                  <span className="wb-gitdiff-hunk-header-text">{hunk.header}</span>
                  {renderHunkActions(hi)}
                </div>
              </div>
              {rows.map((row, ri) => (
                <div key={ri} className="wb-gitdiff-split-row">
                  <div className={`wb-gitdiff-cell is-${row.left.kind}`}>
                    <span className="wb-gitdiff-lno">{row.left.lineNo ?? ''}</span>
                    <span className={`wb-gitdiff-sign is-${row.left.kind}`}>
                      {row.left.kind === 'del' ? '−' : ''}
                    </span>
                    <span className="wb-gitdiff-code">
                      {row.left.kind === 'del'
                        ? renderSegments(row.left.segments, row.left.content, 'del')
                        : row.left.content}
                    </span>
                  </div>
                  <div className={`wb-gitdiff-cell is-${row.right.kind}`}>
                    <span className="wb-gitdiff-lno">{row.right.lineNo ?? ''}</span>
                    <span className={`wb-gitdiff-sign is-${row.right.kind}`}>
                      {row.right.kind === 'add' ? '+' : ''}
                    </span>
                    <span className="wb-gitdiff-code">
                      {row.right.kind === 'add'
                        ? renderSegments(row.right.segments, row.right.content, 'add')
                        : row.right.content}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className="wb-gitdiff-scroll" data-testid="git-diff-unified-body">
          {diff.hunks.map((hunk, hi) => (
            <div key={hi} className="wb-gitdiff-hunk">
              <div className="wb-gitdiff-hunk-bar is-unified">
                <div className="wb-gitdiff-hunk-cell is-with-actions">
                  <span className="wb-gitdiff-hunk-header-text">{hunk.header}</span>
                  {renderHunkActions(hi)}
                </div>
              </div>
              {hunk.lines.map((line, li) => (
                <div key={li} className={`wb-gitdiff-unified-row is-${line.kind}`}>
                  <span className="wb-gitdiff-lno">{line.oldLine ?? ''}</span>
                  <span className="wb-gitdiff-lno">{line.newLine ?? ''}</span>
                  <span className={`wb-gitdiff-sign is-${line.kind}`}>
                    {line.kind === 'del' ? '−' : line.kind === 'add' ? '+' : ''}
                  </span>
                  <span className="wb-gitdiff-code">{line.content}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
