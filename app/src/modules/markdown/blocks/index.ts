// Block layer entry point: importing this module registers all built-in
// block kinds and exports the field extension.
import './blockMath'
import './mermaid'
import './table'
import './blockHtml'
export {
  blockLayerExtension,
  blockField,
  blockReplacedRanges,
  mathRenderReadyEffect,
  blockHtmlReadyEffect,
  setScanRecorder,
} from './field'
export { scanSpans, expandToTopLevel, mergeBlocks, type ScanSpan } from './scan'
export { registerBlockRenderer, type Block, type BlockRenderer } from './registry'
