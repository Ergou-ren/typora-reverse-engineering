import { EditorState, Compartment, type Extension } from '@codemirror/state'
import { EditorView, keymap, highlightActiveLine } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { hybridModeView } from './hybridView'

export const hybridCompartment = new Compartment()

export type EditorMode = 'hybrid' | 'source'

// Own highlight style built from palette tokens — no underlined headings,
// no cold blues. Applies in both modes (source mode shows punctuation muted).
const workbenchHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: '700', color: 'var(--ink)' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.link, color: 'var(--accent)' },
  { tag: tags.url, color: 'var(--accent-soft)' },
  { tag: tags.monospace, fontFamily: 'var(--mono-font)' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.quote, color: 'var(--ink-soft)' },
  // Markdown punctuation (marks) muted in source mode
  { tag: tags.processingInstruction, color: 'var(--ink-faint)' },
  { tag: tags.punctuation, color: 'var(--ink-faint)' },
  { tag: tags.contentSeparator, color: 'var(--ink-faint)' },
])

const docFont =
  '"Charter", "Iowan Old Style", Georgia, "PingFang SC", serif'
const monoFont = '"SF Mono", Menlo, "PingFang SC", monospace'

const hybridTheme = EditorView.theme({
  '.cm-scroller, .cm-content': {
    fontFamily: docFont,
    fontSize: '17px',
    lineHeight: '1.65',
  },
})

const sourceTheme = EditorView.theme({
  '.cm-scroller, .cm-content': {
    fontFamily: monoFont,
    fontSize: '14px',
    lineHeight: '1.6',
  },
  '.cm-activeLine': {
    backgroundColor: 'rgba(166, 90, 46, 0.06)',
  },
})

export function modeExtension(mode: EditorMode): Extension {
  return mode === 'hybrid'
    ? [hybridModeView(), hybridTheme]
    : [sourceTheme, highlightActiveLine()]
}

export interface CreateEditorOptions {
  parent: HTMLElement
  doc: string
  initialMode?: EditorMode
  onToggleMode: () => void
  onDocChanged: () => void
}

export function createMarkdownEditor(opts: CreateEditorOptions): EditorView {
  const mode = opts.initialMode ?? 'hybrid'
  const state = EditorState.create({
    doc: opts.doc,
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      history(),
      keymap.of([
        {
          key: 'Mod-/',
          run: () => {
            opts.onToggleMode()
            return true
          },
        },
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      markdown({ extensions: [GFM] }),
      syntaxHighlighting(workbenchHighlight),
      hybridCompartment.of(modeExtension(mode)),
      EditorView.lineWrapping,
      EditorView.updateListener.of((u) => {
        if (u.docChanged) opts.onDocChanged()
      }),
    ],
  })
  return new EditorView({ state, parent: opts.parent })
}

export function toggleMode(view: EditorView, current: EditorMode): EditorMode {
  const next: EditorMode = current === 'hybrid' ? 'source' : 'hybrid'
  view.dispatch({
    effects: hybridCompartment.reconfigure(modeExtension(next)),
  })
  return next
}
