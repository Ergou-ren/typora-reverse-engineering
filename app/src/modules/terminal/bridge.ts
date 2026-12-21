// Barrel re-export for Markdown <-> Terminal pure bridge utilities (ADR 0010 §2.4, Issue #164).

export { computeSafeFence, formatTerminalOutputBlock, stripAnsi } from './ansiStrip'
export {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  encodeBracketedPaste,
  formatMultiLinePreview,
  prepareTerminalSend,
  sanitizeForBracketedPaste,
} from './sendToTerminal'
export type { MultiLinePreview, PreviewOptions, TerminalSendPlan } from './sendToTerminal'
