import { DEFAULT_SETTINGS } from '../../settings/store'
import { searchFlashField } from './searchFlash'
import { EditorState, Compartment, Prec, type Extension, type Text } from '@codemirror/state'
import {
  EditorView,
  keymap,
  highlightActiveLine,
  type KeyBinding,
  type ViewUpdate,
} from '@codemirror/view'
import { history, standardKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { search } from '@codemirror/search'
import { createSearchPanel } from './find'
import { imageImportExtension, type ImageImportOptions } from './imageImport'
import { pasteUrlExtension } from './pasteUrl'
import { richPasteExtension } from './richPaste'
import { markdownLinkExtension, type LinkHit } from './links'
import { wikilinkAutocompleteExtension } from './wikilinkComplete'
import type { PlatformOS } from '../../platform/types'
import { sharedMarkdownExtensions } from './parserConfig'
import { blockLayerExtension, mathRenderReadyEffect } from './blocks'
import { blockArrowKeys } from './blocks/arrowKeys'
import { onKatexReady } from './mathrender'
import { syntaxHighlighting, HighlightStyle, syntaxTree, indentUnit } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { hybridModeView } from './hybridView'
import { markdownEnterExtension } from './enter'
import { paragraphGapKeymapExtension } from './paragraphGap'
import { footnoteNumberingPlugin } from './footnoteNumbering'
import { linkDefinitionsPlugin } from './linkRefs'
import { docPathField, sendToTerminalFacet, type SendToTerminalHandler } from './docState'
import { previewOnlyFacet } from './eligibility'
import { bindingsForScopes, type BindingTable } from '../../commands/keymap'
import { runCommand, cmdLog, menuOwnedKeys, type Scope } from '../../commands'
import { cardForView } from '../../shell/cardViews'
import {
  inlineProseTabs,
  normalizeTabIndent,
  tabIndentSettingFacet,
  type TabIndentInput,
} from './tabIndent'

export const hybridCompartment = new Compartment()
export const keymapCompartment = new Compartment()
export const historyCompartment = new Compartment()
export const writingModesCompartment = new Compartment()
export const indentCompartment = new Compartment()

export function indentExtension(
  tabSize: TabIndentInput = DEFAULT_SETTINGS['editor.tabSize'],
): Extension {
  const mode = normalizeTabIndent(tabSize)
  if (mode === 'tab') {
    return [tabIndentSettingFacet.of('tab'), indentUnit.of('\t'), EditorState.tabSize.of(4)]
  }
  const width: 2 | 4 | 8 = mode === '4' ? 4 : mode === '8' ? 8 : 2
  return [
    tabIndentSettingFacet.of(mode),
    indentUnit.of(' '.repeat(width)),
    EditorState.tabSize.of(width),
  ]
}

export type EditorMode = 'hybrid' | 'source' | 'split'
export type SinglePaneMode = 'hybrid' | 'source'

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
  // Code tokens — warm palette, readable on the code-block wash in hybrid
  // mode and on paper in source mode.
  { tag: tags.keyword, color: 'var(--code-keyword)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--code-string)' },
  {
    tag: [tags.comment, tags.blockComment, tags.lineComment],
    color: 'var(--code-comment)',
    fontStyle: 'italic',
  },
  { tag: [tags.number, tags.integer, tags.float], color: 'var(--code-number)' },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: 'var(--accent)',
  },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--code-type)' },
  { tag: tags.operator, color: 'var(--ink-soft)' },
  { tag: [tags.meta, tags.annotation], color: 'var(--ink-soft)' },
  { tag: [tags.bool, tags.atom, tags.null], color: 'var(--code-number)' },
  { tag: tags.invalid, color: 'var(--code-invalid)' },
])

const hybridTheme = EditorView.theme({
  '.cm-scroller, .cm-content': {
    fontFamily: 'var(--doc-font)',
    fontSize: 'var(--editor-font-size)',
    lineHeight: 'var(--editor-line-height)',
    fontKerning: 'normal',
    fontFeatureSettings: '"kern" 1, "liga" 1',
    textRendering: 'optimizeLegibility',
    lineBreak: 'strict',
    overflowWrap: 'break-word',
  },
})

const sourceTheme = EditorView.theme({
  '.cm-scroller, .cm-content': {
    fontFamily: 'var(--mono-font)',
    fontSize: 'var(--editor-source-font-size)',
    lineHeight: 'var(--editor-source-line-height)',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--active-line-bg)',
  },
})

export function modeExtension(mode: SinglePaneMode): Extension {
  return mode === 'hybrid'
    ? [
        inlineProseTabs.of(true),
        markdownEnterExtension(),
        paragraphGapKeymapExtension(),
        hybridModeView(),
        hybridTheme,
        blockLayerExtension(),
        footnoteNumberingPlugin(),
      ]
    : [sourceTheme, highlightActiveLine()]
}

const MARKDOWN_SCOPES: readonly Scope[] = ['card:markdown', 'module:markdown', 'global']

/** Builds the generated CM keymap from the binding table. Keys in the table
 * are already in CM's canonical modifier form, so they can be used as-is. */
export function generatedKeymapExtension(table: BindingTable): Extension {
  const entries = bindingsForScopes(table, MARKDOWN_SCOPES)
  const bindings: KeyBinding[] = entries.map((e) => ({
    key: e.key,
    run: (view) => {
      if (menuOwnedKeys().has(e.key)) return false // native menu owns this key
      const handled = runCommand(
        e.command,
        { editor: view, card: cardForView(view) },
        MARKDOWN_SCOPES,
      )
      if (handled) cmdLog(e.command, 'editor')
      return !!handled
    },
  }))
  if (bindings.length === 0) return []
  return Prec.highest(keymap.of(bindings))
}

export interface CreateEditorOptions {
  parent: HTMLElement
  doc: string
  initialMode?: EditorMode
  initialTable: BindingTable
  onDocChanged: (update: ViewUpdate) => void
  onSyntaxTreeChanged?: () => void
  imageImport?: ImageImportOptions
  onOpenLink?: (hit: LinkHit) => void
  onSendToTerminal?: SendToTerminalHandler
  os?: PlatformOS
  /** Initial writing-mode extension (paragraph focus / typewriter mode). */
  initialWritingModes?: Extension
  /** Initial Tab indentation setting (`'2' | '4' | '8' | 'tab'` or numeric space width; default `'tab'`). */
  initialTabSize?: TabIndentInput
  /** Optional extra extensions (e.g. split-view history isolation filter). */
  extraExtensions?: readonly Extension[]
}

export function createMarkdownEditor(opts: CreateEditorOptions): EditorView {
  const mode = opts.initialMode ?? 'hybrid'
  const viewMode: SinglePaneMode = mode === 'hybrid' ? 'hybrid' : 'source'
  const state = EditorState.create({
    doc: opts.doc,
    extensions: [
      searchFlashField,
      EditorState.allowMultipleSelections.of(true),
      indentCompartment.of(indentExtension(opts.initialTabSize)),
      historyCompartment.of(history()),
      keymapCompartment.of(generatedKeymapExtension(opts.initialTable)),
      keymap.of(standardKeymap),
      closeBrackets(),
      wikilinkAutocompleteExtension(),
      keymap.of(closeBracketsKeymap),
      EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{'] } }]),
      docPathField,
      markdown({
        extensions: sharedMarkdownExtensions,
        codeLanguages: languages,
        // Disable @codemirror/lang-markdown's built-in pasteURLAsLink (it does
        // not reject spaces/newlines, allows xmpp:/www., and lacks IME/math/
        // frontmatter/table-widget guards); pasteUrlExtension handles Issue #59.
        pasteURLAsLink: false,
      }),
      linkDefinitionsPlugin,
      syntaxHighlighting(workbenchHighlight),
      search({ top: true, createPanel: createSearchPanel }),
      ...(opts.imageImport ? [imageImportExtension(opts.imageImport)] : []),
      pasteUrlExtension(),
      richPasteExtension({
        imageImport: opts.imageImport,
        notify: opts.imageImport?.notify,
      }),
      ...(opts.onOpenLink
        ? [markdownLinkExtension({ onOpenLink: opts.onOpenLink, os: opts.os })]
        : []),
      ...(opts.onSendToTerminal ? [sendToTerminalFacet.of(opts.onSendToTerminal)] : []),
      blockArrowKeys(),
      hybridCompartment.of(modeExtension(viewMode)),
      writingModesCompartment.of(opts.initialWritingModes ?? []),
      ...(opts.extraExtensions ?? []),
      EditorView.lineWrapping,
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          opts.onDocChanged(u)
        } else if (opts.onSyntaxTreeChanged && syntaxTree(u.startState) !== syntaxTree(u.state)) {
          opts.onSyntaxTreeChanged()
        }
      }),
    ],
  })
  const view = new EditorView({ state, parent: opts.parent })
  // KaTeX lazy-loads on first math node; when it arrives, rebuild decorations.
  onKatexReady(() => {
    if (view.dom.isConnected) {
      view.dispatch({ effects: mathRenderReadyEffect.of(undefined) })
    }
  })
  return view
}

export interface CreatePreviewEditorOptions {
  parent: HTMLElement
  /** Shared immutable CM6 `Text` rope from the source view (O(1), no `doc.toString()`). */
  doc: Text
  docPath: string | null
  onOpenLink?: (hit: LinkHit) => void
  os?: PlatformOS
  /** Initial writing-mode extension (paragraph focus / typewriter mode). */
  initialWritingModes?: Extension
  /** Initial Tab display setting (`'2' | '4' | '8' | 'tab'` or numeric space width; default `'tab'`). */
  initialTabSize?: TabIndentInput
  /** Optional extra extensions (e.g. shared TableLayoutStore facet). */
  extraExtensions?: readonly Extension[]
}

/**
 * Lazily creates the read-only live-preview CM6 `EditorView` for split mode
 * (Issue #105). Reuses the full hybrid decoration and block-layer pipeline with
 * `previewOnlyFacet` enabled so clicking or selecting text never reveals raw
 * Markdown syntax. Returns both the view and a dispose guard for async hooks.
 */
export function createPreviewEditor(opts: CreatePreviewEditorOptions): {
  view: EditorView
  dispose: () => void
} {
  const state = EditorState.create({
    doc: opts.doc,
    extensions: [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      previewOnlyFacet.of(true),
      indentCompartment.of(indentExtension(opts.initialTabSize)),
      docPathField.init(() => opts.docPath),
      markdown({
        extensions: sharedMarkdownExtensions,
        codeLanguages: languages,
        pasteURLAsLink: false,
      }),
      linkDefinitionsPlugin,
      syntaxHighlighting(workbenchHighlight),
      hybridModeView(),
      hybridTheme,
      blockLayerExtension(),
      footnoteNumberingPlugin(),
      ...(opts.onOpenLink
        ? [markdownLinkExtension({ onOpenLink: opts.onOpenLink, os: opts.os })]
        : []),
      EditorView.lineWrapping,
    ],
  })
  const view = new EditorView({ state, parent: opts.parent })
  let dead = false
  onKatexReady(() => {
    if (!dead && view.dom.isConnected) {
      view.dispatch({ effects: mathRenderReadyEffect.of(undefined) })
    }
  })
  return {
    view,
    dispose() {
      if (dead) return
      dead = true
      view.destroy()
    },
  }
}

export interface CreateSplitHybridEditorOptions {
  parent: HTMLElement
  /** Shared immutable CM6 `Text` rope from the source view (O(1), no `doc.toString()`). */
  doc: Text
  docPath: string | null
  initialTable: BindingTable
  onDocChanged: (update: ViewUpdate) => void
  onUndo: () => boolean
  onRedo: () => boolean
  imageImport?: ImageImportOptions
  onOpenLink?: (hit: LinkHit) => void
  onSendToTerminal?: SendToTerminalHandler
  os?: PlatformOS
  /** Initial writing-mode extension (paragraph focus / typewriter mode). */
  initialWritingModes?: Extension
  /** Initial Tab display setting (`'2' | '4' | '8' | 'tab'` or numeric space width; default `'tab'`). */
  initialTabSize?: TabIndentInput
  /** Optional extra extensions (e.g. shared TableLayoutStore facet). */
  extraExtensions?: readonly Extension[]
}

/**
 * Lazily creates the editable right-pane hybrid `EditorView` for Phase 2 split
 * mode (Issue #106, ADR 0015). Mounts the full hybrid editing pipeline
 * (formatting, tables, checkboxes, code block language picker & copy, math,
 * Mermaid, HTML blocks, paste, search, and command keymaps) WITHOUT a local
 * `history()` instance — all edits sync to the left source view's unified undo
 * stack, and native `beforeinput` `historyUndo`/`historyRedo` events delegate
 * directly to `onUndo`/`onRedo`.
 */
export function createSplitHybridEditor(opts: CreateSplitHybridEditorOptions): {
  view: EditorView
  dispose: () => void
} {
  const state = EditorState.create({
    doc: opts.doc,
    extensions: [
      searchFlashField,
      EditorState.allowMultipleSelections.of(true),
      indentCompartment.of(indentExtension(opts.initialTabSize)),
      // No `history()` here (ADR 0015 §3.2): intercept native browser/WKWebView
      // `historyUndo` / `historyRedo` beforeinput events so they route to the
      // unified history stack in the source view.
      EditorView.domEventHandlers({
        beforeinput(e) {
          if (e.inputType === 'historyUndo') {
            e.preventDefault()
            return opts.onUndo()
          }
          if (e.inputType === 'historyRedo') {
            e.preventDefault()
            return opts.onRedo()
          }
          return false
        },
      }),
      keymapCompartment.of(generatedKeymapExtension(opts.initialTable)),
      keymap.of(standardKeymap),
      closeBrackets(),
      wikilinkAutocompleteExtension(),
      keymap.of(closeBracketsKeymap),
      EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{'] } }]),
      docPathField.init(() => opts.docPath),
      markdown({
        extensions: sharedMarkdownExtensions,
        codeLanguages: languages,
        pasteURLAsLink: false,
      }),
      linkDefinitionsPlugin,
      syntaxHighlighting(workbenchHighlight),
      search({ top: true, createPanel: createSearchPanel }),
      ...(opts.imageImport ? [imageImportExtension(opts.imageImport)] : []),
      pasteUrlExtension(),
      richPasteExtension({
        imageImport: opts.imageImport,
        notify: opts.imageImport?.notify,
      }),
      ...(opts.onOpenLink
        ? [markdownLinkExtension({ onOpenLink: opts.onOpenLink, os: opts.os })]
        : []),
      ...(opts.onSendToTerminal ? [sendToTerminalFacet.of(opts.onSendToTerminal)] : []),
      blockArrowKeys(),
      modeExtension('hybrid'),
      writingModesCompartment.of(opts.initialWritingModes ?? []),
      ...(opts.extraExtensions ?? []),
      EditorView.lineWrapping,
      EditorView.updateListener.of((u) => {
        if (u.docChanged) opts.onDocChanged(u)
      }),
    ],
  })
  const view = new EditorView({ state, parent: opts.parent })
  let dead = false
  onKatexReady(() => {
    if (!dead && view.dom.isConnected) {
      view.dispatch({ effects: mathRenderReadyEffect.of(undefined) })
    }
  })
  return {
    view,
    dispose() {
      if (dead) return
      dead = true
      view.destroy()
    },
  }
}

/** Switches a single `EditorView` between hybrid and source extensions. */
export function setEditorViewMode(view: EditorView, target: SinglePaneMode): void {
  view.dispatch({
    effects: hybridCompartment.reconfigure(modeExtension(target)),
  })
}

export function toggleMode(view: EditorView, current: EditorMode): SinglePaneMode {
  const next: SinglePaneMode = current === 'hybrid' ? 'source' : 'hybrid'
  setEditorViewMode(view, next)
  return next
}

export function reconfigureKeymap(view: EditorView, table: BindingTable): void {
  view.dispatch({
    effects: keymapCompartment.reconfigure(generatedKeymapExtension(table)),
  })
}

export function reconfigureWritingModes(view: EditorView, ext: Extension): void {
  view.dispatch({
    effects: writingModesCompartment.reconfigure(ext),
  })
}

export function reconfigureIndent(view: EditorView, tabSize: TabIndentInput): void {
  view.dispatch({
    effects: indentCompartment.reconfigure(indentExtension(tabSize)),
  })
}
