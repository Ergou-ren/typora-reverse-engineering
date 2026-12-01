import { useEffect, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { markdown } from '@codemirror/lang-markdown'

interface SourceEditorProps {
  initialMarkdown: string
  onChange: (markdown: string) => void
}

export function SourceEditor({ initialMarkdown, onChange }: SourceEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const onChangeRef = useRef(onChange)
  const initialMarkdownRef = useRef(initialMarkdown)

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    if (!hostRef.current) return

    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: initialMarkdownRef.current,
        extensions: [
          basicSetup,
          markdown(),
          EditorView.lineWrapping,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              onChangeRef.current(update.state.doc.toString())
            }
          }),
          EditorView.theme({
            '&': {
              height: '100%',
              fontSize: '14px',
              backgroundColor: 'transparent',
            },
            '.cm-scroller': {
              fontFamily:
                'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              lineHeight: '1.65',
            },
            '.cm-content': {
              padding: '32px 0 80px',
            },
            '.cm-line': {
              paddingInline: '0',
            },
            '&.cm-focused': {
              outline: 'none',
            },
          }),
        ],
      }),
    })

    view.focus()

    return () => {
      view.destroy()
    }
  }, [])

  return <div ref={hostRef} className="source-editor" data-projection="source" />
}
