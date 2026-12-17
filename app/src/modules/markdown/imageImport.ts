// Image paste/drop import: pure decision/formatting helpers plus the CM
// domEventHandlers extension. The extension never touches App internals —
// the host wires platform access, doc-path resolution and error reporting
// through the callbacks in ImageImportOptions.
import { t } from '../../i18n'
import type { NotifyFn } from '../../shell/uiStore'
import { EditorView } from '@codemirror/view'
import type { Extension } from '@codemirror/state'

/** Formats the Markdown image snippet. Paths with spaces, parentheses or
 * angle brackets are wrapped in <…> per CommonMark. Alt defaults to the
 * file stem for dropped files; empty for pasted data. */
export function imageMarkdown(relPath: string, alt: string): string {
  const needsAngle = /[\s()<>]/.test(relPath)
  const dest = needsAngle ? `<${relPath}>` : relPath
  const safeAlt = alt.replace(/\[/g, '\\[').replace(/\]/g, '\\]')
  return `![${safeAlt}](${dest})`
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
}

/** Pasted-image file name `image-YYYYMMDD-HHMMSS.<ext>` in LOCAL time — the
 * Rust side never generates names; it only sanitizes and dedupes. */
export function pastedImageName(date: Date, mime: string): string | null {
  const ext = MIME_EXT[mime.split(';')[0].trim()]
  if (!ext) return null
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  return `image-${stamp}.${ext}`
}

/** Alt text for a dropped file: stem of the file name, no escaping here
 * (imageMarkdown escapes). */
export function altFromFileName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '')
  return base
}

/** Handle clipboard content as images only when image file items exist AND
 * there is no non-empty text/plain — apps like Word/Excel copy text plus an
 * image snapshot, and the text must win. */
export function pasteDecision(files: readonly { type: string }[], hasText: boolean): boolean {
  const hasImage = files.some((f) => f.type.startsWith('image/'))
  if (!hasImage) return false
  return !hasText
}

export interface ImportResult {
  relPath: string
  alt: string
}

export interface ImageImportOptions {
  /** Resolves the document path, triggering Save As for untitled docs.
   * Returns null when the user cancels — nothing is inserted then. */
  ensureDocPath: () => Promise<string | null>
  importImage: (
    docPath: string,
    bytes: Uint8Array,
    fileName: string | null,
    mime: string,
  ) => Promise<string>
  notify: NotifyFn
}

/** Builds the import extension: paste + drop handlers importing images into
 * assets/ and inserting Markdown snippets in one transaction each. */
export function imageImportExtension(opts: ImageImportOptions): Extension {
  async function importFiles(
    view: EditorView,
    files: File[],
    dropPos: number | null,
    isPaste: boolean,
  ): Promise<void> {
    // Read the bytes BEFORE any Save As wait: pasteboard-backed File blobs
    // can go stale while the dialog is up, so capture content at paste time.
    const pending: { bytes: Uint8Array; type: string; name: string | null }[] = []
    for (const file of files) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const name = isPaste ? pastedImageName(new Date(), file.type) : file.name || null
        pending.push({ bytes, type: file.type, name })
      } catch (e) {
        opts.notify(
          'error',
          t('error.imageImport', { error: e instanceof Error ? e.message : String(e) }),
        )
      }
    }
    if (pending.length === 0) return
    const docPath = await opts.ensureDocPath()
    if (!docPath) return
    const snippets: string[] = []
    for (const { bytes, type, name } of pending) {
      try {
        if (!name) {
          opts.notify('error', t('error.imageType', { type }))
          continue
        }
        const rel = await opts.importImage(docPath, bytes, name, type)
        const alt = isPaste ? '' : name ? altFromFileName(name) : ''
        snippets.push(imageMarkdown(rel, alt))
      } catch (e) {
        opts.notify(
          'error',
          t('error.imageImport', { error: e instanceof Error ? e.message : String(e) }),
        )
      }
    }
    if (snippets.length === 0) return
    insertSnippets(view, snippets.join('\n\n'), dropPos)
  }

  function insertSnippets(view: EditorView, snippet: string, pos: number | null): void {
    const at = Math.min(pos ?? view.state.selection.main.head, view.state.doc.length)
    const sel = view.state.selection.main
    // Paste replaces the selection; drop inserts at the drop position.
    const range = pos === null && !sel.empty ? { from: sel.from, to: sel.to } : { from: at, to: at }
    view.dispatch({
      changes: { ...range, insert: snippet },
      selection: { anchor: range.from + snippet.length },
      userEvent: 'input.paste',
    })
    view.focus()
  }

  return EditorView.domEventHandlers({
    paste(event, view) {
      const cd = event.clipboardData
      if (!cd) return false
      const files = [...cd.files].filter((f) => f.type.startsWith('image/'))
      const hasText = cd.getData('text/plain').length > 0
      if (!pasteDecision([...cd.files], hasText) || files.length === 0) return false
      event.preventDefault()
      void importFiles(view, files, null, true)
      return true
    },
    drop(event, view) {
      const dt = event.dataTransfer
      if (!dt) return false
      const all = [...dt.files]
      if (all.length === 0) return false // text drag — fall through untouched
      const images = all.filter((f) => f.type.startsWith('image/'))
      if (images.length === 0) {
        opts.notify('warning', t('error.imageDropOnly'))
        event.preventDefault()
        return true
      }
      event.preventDefault()
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      void importFiles(view, images, pos ?? view.state.selection.main.head, false)
      return true
    },
  })
}
