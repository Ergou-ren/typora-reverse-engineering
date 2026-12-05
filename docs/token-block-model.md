# Token editor structural block model

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

Date: 2025-12-02
Status: first structural-block milestone in the isolated token-authoritative editor

## Implemented behavior

The token editor spike now understands three single-line structural block forms in addition to plain paragraphs:

- ATX headings such as `# Title`
- block quotes such as `> quote`
- unordered list-item lines such as `- item`
- ordered list-item lines such as `1. item`
- task list-item lines such as `- [ ] item`
- thematic-break lines such as `---`
- fenced code blocks as fence metadata lines plus raw code-content lines

Structural prefixes are stored as block attributes, not as editable inline content. Inline Markdown inside the structural content still uses the token-authoritative `mdSyntax` model.

## Verified behavior

`evidence/token-transaction-matrix.json` now includes structural cases:

| Case | Verified result |
| --- | --- |
| `paste-structural-blocks` | exact source round-trip; one heading, one quote, one list item, nested inline strong/link/code structure |
| `type-at-heading-content-start-after-hidden-prefix` | typing at visible content start inserts after the hidden `# ` prefix |
| `backspace-at-heading-start-removes-structure-prefix` | Backspace at content start removes the entire structural prefix as one operation instead of exposing/editing individual marker characters |

Undo restores the structural heading after prefix removal in manual browser verification.

## Architectural meaning

This confirms that the token-authoritative editor can represent block structure metadata separately from inline source tokens. That matches the reverse-engineered Typora distinction:

- inline delimiter characters participate in hidden caret positions;
- structural block markers are metadata-controlled editing affordances, not ordinary editable inline text.

## Current limitations

- Plain multi-line paragraphs are still represented as separate line blocks. The parser is line-oriented rather than a complete Markdown block parser.
- The schema uses one ProseMirror paragraph node type with structural attributes and dynamic rendering. This is deliberate spike simplification, not the final document schema.
- Lists are flattened line items, not nested list trees.
- Grouped table editing/commands and grouped code-block rendering/editing are not implemented yet.
- Typing `# ` now remains literal until Enter, matching the reverse-engineered delayed-heading rule. This is implemented by direct canonical/plain-text insertion for non-trigger characters plus structural rebuild on Enter; see `typed-heading-remains-literal-before-enter` and `typed-heading-converts-on-enter`.


Line-oriented update: canonical paste now owns plain-text paste insertion, so consecutive single-line blocks preserve exact newline separators. List-item Enter inserts a newline plus the same structural prefix, verified by `enter-in-list-item-creates-next-item`. Paragraph Enter inserts a blank-line block boundary, verified by `enter-at-paragraph-end-creates-empty-block`. Consecutive list paste is verified by `paste-consecutive-list-items`.


Extended structural update: ordered/task/thematic-break parsing is covered by `paste-extended-structural-blocks`. Ordered-list Enter increments the numeric marker for the newly created item (`1. first` → new `2. ` item), verified by `enter-in-ordered-list-increments-marker`; renumbering following items after mid-list insertion is not implemented yet. New task-list continuations are created unchecked even when the source item is checked.


Fenced-code update: `paste-fenced-code-block-lines` verifies exact round-trip of a fenced TypeScript block. Code content lines are raw text rather than inline Markdown, so `**` and link syntax inside code do not create token structure. Current rendering/editing is line-oriented; fence markers are visible metadata rows in the spike, not yet Typora-style grouped code-block chrome.


Indented-list update: line prefixes can now include indentation, so pasted nested list lines round-trip exactly and render with increasing indentation (`paste-indented-list-items`). Backspace at the content start of an indented item removes one indentation step before removing the list marker (`backspace-at-indented-list-start-outdents`). This is still a flattened line model, not a nested list tree.


Lazy transformation update: typed bullet/list prefixes still convert immediately (`typed-bullet-list-converts-immediately`), while ATX headings remain literal before Enter and structuralize on Enter. Plain-text typing no longer rebuilds the entire token document unless the typed text can affect inline tokens or immediate block structure.


Pipe-table update: simple pipe-table lines now round-trip exactly in the token editor. Pipes are zero-width `mdSyntax` atoms with role `table-delimiter`; cell text receives a `tableCell` mark for rendering, while inline Markdown inside cells still uses normal tokenization. `paste-simple-pipe-table` verifies exact source, alignment separator, strong/link cells, and delimiter atoms; `type-inside-table-cell` verifies canonical editing inside a cell. Rows now use a rectangular node structure. Basic row-major navigation is source-aware: `table-tab-selects-next-cell` verifies Tab selection of the next cell, `table-tab-at-end-adds-row` verifies row creation at the end, and `table-enter-moves-same-column-next-row` verifies Enter navigation to the same column in the next row. Column/row structural commands and robust rectangular spanning behavior are still missing.


Block-tree update (first grouping milestone): consecutive list-item lines are now grouped under a real ProseMirror `list` wrapper node, and contiguous fenced-code lines (including fence metadata rows) are grouped under a real `codeBlock` wrapper node. Source serialization and caret/source-offset mapping traverse leaf line nodes inside wrappers, so wrapper boundaries add document positions without adding source characters. The regression matrix now reports `listGroups` and `codeBlocks`; `paste-consecutive-list-items`, `enter-in-list-item-creates-next-item`, `backspace-at-indented-list-start-outdents`, and `paste-fenced-code-block-lines` all pass with canonical source unchanged. This is still a shallow wrapper tree: indented list items remain flat leaves inside one wrapper rather than nested sublists, and table rows are now grouped under a real `table` wrapper node.


Table-wrapper update: contiguous pipe-table row and separator lines are grouped under a real ProseMirror `table` wrapper. This does not yet implement a rectangular cell grid in the schema—rows remain leaf line nodes—but wrapper-aware serialization and source mapping preserve exact canonical Markdown, and Tab/Enter row-major navigation still passes after wrapper positions were introduced.


Setext-heading update: adjacent `Title`/`=====` and `Sub`/`---` line pairs are interpreted as level-one/two headings while preserving both source lines exactly. The underline is represented as a metadata-only leaf row with zero visual weight, and a `---` line following a blank line still parses as a thematic break. `paste-setext-headings` verifies exact round-trip, heading rendering, metadata rows, and HR disambiguation.


Grouping continuity fix: list, code, and table wrappers only continue across single-newline-adjacent leaf rows. A blank line preserved in a leaf `suffix` now correctly terminates the current wrapper, so unordered and ordered lists separated by a blank line become distinct wrapper groups instead of being merged merely because no explicit blank-line leaf exists.


Nested-list-tree update: indented list items are now represented as a real `list → listItem → paragraph/list` hierarchy rather than flat leaves with visual margins. Canonical source still owns the indentation, so editing operations rebuild the tree from exact Markdown; wrapper nodes only provide structure. `paste-indented-list-items` now verifies container count, two nested list groups, and leaf depths `[1,2,3]` while preserving exact source; `backspace-at-indented-list-start-outdents` still passes. Enter insertion before an existing nested subtree remains line-oriented and needs Typora-specific behavioral refinement.


Rectangular-table update: table data rows are now real `table → tableRow → tableCell` nodes. Pipe characters and padding are stored as hidden cell prefix/trailing metadata rather than inline text, while cell content remains tokenized inline Markdown. Separator rows remain metadata line leaves inside the table wrapper. Canonical serialization and position mapping treat each cell as a source leaf, so exact round-trip, typing inside cells, Tab cell selection, end-of-table row creation, and Enter row navigation all pass. This is now a rectangular cell schema, but it still lacks column/row structural commands, alignment editing, rowspan/colspan, and Typora-style table chrome.


Table structural-command update: row and column movement are now canonical rectangular transformations rather than line edits. Alt+Shift+ArrowLeft/Right moves the current column by swapping that column across header, separator, and body rows; Alt+Shift+ArrowUp/Down moves the current body row while keeping the header and separator fixed. Ctrl+Cmd+arrow is also mapped as the Typora-like chord, but browser/OS interception makes Alt+Shift the regression-test shortcut. Matrix cases verify `A B C → B A C` for column movement and `r1/r2 → r2/r1` for row movement. Insert/delete row/column and alignment commands are still pending.


Table operation update: canonical rectangular commands now also cover row insertion/deletion, column insertion/deletion, and left/center/right alignment metadata. Regression shortcuts are Alt+Shift+Enter/Backspace for rows, Alt+Shift+=/- for columns, and Alt+Shift+L/C/R for alignment. Matrix cases verify inserting a blank body row, inserting a rectangular column with separator expansion, and centering the current column as `:---:`. These shortcuts are prototype affordances rather than final Typora menu parity.


Table toolbar update: the token hybrid surface now shows a compact contextual toolbar while the caret is inside a table. Buttons invoke the same canonical rectangular commands as the keyboard shortcuts for row/column movement, insertion/deletion, and alignment. Browser verification confirms the toolbar appears in the sample table and invoking center alignment produces a token document transaction without leaving the hybrid surface.
