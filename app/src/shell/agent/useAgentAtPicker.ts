// Shared React hook powering the `@` workspace file/directory fuzzy picker across
// both AntigravityPanel and CodexPanel composers (Issue #358).

import {
  useCallback,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react'
import { getWorkspaceFiles } from '../workspaceFiles'
import {
  buildAtCandidates,
  extractAtQuery,
  rankAtCandidates,
  replaceAtQuery,
  type AtQueryMatch,
  type RankedAtCandidate,
} from './atPickerModel'

export interface UseAgentAtPickerOptions {
  value: string
  onChangeValue: (next: string) => void
  onPickCandidate: (candidate: RankedAtCandidate) => void
  textareaRef: RefObject<HTMLTextAreaElement | null>
  composingRef: RefObject<boolean>
  workspaceFilesVersion: number
}

export function useAgentAtPicker({
  value,
  onChangeValue,
  onPickCandidate,
  textareaRef,
  composingRef,
  workspaceFilesVersion,
}: UseAgentAtPickerOptions) {
  const [atMatch, setAtMatch] = useState<AtQueryMatch | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)

  const allCandidates = useMemo(() => {
    void workspaceFilesVersion
    return buildAtCandidates(getWorkspaceFiles())
  }, [workspaceFilesVersion])

  const candidates = useMemo(
    () => (atMatch ? rankAtCandidates(allCandidates, atMatch.query) : []),
    [allCandidates, atMatch],
  )

  const clampedIndex =
    candidates.length === 0 ? 0 : Math.max(0, Math.min(activeIndex, candidates.length - 1))

  const close = useCallback(() => {
    setAtMatch(null)
    setActiveIndex(0)
  }, [])

  const syncFromInput = useCallback(
    (nextValue: string, selectionStart: number | null) => {
      if (composingRef.current) {
        setAtMatch(null)
        return
      }
      const pos = selectionStart ?? nextValue.length
      const nextMatch = extractAtQuery(nextValue, pos)
      setAtMatch((prev) => {
        if (!nextMatch) return null
        if (!prev || prev.query !== nextMatch.query || prev.start !== nextMatch.start) {
          setActiveIndex(0)
        }
        return nextMatch
      })
    },
    [composingRef],
  )

  const selectCandidate = useCallback(
    (candidate: RankedAtCandidate) => {
      if (!atMatch) return
      const replaced = replaceAtQuery(value, atMatch)
      onChangeValue(replaced.text)
      onPickCandidate(candidate)
      setAtMatch(null)
      setActiveIndex(0)
      const el = textareaRef.current
      if (el) {
        el.focus()
        const applySelection = () => {
          try {
            el.setSelectionRange(replaced.cursor, replaced.cursor)
          } catch {
            /* jsdom / detached guard */
          }
        }
        applySelection()
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(applySelection)
        }
      }
    },
    [atMatch, value, onChangeValue, onPickCandidate, textareaRef],
  )

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
        return false
      }
      if (!atMatch) return false

      if (e.key === 'ArrowDown') {
        if (candidates.length === 0) return false
        e.preventDefault()
        setActiveIndex((prev) => (prev + 1) % candidates.length)
        return true
      }
      if (e.key === 'ArrowUp') {
        if (candidates.length === 0) return false
        e.preventDefault()
        setActiveIndex((prev) => (prev - 1 + candidates.length) % candidates.length)
        return true
      }
      if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey) || e.key === 'Tab') {
        if (candidates.length === 0) return false
        e.preventDefault()
        const chosen = candidates[clampedIndex]
        if (chosen) selectCandidate(chosen)
        return true
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
        return true
      }
      return false
    },
    [composingRef, atMatch, candidates, clampedIndex, selectCandidate, close],
  )

  return {
    open: Boolean(atMatch),
    query: atMatch?.query ?? '',
    candidates,
    activeIndex: clampedIndex,
    setActiveIndex,
    syncFromInput,
    selectCandidate,
    handleKeyDown,
    close,
  }
}
