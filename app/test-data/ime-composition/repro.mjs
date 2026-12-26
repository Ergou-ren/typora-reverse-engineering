// Standalone Node reproducer. No application code or native IME required.
import { JSDOM } from 'jsdom'
import assert from 'node:assert/strict'

const { window } = new JSDOM('<body></body>', { pretendToBeVisual: true })
Object.assign(globalThis, {
  window,
  document: window.document,
  MutationObserver: window.MutationObserver,
})
const { EditorView, Decoration, WidgetType } = await import('@codemirror/view')
const { StateField } = await import('@codemirror/state')

class Preview extends WidgetType {
  toDOM() {
    return document.createElement('div')
  }
}

const preview = StateField.define({
  create: () => Decoration.none,
  update(previous, tr) {
    if (process.argv.includes('--map') && tr.isUserEvent('input.type.compose')) {
      return previous.map(tr.changes)
    }
    return tr.state.selection.main.head <= 3
      ? Decoration.none
      : Decoration.set([Decoration.replace({ block: true, widget: new Preview() }).range(0, 3)])
  },
  provide: (field) => EditorView.decorations.from(field),
})

let failure
window.addEventListener('error', (event) => {
  event.preventDefault()
  failure ??= event.error
})
const view = new EditorView({
  parent: document.body,
  doc: 'abc',
  selection: { anchor: 3 },
  extensions: [preview],
})
view.focus()
const dom = view.contentDOM
dom.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }))
const { node } = view.domAtPos(3)
node.appendData('中')
window.getSelection().collapse(node, 4)
dom.dispatchEvent(
  new window.InputEvent('input', {
    bubbles: true,
    isComposing: true,
    inputType: 'insertCompositionText',
    data: '中',
  }),
)
await Promise.resolve()
if (failure) {
  window.close()
  throw failure
}
assert.equal(view.state.doc.toString(), 'abc中')
assert.equal(view.state.selection.main.head, 4)
assert.ok(view.composing)
view.destroy()
window.close()
