# Clean-room document model design for the Typora-like editor

Date: 2026-12-01  
Status: architecture proposal after R03–R06  
Inputs: `r03-mode-sync-matrix.md`, `r04-input-transform-matrix.md`, `r05-cursor-selection-rules.md`, `r06-undo-redo-rules.md`

This is an independent clean-room design derived from externally observed behavior. It is not a copy of Typora's internal implementation.

## 1. Core architectural decision

Use a **canonical structured document tree**. Hybrid mode and source mode are projections of that tree:

```text
canonical document tree
  ├─ hybrid editing projection: structured rich-text surface
  └─ source editing projection: raw Markdown text surface
```

Markdown source is a serialization format, not the primary in-memory editing truth. This follows directly from:

- hidden delimiter behavior in hybrid mode (`R05`);
- document-level undo across hybrid/source after returning to hybrid (`R06`);
- structural input transformations that cannot be represented as plain text insertion (`R04`);
- exact source preservation when untouched (`R03`).

## 2. Canonical document tree

### 2.1 Document

```ts
interface MarkdownDocument {
  id: string;
  blocks: BlockNode[];
  featureFlags: FeatureFlags;
  sourcePreservation: SourcePreservationState;
  metadata: DocumentMetadata;
}
```

### 2.2 Block nodes

Every block has a stable id, type, attributes, children or inline content, and optional source-preservation metadata.

```ts
interface BlockNode {
  id: string;
  type: BlockType;
  attrs?: Record<string, unknown>;
  children?: BlockNode[];
  inline?: InlineNode[];
  text?: string;              // only for leaf text containers such as code/math/YAML
  source?: SourceSpanInfo;    // original span/pattern where available
}
```

Minimum block types for P0:

- `paragraph`
- `heading` with `depth: 1..6`
- `blockquote`
- `list` with `style: bullet|ordered|task`, `start`, marker style
- `listItem` with `checked?: boolean`
- `codeFence` with `lang`, `info`, raw `text`
- `mathBlock` with raw `text`
- `horizontalRule`
- `yamlFrontMatter` with raw `text`
- `table`, `tableRow`, `tableCell`
- `htmlBlock`
- `linkReferenceDefinition`
- `footnoteDefinition`

### 2.3 Inline nodes

```ts
interface InlineNode {
  type: InlineType;
  text?: string;
  children?: InlineNode[];
  attrs?: Record<string, unknown>;
  source?: InlineSourceInfo;
}
```

Minimum inline types:

- `text`
- `strong`
- `emphasis`
- `inlineCode`
- `link` with href/title
- `image` with src/alt/title
- `strike`
- `highlight` (feature-gated)
- `inlineMath` (feature-gated)
- `subscript` / `superscript` (feature-gated)
- `emoji` with shortcode and rendered glyph
- `footnoteReference`
- `autolink`
- `escapedText`

`InlineSourceInfo` must retain delimiter/pattern information:

```ts
interface InlineSourceInfo {
  open?: string;
  close?: string;
  raw?: string;
  autolink?: boolean;
  escaped?: boolean;
}
```

Example: visual bold text and source text are not separate documents. A `strong` node knows that its source delimiters are `**`/`**` or `__`/`__`.

## 3. Source preservation and exact round trip

R03 showed that opening source mode without edits returns text exactly equal to the file. Therefore the model needs a preservation layer.

### 3.1 Untouched document fast path

Keep the original source string until the first semantic edit:

```ts
interface SourcePreservationState {
  originalText: string;
  hasSemanticEdits: boolean;
  sourceGeneration: number;
}
```

If `hasSemanticEdits=false`, source mode returns `originalText` byte-for-byte.

### 3.2 Partial preservation after edits

Nodes carry source spans and pattern metadata where possible. The serializer should:

1. reuse untouched source slices for untouched top-level blocks when safe;
2. serialize edited nodes structurally;
3. preserve user-chosen patterns such as `*` vs `-`, `**` vs `__`, ordered marker style, heading style;
4. treat malformed or unsupported syntax as literal text rather than repairing it.

Exact byte-for-byte round trip after arbitrary edits is not required for P0, but untouched round trip is required.

## 4. Position and selection model

R05 proves that visible-character offsets are insufficient. Hidden delimiters are real caret stops in inline constructs. Positions therefore need two coordinate systems plus a mapper.

### 4.1 Structured position

```ts
interface HybridPosition {
  blockId: string;
  inlinePath: number[];
  offset: number;
  affinity: 'before'|'after'|'inside'|'boundary';
}
```

### 4.2 Source position

```ts
interface SourcePosition {
  offset: number;
}
```

### 4.3 Position mapper

Implement a bidirectional mapper generated during parsing/serialization:

```ts
interface PositionMapper {
  hybridToSource(pos: HybridPosition): SourcePosition;
  sourceToHybrid(pos: SourcePosition): HybridPosition;
  inlineDelimiterStops(blockId: string): number[];
  clampToEditablePosition(pos: HybridPosition): HybridPosition;
}
```

Required behavior from R05:

- inline hidden delimiter positions participate in left/right movement;
- block structural markers are not exposed as editable hybrid text;
- heading/list content-start positions require explicit clamping rules;
- forward/backward selections collapse to the right/end boundary after tested mode switches;
- active inline constructs expose metadata locally, while block markers remain structural UI.

## 5. Editing transaction pipeline

Do not implement typing as “insert character then reparse entire Markdown”. Use a transaction pipeline:

```text
user input
  → text-editing primitive
  → contextual input rules
  → canonical tree operations
  → transaction commit
  → projection invalidation/re-render
```

### 5.1 Input-rule layers, in order

1. IME/composition guard
2. auto-pairing layer
3. plain text insertion/deletion
4. inline completion rules
5. block prefix rules
6. block-boundary rules
7. feature-specific widgets (math/code/table/image)

### 5.2 Inline completion rules

Examples:

- `**bold**` → `strong`
- `*italic*` / `_italic_` → `emphasis`
- `` `code` `` → `inlineCode`
- `[label](url)` → `link`
- `~~strike~~` → `strike`
- `:smile:` → `emoji` token preserving shortcode
- bare URL → `autolink`
- optional math/highlight/subscript/superscript according to feature flags

Rules must respect escaping and incomplete syntax. Invalid/incomplete Markdown remains literal.

### 5.3 Immediate block-prefix rules

At start of an editable paragraph:

- `- `, `* `, `+ ` → bullet list item
- `1. ` / `1) ` → ordered list item
- `- [ ] ` / `- [x] ` → task item
- `> ` → blockquote

These transformations occur before Enter.

### 5.4 Block-boundary rules

Enter is a structural commit operation, not plain newline insertion.

On Enter:

1. finish/reparse the current block;
2. apply delayed transformations such as ATX heading conversion;
3. split or create the next block according to current block type;
4. update caret according to block-specific rules.

Observed compatibility rule: `# text` remains literal while editing and becomes a heading after Enter. This is unusual but is evidence-backed.

### 5.5 Special multiline openers

- `---` at document start opens YAML front matter.
- blank-separated `---` creates horizontal rule.
- fenced code opener creates a code block editing surface.
- `$$` opener creates a math block editing surface.
- table input requires dedicated modeling; naive multiline Markdown typing does not follow plain text parse order.

## 6. Hybrid/source mode architecture

### 6.1 Mode state machine

```text
HybridEditing
  --enterSource--> SourceEditing
SourceEditing
  --exitSource--> HybridEditing
```

State stored outside the canonical tree:

```ts
interface EditorSessionState {
  mode: 'hybrid'|'source';
  hybridSelection?: SelectionState;
  sourceSelection?: SourceSelectionState;
  sourceBuffer?: string;
  sourceLocalHistory?: unknown;
}
```

### 6.2 Entering source mode

1. flush pending hybrid transactions;
2. serialize canonical document, or reuse exact original source when untouched;
3. initialize source editor local undo history;
4. do not create a document-level undo operation.

### 6.3 Editing in source mode

- source editor edits raw text;
- source undo/redo is local to source edits;
- pre-entry hybrid edits are not exposed to source-local undo.

### 6.4 Exiting source mode

1. parse source buffer into a replacement canonical tree/subtree;
2. preserve valid literal/malformed content;
3. create one or more document-level commands representing source-originated changes;
4. switch to hybrid projection;
5. expose those changes in the global document undo stack.

This reproduces the observed R06 asymmetry: source→hybrid edits become globally undoable after return, while hybrid→source edits are not undoable inside source mode.

## 7. Undo/redo architecture

### 7.1 Document command

```ts
interface DocumentCommand {
  id: string;
  label: string;
  operations: DocumentOperation[];
  inverseOperations: DocumentOperation[];
  selectionBefore?: SelectionState;
  selectionAfter?: SelectionState;
  origin: 'hybrid'|'source'|'system';
  timestamp: number;
  coalescingKey?: string;
}
```

### 7.2 Global document undo stack

Hybrid mode exposes the global document undo stack. Commands are LIFO regardless of whether they originated in hybrid or source mode.

### 7.3 Source-local undo stack

Source mode owns a separate raw-text undo stack. It does not fall through to pre-entry hybrid edits. On exit, meaningful source edits are converted into document commands.

### 7.4 Redo rules

- redo works in the same surface where undo happened;
- redo does not cross a mode switch;
- if a source-originated command was undone in hybrid, hybrid redo can restore it;
- a new edit clears the redo branch.

### 7.5 Typing coalescing

Implement coalescing keys for adjacent simple text insertions. Exact Typora timing/boundary rules are still unknown, so P0 should use explicit, testable parameters:

- same block and same insertion direction;
- no selection change;
- no structural transformation boundary;
- configurable timeout;
- paste/IME/undo-breaking operations end the group.

## 8. Rendering projections

### 8.1 Hybrid projection

Hybrid rendering is generated from the tree. It must distinguish:

- content text;
- hidden metadata/delimiters;
- active inline expansion state;
- block focus/selection state.

R05 evidence implies a separation equivalent to:

```text
content node
metadata token node
expansion state overlay
block focus state overlay
```

The overlay is view state, not document state.

### 8.2 Source projection

Source rendering is a text serialization plus editor display features (line numbers, soft wrap, whitespace marks). Source editor behavior is independent project scope and can use CodeMirror or a similar component.

## 9. Feature flags

Minimum flags needed by R04 evidence:

```ts
interface FeatureFlags {
  strictMarkdown: boolean;
  inlineMath: boolean;
  highlight: boolean;
  subscript: boolean;
  superscript: boolean;
  autolink: boolean;
  emoji: boolean;
  autoPairExtendedSymbols: boolean;
  smartQuotes: boolean;
  smartDashes: boolean;
}
```

Flags must affect parsing, input transformation, rendering, and pairing consistently. They must not be hard-coded as grammar constants.

## 10. Intentional deviation from observed behavior

R03 showed that very early mode switching can lose a recent hybrid edit because synchronization is asynchronous. For the clone, do not intentionally reproduce data loss.

Required safer behavior:

- mode switch, save, close, export, or window blur must flush pending transactions synchronously;
- if flush fails, block the operation and surface an error;
- asynchronous rendering/debounce is allowed only after the canonical transaction is durable in memory.

This is a deliberate reliability improvement, documented as a deviation.

## 11. Minimal operation API

```ts
interface EditorCore {
  loadMarkdown(text: string): MarkdownDocument;
  serialize(doc: MarkdownDocument, options?: SerializeOptions): string;
  applyTransaction(tx: Transaction): ApplyResult;
  enterSourceMode(session: EditorSessionState): string;
  exitSourceMode(session: EditorSessionState, sourceText: string): void;
  undo(session: EditorSessionState): void;
  redo(session: EditorSessionState): void;
  mapPosition(pos: Position, to: 'hybrid'|'source'): Position;
}
```

`Transaction` must carry origin, input method, selection before/after, and coalescing metadata.

## 12. P0 implementation order

1. Canonical tree types and serializer.
2. Markdown parser with source-preservation metadata.
3. Hybrid position mapper.
4. Transaction/command stack.
5. Inline completion rules.
6. List/quote/task prefix rules.
7. Enter/block-boundary rules.
8. Hybrid/source mode state machine.
9. Source-local undo adapter.
10. Table/image/math feature-specific editors.

Do not start with visual rendering polish. The critical risk is model consistency, not CSS.

## 13. Acceptance tests traceable to reverse-engineering evidence

| Test group | Evidence source | Required acceptance |
|---|---|---|
| untouched round trip | R03 | source output byte-exact before edits |
| malformed preservation | R03 | invalid inline syntax remains literal |
| heading input | R04 | `# text` converts after Enter, not before |
| list/quote input | R04 | prefix transformations occur immediately |
| inline input | R04 | closing delimiter creates structured inline token |
| feature-gated inline | R04 | math/highlight/sub/sup depend on flags |
| caret mapping | R05 | hidden inline delimiters are real movement stops |
| block clamping | R05 | marker positions clamp to content start where observed |
| selection across mode | R05 | tested selections collapse consistently or intentional deviation documented |
| asymmetric undo | R06 | source edits globally undoable after return to hybrid; source-local undo cannot remove pre-entry hybrid edits |
| redo scope | R06 | redo does not cross mode switch |
| save durability | R06 + deviation | save never clears undo; pending edits are flushed before save/mode switch |

## 14. Remaining design risks

1. Table editing is not yet behaviorally specified; R09 is still needed before detailed table implementation.
2. Image paths/resources are unspecified; R10 is still needed.
3. Exact caret restoration after undo is unknown.
4. Exact typing coalescing boundaries are unknown.
5. Paste behavior may differ from typing and needs a dedicated matrix.
6. Multi-block structural undo is not yet covered.
7. The document model can support these features, but implementation should not begin table/image internals until their behavior matrices exist.

## 15. Verdict

The recommended architecture is a **source-preserving structured Markdown document tree** with:

- separate hybrid/source projections;
- source-preserving serialization;
- explicit position mapping;
- transactional input transformations;
- document-global undo in hybrid plus source-local raw-text undo;
- feature-gated grammar and input rules.

This design directly satisfies the P0 behaviors evidenced in R03–R06 and gives a stable foundation for the first editor prototype.
