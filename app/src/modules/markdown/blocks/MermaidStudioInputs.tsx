// Shared IME-safe inline and inspector text inputs for MermaidVisualStudio
// (ADR 0022, Issues #311 & #313).
import { useEffect, useRef, useState, type RefObject } from 'react'

export interface InlineLabelInputProps {
  initialValue: string
  onCommit: (next: string) => void
  onCancel: () => void
}

export function InlineLabelInput({ initialValue, onCommit, onCancel }: InlineLabelInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const settledRef = useRef(false)
  const composingRef = useRef(false)
  const [draft, setDraft] = useState(initialValue)

  useEffect(() => {
    const el = inputRef.current
    if (el) {
      el.focus({ preventScroll: true })
      el.select()
    }
  }, [])

  const finishCommit = (val: string) => {
    if (settledRef.current) return
    settledRef.current = true
    onCommit(val)
  }

  const finishCancel = () => {
    if (settledRef.current) return
    settledRef.current = true
    onCancel()
  }

  return (
    <input
      ref={inputRef}
      type="text"
      className="wb-ms-node-input"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onCompositionStart={() => {
        composingRef.current = true
      }}
      onCompositionEnd={() => {
        composingRef.current = false
      }}
      onKeyDown={(e) => {
        if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          finishCommit(draft)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          finishCancel()
        }
      }}
      onBlur={() => finishCommit(draft)}
    />
  )
}

export interface InspectorTextInputProps {
  initialValue: string
  testId: string
  inputRef?: RefObject<HTMLInputElement | null>
  normalize?: (raw: string) => string
  onCommit: (next: string) => void
}

export function InspectorTextInput({
  initialValue,
  testId,
  inputRef,
  normalize,
  onCommit,
}: InspectorTextInputProps) {
  const [draft, setDraft] = useState(initialValue)
  const composingRef = useRef(false)
  const skipBlurRef = useRef(false)

  const commitDraft = (val: string) => {
    const next = normalize ? normalize(val) : val
    setDraft(next)
    if (next !== initialValue) {
      onCommit(next)
    }
  }

  return (
    <input
      ref={inputRef}
      type="text"
      className="wb-ms-inspector-input"
      data-testid={testId}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onCompositionStart={() => {
        composingRef.current = true
      }}
      onCompositionEnd={() => {
        composingRef.current = false
      }}
      onKeyDown={(e) => {
        if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          skipBlurRef.current = true
          commitDraft(draft)
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          skipBlurRef.current = true
          setDraft(initialValue)
          e.currentTarget.blur()
        }
      }}
      onBlur={() => {
        if (skipBlurRef.current) {
          skipBlurRef.current = false
          return
        }
        commitDraft(draft)
      }}
    />
  )
}
