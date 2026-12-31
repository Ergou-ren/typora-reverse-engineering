// Main Stage Git Diff View — Scheme 3 v2 default Split Diff + Unified toggle
// with word-level inline highlights, quick stage/unstage, and open-file action
// (ADR 0023, Issue #318). Lazily bundled with `modules/git/`.
import './styles.css'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { t } from '../../i18n'
import type { GitFileDiffResult, Platform } from '../../platform/types'
import { requestAgentReviewFileDiff } from '../../shell/gitAgentHandoff'
import { getGitState, refreshGitStatus, subscribeGit } from '../../shell/gitStore'
import { splitGitRelPath } from '../../shell/gitTreeModel'
import { Icon, Sparkles } from '../../ui/Icon'
import { buildSplitDiffRows, type DiffWordSegment } from './diffModel'

export interface GitDiffViewProps {
  platform: Platform
  workspaceRoot: string
  relPath: string
  staged: boolean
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
  onStagedChange,
  onOpenOriginal,
  onNotify,
}: GitDiffViewProps) {
  const gitState = useSyncExternalStore(subscribeGit, getGitState)
  const [mode, setMode] = useState<'split' | 'unified'>('split')
  const [diff, setDiff] = useState<GitFileDiffResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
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
    return () => {
      cancelled = true
    }
  }, [platform, workspaceRoot, relPath, staged, gitState.revision])

  const { name } = splitGitRelPath(relPath)
  const absPath = `${workspaceRoot.replace(/\/+$/, '')}/${relPath.replace(/^\/+/, '')}`

  const splitHunks = useMemo(
    () => (diff ? diff.hunks.map((h) => ({ hunk: h, rows: buildSplitDiffRows(h) })) : []),
    [diff],
  )

  const handleToggleStage = async () => {
    if (busy) return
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

  const handleReviewWithAgent = async () => {
    if (busy) return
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

  return (
    <div className="wb-gitdiff-root" data-testid="git-diff-view" data-diff-mode={mode}>
      <div className="wb-gitdiff-header">
        <div className="wb-gitdiff-fileinfo">
          <span className="wb-gitdiff-filename">{name}</span>
          <span className="wb-gitdiff-relpath" title={relPath}>
            {relPath}
          </span>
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
              <span>{staged ? t('git.diff.headBefore') : t('git.diff.indexBefore')}</span>
              {diff?.headShort && <span className="wb-gitdiff-sha">{diff.headShort}</span>}
            </div>
            <div className="wb-gitdiff-subhead-col">
              <span>{staged ? t('git.diff.stagedVersion') : t('git.diff.workingVersion')}</span>
              <span className="wb-gitdiff-stagepill">
                {staged ? t('git.diff.badgeStaged') : t('git.diff.badgeUnstaged')}
              </span>
            </div>
          </>
        ) : (
          <div className="wb-gitdiff-subhead-col">
            <span>
              {staged ? t('git.diff.headBefore') : t('git.diff.indexBefore')} →{' '}
              {staged ? t('git.diff.stagedVersion') : t('git.diff.workingVersion')}
            </span>
            <span className="wb-gitdiff-stagepill">
              {staged ? t('git.diff.badgeStaged') : t('git.diff.badgeUnstaged')}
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
                <div className="wb-gitdiff-hunk-cell">{hunk.header}</div>
                <div className="wb-gitdiff-hunk-cell">{hunk.header}</div>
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
                <div className="wb-gitdiff-hunk-cell">{hunk.header}</div>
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
