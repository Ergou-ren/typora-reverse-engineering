import { useEffect, useImperativeHandle, useRef } from 'react'
import { Crepe } from '@milkdown/crepe'
import { editorViewCtx, remarkStringifyOptionsCtx } from '@milkdown/kit/core'
import { replaceAll } from '@milkdown/kit/utils'
import { insertImageInputRule } from '@milkdown/kit/preset/commonmark'
import type { Node as ProseMirrorNode } from '@milkdown/prose/model'
import {
  delayedBlockEnterPlugin,
  disableNativeBlockInputRules,
  markdownLinkInputRule,
} from './lib/inputTransformations'
import { activeInlineExpansionPlugin } from './lib/inlineExpansion'
import { typoraTableKeymap } from './lib/tableBehavior'
import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/frame.css'

export interface HybridEditorHandle {
  getMarkdown: () => string
  getDocument: () => ProseMirrorNode | null
  getDocumentJson: () => unknown
  replaceMarkdown: (markdown: string) => void
  focus: () => void
}

interface HybridEditorProps {
  initialMarkdown: string
  onMarkdownChange: (markdown: string) => void
  onDocumentChange?: (documentJson: unknown) => void
  onReady?: () => void
  ref: React.Ref<HybridEditorHandle>
}

export function HybridEditor({
  initialMarkdown,
  onMarkdownChange,
  onDocumentChange,
  onReady,
  ref,
}: HybridEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const crepeRef = useRef<Crepe | null>(null)
  const onMarkdownChangeRef = useRef(onMarkdownChange)
  const onDocumentChangeRef = useRef(onDocumentChange)
  const onReadyRef = useRef(onReady)
  const initialMarkdownRef = useRef(initialMarkdown)

  useEffect(() => {
    onMarkdownChangeRef.current = onMarkdownChange
    onDocumentChangeRef.current = onDocumentChange
    onReadyRef.current = onReady
  }, [onMarkdownChange, onDocumentChange, onReady])

  useImperativeHandle(ref, () => ({
    getMarkdown: () => crepeRef.current?.getMarkdown() ?? initialMarkdownRef.current,
    getDocument: () => {
      const crepe = crepeRef.current
      if (!crepe) return null
      return crepe.editor.action((ctx) => ctx.get(editorViewCtx).state.doc)
    },
    getDocumentJson: () => {
      const crepe = crepeRef.current
      if (!crepe) return null
      return crepe.editor.action((ctx) => ctx.get(editorViewCtx).state.doc.toJSON())
    },
    replaceMarkdown: (markdown: string) => {
      const crepe = crepeRef.current
      if (!crepe) return
      crepe.editor.action(replaceAll(markdown, false))
    },
    focus: () => {
      hostRef.current?.querySelector<HTMLElement>('.ProseMirror')?.focus()
    },
  }))

  useEffect(() => {
    if (!hostRef.current) return

    const crepe = new Crepe({
      root: hostRef.current,
      defaultValue: initialMarkdownRef.current,
      features: {
        [Crepe.Feature.AI]: false,
        [Crepe.Feature.TopBar]: false,
      },
    })

    crepe.editor.use([
      disableNativeBlockInputRules,
      delayedBlockEnterPlugin,
      insertImageInputRule,
      markdownLinkInputRule,
      activeInlineExpansionPlugin,
      ...typoraTableKeymap,
    ])
    crepe.editor.config((ctx) => {
      ctx.update(remarkStringifyOptionsCtx, (options) => ({
        ...options,
        bullet: '-' as const,
        rule: '-' as const,
      }))
    })

    crepe.on((listener) => {
      listener.markdownUpdated((_ctx, markdown) => {
        onMarkdownChangeRef.current(markdown)
      })
      listener.updated((_ctx, doc: ProseMirrorNode) => {
        onDocumentChangeRef.current?.(doc.toJSON())
      })
    })

    let cancelled = false
    void crepe.create().then(() => {
      if (!cancelled) {
        crepeRef.current = crepe
        onReadyRef.current?.()
      }
    })

    return () => {
      cancelled = true
      crepeRef.current = null
      void crepe.destroy()
    }
  }, [])

  return <div ref={hostRef} className="hybrid-editor" data-projection="hybrid" />
}
