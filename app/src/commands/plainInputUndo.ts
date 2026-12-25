// Per-element isolated Undo/Redo tracker for ordinary text inputs (<input>,
// <textarea>) outside CodeMirror's `.cm-content` (Issue #223).
//
// Why this exists:
// On macOS, native Edit -> Undo / Redo menu accelerators (⌘Z / ⇧⌘Z) intercept
// keystrokes before they reach WKWebView and route to `onMenuCommand`. Calling
// `document.execCommand('undo')` blindly in WKWebView is unsafe because:
//   1. WKWebView shares a frame-level NSUndoManager, so invoking undo on an
//      empty <input> can leak into `.cm-content` or another hidden <input>;
//   2. React controlled inputs (e.g. Workspace Global Search) need native value
//      updates paired with a bubbling `input` event to stay in sync.
//
// Keeping an isolated, WeakMap-backed bounded history per `<input>` /
// `<textarea>` guarantees Undo/Redo affects ONLY the focused input (with safe
// no-op when its history is empty), works identically for shortcuts and Edit
// menu clicks, and adds zero `keydown` listeners (ADR 0002 compliant).

const MAX_INPUT_UNDO_DEPTH = 100
const TYPING_BURST_MS = 500

type InputElement = HTMLInputElement | HTMLTextAreaElement
type InputEditKind = 'insert' | 'delete' | 'other'

interface InputSnapshot {
  value: string
  selStart: number | null
  selEnd: number | null
}

interface InputHistoryState {
  undoStack: InputSnapshot[]
  redoStack: InputSnapshot[]
  current: InputSnapshot
  lastInputAt: number
  lastInputKind: InputEditKind | null
  composingBase: InputSnapshot | null
}

const histories = new WeakMap<InputElement, InputHistoryState>()
let applyingUndoRedo = false

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', 'password', 'number'])

/**
 * True when `target` is an ordinary editable text control (`<input>` of a text
 * type, `<textarea>`, or a standalone `contenteditable` outside `.cm-content`)
 * that owns its own local text-editing history.
 *
 * Explicitly returns `false` for CodeMirror's `.cm-content` (body & split-view
 * right pane), Markdown table cells (`.wb-table-cell` inside `.cm-content`),
 * and non-text inputs such as `<input type="checkbox">`.
 */
export function isPlainTextInputElement(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false
  if (target instanceof HTMLTextAreaElement) {
    return !target.disabled && !target.readOnly
  }
  if (target instanceof HTMLInputElement) {
    if (target.disabled || target.readOnly) return false
    const type = (target.type || 'text').toLowerCase()
    return TEXT_INPUT_TYPES.has(type)
  }
  if (target.closest('.cm-content') !== null) return false
  return target.closest('[contenteditable="true"], [contenteditable="plaintext-only"]') !== null
}

function isTrackedTextField(target: EventTarget | null): target is InputElement {
  return (
    (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
    isPlainTextInputElement(target)
  )
}

function snapshotOf(el: InputElement): InputSnapshot {
  let selStart: number | null = null
  let selEnd: number | null = null
  try {
    selStart = el.selectionStart
    selEnd = el.selectionEnd
  } catch {
    // Some input types (e.g. number) throw on selectionStart/End access.
  }
  return { value: el.value, selStart, selEnd }
}

function ensureHistory(el: InputElement): InputHistoryState {
  let st = histories.get(el)
  if (!st) {
    st = {
      undoStack: [],
      redoStack: [],
      current: snapshotOf(el),
      lastInputAt: 0,
      lastInputKind: null,
      composingBase: null,
    }
    histories.set(el, st)
  }
  return st
}

function classifyInputType(inputType: string): InputEditKind {
  if (!inputType) return 'other'
  if (inputType.startsWith('insert')) return 'insert'
  if (inputType.startsWith('delete')) return 'delete'
  return 'other'
}

function pushUndoEntry(st: InputHistoryState, snap: InputSnapshot): void {
  const top = st.undoStack[st.undoStack.length - 1]
  if (top && top.value === snap.value) return
  st.undoStack.push(snap)
  if (st.undoStack.length > MAX_INPUT_UNDO_DEPTH) {
    st.undoStack.shift()
  }
}

function setNativeFieldValue(el: InputElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (setter) setter.call(el, value)
  else el.value = value
}

function applySnapshot(el: InputElement, snap: InputSnapshot, action: 'undo' | 'redo'): void {
  applyingUndoRedo = true
  try {
    setNativeFieldValue(el, snap.value)
    if (snap.selStart !== null && snap.selEnd !== null) {
      try {
        el.setSelectionRange(snap.selStart, snap.selEnd)
      } catch {
        // Ignore input types that do not support selection ranges.
      }
    }
    const inputType = action === 'undo' ? 'historyUndo' : 'historyRedo'
    const ev =
      typeof InputEvent === 'function'
        ? new InputEvent('input', { bubbles: true, inputType })
        : new Event('input', { bubbles: true })
    el.dispatchEvent(ev)
  } finally {
    applyingUndoRedo = false
  }
}

/**
 * Installs document-level capture listeners (`focusin`, `beforeinput`, `input`,
 * `compositionstart`, `compositionend`) to maintain isolated per-field Undo /
 * Redo stacks for every plain `<input>` / `<textarea>`. Adds zero `keydown`
 * listeners.
 */
export function installPlainInputUndoTracker(doc: Document = document): () => void {
  const onFocusIn = (e: Event) => {
    if (!isTrackedTextField(e.target)) return
    const st = ensureHistory(e.target)
    const snap = snapshotOf(e.target)
    if (st.current.value !== snap.value) {
      st.current = snap
      st.lastInputAt = 0
      st.lastInputKind = null
      st.composingBase = null
    }
  }

  const onBeforeInput = (e: Event) => {
    if (applyingUndoRedo) return
    const ie = e as InputEvent
    if (ie.isComposing) return
    if (!isTrackedTextField(e.target)) return
    const st = ensureHistory(e.target)
    const snap = snapshotOf(e.target)
    if (st.current.value !== snap.value) {
      st.current = snap
      st.lastInputAt = 0
      st.lastInputKind = null
    }
  }

  const onCompositionStart = (e: Event) => {
    if (!isTrackedTextField(e.target)) return
    const st = ensureHistory(e.target)
    const snap = snapshotOf(e.target)
    if (st.current.value !== snap.value) st.current = snap
    st.composingBase = st.current
  }

  const onCompositionEnd = (e: Event) => {
    if (applyingUndoRedo) return
    if (!isTrackedTextField(e.target)) return
    const st = ensureHistory(e.target)
    const next = snapshotOf(e.target)
    const base = st.composingBase ?? st.current
    st.composingBase = null
    if (next.value === base.value) {
      st.current = next
      return
    }
    pushUndoEntry(st, base)
    st.redoStack.length = 0
    st.current = next
    st.lastInputAt = Date.now()
    st.lastInputKind = 'other'
  }

  const onInput = (e: Event) => {
    if (applyingUndoRedo) return
    const ie = e as InputEvent
    if (ie.isComposing) return
    if (!isTrackedTextField(e.target)) return
    const st = ensureHistory(e.target)
    if (st.composingBase !== null) return
    const next = snapshotOf(e.target)
    if (next.value === st.current.value) {
      st.current = next
      return
    }
    const now = Date.now()
    const inputType = typeof ie.inputType === 'string' ? ie.inputType : ''
    const kind = classifyInputType(inputType)
    const isPaste = inputType === 'insertFromPaste' || inputType === 'insertFromDrop'
    const coalesceInsert =
      !isPaste &&
      kind === 'insert' &&
      st.lastInputKind === 'insert' &&
      now - st.lastInputAt < TYPING_BURST_MS &&
      st.undoStack.length > 0
    if (!coalesceInsert) {
      pushUndoEntry(st, st.current)
    }
    st.redoStack.length = 0
    st.current = next
    st.lastInputAt = now
    st.lastInputKind = isPaste ? 'other' : kind
  }

  doc.addEventListener('focusin', onFocusIn, true)
  doc.addEventListener('beforeinput', onBeforeInput, true)
  doc.addEventListener('compositionstart', onCompositionStart, true)
  doc.addEventListener('compositionend', onCompositionEnd, true)
  doc.addEventListener('input', onInput, true)

  if (isTrackedTextField(doc.activeElement)) {
    ensureHistory(doc.activeElement)
  }

  return () => {
    doc.removeEventListener('focusin', onFocusIn, true)
    doc.removeEventListener('beforeinput', onBeforeInput, true)
    doc.removeEventListener('compositionstart', onCompositionStart, true)
    doc.removeEventListener('compositionend', onCompositionEnd, true)
    doc.removeEventListener('input', onInput, true)
  }
}

/**
 * Executes Undo or Redo strictly within `target` (never touching any other
 * input or CodeMirror editor). Returns `true` when `target`'s content changed,
 * or `false` when its own history stack is empty (safe no-op).
 */
export function performPlainInputUndoRedo(target: HTMLElement, action: 'undo' | 'redo'): boolean {
  if (isTrackedTextField(target)) {
    const st = histories.get(target)
    if (!st) return false
    const live = snapshotOf(target)
    if (live.value !== st.current.value) {
      // Programmatic update happened after our last recorded input: record the
      // prior state as undoable only if the live value diverged cleanly.
      pushUndoEntry(st, st.current)
      st.redoStack.length = 0
      st.current = live
    }
    if (action === 'undo') {
      if (st.undoStack.length === 0) return false
      const prev = st.undoStack.pop()!
      st.redoStack.push(st.current)
      st.current = prev
      st.lastInputAt = 0
      st.lastInputKind = null
      applySnapshot(target, prev, 'undo')
      return true
    }
    if (st.redoStack.length === 0) return false
    const next = st.redoStack.pop()!
    st.undoStack.push(st.current)
    st.current = next
    st.lastInputAt = 0
    st.lastInputKind = null
    applySnapshot(target, next, 'redo')
    return true
  }
  // Standalone non-CM contenteditable fallback.
  if (isPlainTextInputElement(target) && typeof document.execCommand === 'function') {
    try {
      return document.execCommand(action)
    } catch {
      return false
    }
  }
  return false
}
