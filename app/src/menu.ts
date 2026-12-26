// Builds the native menu spec from the command registry + binding table, and
// tracks which CM keys are owned by menu accelerators (the webview layers
// skip those so menu accelerators are the sole key path — exactly-once).
import type { EditorView } from '@codemirror/view'
import {
  activeScopes,
  currentTable,
  getCommand,
  runCommand,
  setMenuOwnedKeys,
  toAccelerator,
  type BindingTable,
  type Scope,
} from './commands'
import { bindingsForScopes } from './commands/keymap'
import { isPlainTextInputElement, performPlainInputUndoRedo } from './commands/plainInputUndo'
import { commandTitle } from './commands/registry'
import { t } from './i18n'
import { focusedTableCell } from './modules/markdown/blocks/table'
import { platform } from './platform'
import type { MenuItemSpec, MenuSpec, Platform } from './platform/types'
import type { CardInstance } from './shell/types'
import { getUi, subscribeUi } from './shell/uiStore'

/**
 * Returns the normalized key that may be installed as a native menu
 * accelerator for `commandId` under `scopes`, or `null` when the command
 * has no binding or a more specific active binding owns the same key.
 * Suppressing the native accelerator lets the key reach the webview
 * dispatcher, which resolves card/module/global precedence and false-fallback.
 */
export function menuAcceleratorKeyForCommand(
  table: BindingTable,
  commandId: string,
  scopes: readonly Scope[],
): string | null {
  const entry = table.find((e) => e.command === commandId)
  if (!entry) return null
  const active = bindingsForScopes(table, scopes)
  const winner = active.find((e) => e.key === entry.key)
  if (!winner || winner.command !== commandId) return null
  return entry.key
}

function commandItem(
  table: BindingTable,
  scopes: readonly Scope[],
  owned: Set<string>,
  commandId: string,
  opts?: { title?: string; checked?: boolean },
): MenuItemSpec {
  const cmd = getCommand(commandId)
  const title = opts?.title ?? (cmd ? commandTitle(cmd) : commandId)
  let accelerator: string | null = null
  const key = menuAcceleratorKeyForCommand(table, commandId, scopes)
  if (key) {
    accelerator = toAccelerator(key)
    if (accelerator) owned.add(key)
  }
  return opts?.checked !== undefined
    ? { kind: 'command', id: commandId, title, accelerator, checked: opts.checked }
    : { kind: 'command', id: commandId, title, accelerator }
}

export function buildMenuSpec(scopes: readonly Scope[] = activeScopes()): MenuSpec {
  // Keys are only menu-owned when a native menu actually exists — in the
  // browser fallback the menu is a no-op and the webview must handle everything.
  const table = currentTable()
  const owned = new Set<string>()
  const item = (id: string, opts?: { title?: string; checked?: boolean }) =>
    commandItem(table, scopes, owned, id, opts)
  const spec: MenuSpec = {
    submenus: [
      {
        title: t('menu.app'),
        items: [
          { kind: 'predefined', name: 'about', title: t('menu.about') },
          item('app.checkForUpdates'),
          { kind: 'separator' },
          item('app.preferences'),
          { kind: 'separator' },
          { kind: 'predefined', name: 'hide', title: t('menu.hide') },
          { kind: 'predefined', name: 'hide_others', title: t('menu.hideOthers') },
          { kind: 'predefined', name: 'show_all', title: t('menu.showAll') },
          { kind: 'separator' },
          item('app.quit'),
        ],
      },
      {
        title: t('menu.file'),
        items: [
          item('file.new'),
          item('file.open'),
          item('workspace.openFolder'),
          item('file.save'),
          item('file.saveAs'),
          { kind: 'separator' },
          item('file.exportHtml'),
          item('file.exportHtmlEmbedded'),
          item('file.exportPdf'),
          { kind: 'separator' },
          item('pdf.exportAnnotations'),
          item('metadata.exportAllAnnotations'),
          item('metadata.importAnnotations'),
        ],
      },
      {
        title: t('menu.edit'),
        items: [
          item('editor.undo'),
          item('editor.redo'),
          { kind: 'separator' },
          { kind: 'predefined', name: 'cut', title: t('menu.cut') },
          { kind: 'predefined', name: 'copy', title: t('menu.copy') },
          { kind: 'predefined', name: 'paste', title: t('menu.paste') },
          item('editor.pasteAsPlainText'),
          { kind: 'predefined', name: 'select_all', title: t('menu.selectAll') },
          { kind: 'separator' },
          item('find.open'),
          item('find.replace'),
          item('find.next'),
          item('find.previous'),
        ],
      },
      {
        title: t('menu.format'),
        items: [
          item('editor.toggleBold'),
          item('editor.toggleItalic'),
          item('editor.toggleHighlight'),
          item('editor.toggleSuperscript'),
          item('editor.toggleSubscript'),
        ],
      },
      {
        title: t('menu.table'),
        items: [
          item('table.insert'),
          { kind: 'separator' },
          item('table.insertRowAbove'),
          item('table.insertRowBelow'),
          item('table.deleteRow'),
          { kind: 'separator' },
          item('table.insertColumnLeft'),
          item('table.insertColumnRight'),
          item('table.deleteColumn'),
          { kind: 'separator' },
          item('table.moveRowUp'),
          item('table.moveRowDown'),
          item('table.moveColumnLeft'),
          item('table.moveColumnRight'),
          { kind: 'separator' },
          item('table.alignLeft'),
          item('table.alignCenter'),
          item('table.alignRight'),
          item('table.alignNone'),
          { kind: 'separator' },
          item('table.format'),
          item('table.copyMarkdown'),
          item('table.deleteTable'),
        ],
      },
      {
        title: t('menu.view'),
        items: [
          item('editor.toggleSourceMode'),
          item('editor.toggleSplitMode'),
          item('editor.toggleFocusParagraph'),
          item('editor.toggleTypewriterMode'),
          { kind: 'separator' },
          item('card.collapse'),
          item('view.toggleSidebar'),
          item('view.focusMode', { checked: getUi().focusMode }),
          { kind: 'separator' },
          item('keybindings.openFile'),
          item('keybindings.reload'),
        ],
      },
      {
        title: t('menu.window'),
        items: [
          { kind: 'predefined', name: 'minimize', title: t('menu.minimize') },
          { kind: 'predefined', name: 'fullscreen', title: t('menu.fullscreen') },
          { kind: 'separator' },
          item('card.close'),
        ],
      },
    ],
  }
  if (platform.kind === 'tauri') setMenuOwnedKeys(owned)
  return spec
}

/**
 * Keeps the native `view.focusMode` CheckMenuItem synchronized with `uiStore`
 * without rebuilding the entire menu bar or reacting to unrelated UI updates.
 */
export function syncFocusModeMenuChecked(
  p: Pick<Platform, 'setMenuItemChecked'> = platform,
): () => void {
  let last = getUi().focusMode
  return subscribeUi(() => {
    const next = getUi().focusMode
    if (next === last) return
    last = next
    void p.setMenuItemChecked('view.focusMode', next).catch((e) => console.warn('[menu]', e))
  })
}

const PLAIN_INPUT_ALLOWED_SCOPED_MENU_COMMANDS = new Set([
  'find.replace',
  'editor.toggleSourceMode',
  'editor.toggleSplitMode',
  'editor.toggleFocusParagraph',
  'editor.toggleTypewriterMode',
])

export interface MenuDispatchContext {
  editor: EditorView | null
  card: CardInstance | null
  scopes?: readonly Scope[]
  activeElement?: EventTarget | null
}

/**
 * Dispatches a native menu command (from a shortcut accelerator or menu click)
 * with focus-aware routing (Issue #223):
 * - When focus sits in an ordinary plain text input (`<input>`, `<textarea>`,
 *   or standalone `contenteditable` outside `.cm-content`), `editor.undo` and
 *   `editor.redo` operate ONLY on that input's isolated history and never fall
 *   back to the Markdown document even when the input's stack is empty.
 * - Other document-mutating scoped menu commands (e.g. `editor.pasteAsPlainText`,
 *   `editor.toggleHighlight`, `table.*`) are suppressed while a plain input has
 *   focus; global commands and view/find-panel toggles continue to work.
 * - Inside CodeMirror's `.cm-content` (body, Split-View right pane, or nested
 *   `.wb-table-cell`), normal command routing applies with the existing
 *   `focusedTableCell` widget-safety guard.
 */
export function dispatchMenuCommand(
  id: string,
  ctx: MenuDispatchContext,
): boolean | Promise<boolean> {
  const active =
    ctx.activeElement !== undefined
      ? ctx.activeElement
      : typeof document !== 'undefined'
        ? document.activeElement
        : null

  if (isPlainTextInputElement(active)) {
    if (id === 'editor.undo') return performPlainInputUndoRedo(active, 'undo')
    if (id === 'editor.redo') return performPlainInputUndoRedo(active, 'redo')
    const cmd = getCommand(id)
    if (cmd && cmd.scope !== 'global' && !PLAIN_INPUT_ALLOWED_SCOPED_MENU_COMMANDS.has(id)) {
      return false
    }
  }

  const cmd = getCommand(id)
  if (
    cmd &&
    cmd.scope !== 'global' &&
    !cmd.widgetSafe &&
    ctx.editor &&
    focusedTableCell(ctx.editor.dom)
  ) {
    return false
  }
  return runCommand(id, { editor: ctx.editor, card: ctx.card }, ctx.scopes ?? activeScopes())
}
