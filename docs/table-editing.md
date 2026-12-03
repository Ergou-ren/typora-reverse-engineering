# Typora R09 — Table editing behavior

Date: 2026-12-01  
Target: Typora macOS 1.14.16 (build 7791)  
Method: REA-led controlled runtime probes using accessibility inspection, context/main-menu operations, keyboard-only navigation probes, saved-Markdown comparison, and screenshots.

Clean-room boundary: this document records externally visible behavior for independent implementation. It does not copy Typora implementation, themes, icons, or proprietary assets.

## 1. Evidence artifacts

- Raw machine-readable probe results: `evidence/r09-table-results.json`
- Selected compressed visual evidence: `evidence/r09-selected-screenshots/`
- Related input-time table creation evidence: `docs/r04-input-transform-matrix.md`

Validity notes:

1. Most structural operations were run through the table context menu and verified by saved Markdown.
2. Keyboard navigation probes started from the deterministic initial caret at the end of the fixture table. Earlier physical-click probes were unreliable because clicking blank parts of a cell did not always establish a text caret; those entries are annotated in the JSON and are not used for conclusions here.
3. Row/column movement was verified with keyboard-controlled cell selection. Menu evidence shows Ctrl+Command+arrow shortcuts for move operations; an Option+Up probe also moved a row, but the menu-displayed shortcut should be treated as authoritative.
4. Screenshots are evidence for visual structure; saved Markdown is evidence for serialization. A valid table often serializes back to semantically identical source, so both are needed.

## 2. Executive conclusions

1. Typora tables are rectangular structured objects in hybrid mode: header row plus body rows, with editable cells; the Markdown separator row is not a visible editable row.
2. Table operations are structural transactions, not plain text edits. Adding or deleting rows/columns updates the whole rectangular model and separator row.
3. Row and column movement swaps with the adjacent row/column. In three-column probes, moving column 1 right produced `B A C`; moving column 2 right produced `A C B`; moving column 2 left produced `B A C`; moving column 3 left produced `A C B`.
4. Tab/Shift+Tab navigate in row-major order. The destination cell content is selected as a unit, so typing immediately replaces the whole destination cell.
5. Tab at the end of the table creates a new empty row. Enter in a non-last row moves to the same column in the next row. Enter in the last row exits the table and creates a normal paragraph after it.
6. A literal pipe typed inside a cell is escaped as `\|` in Markdown serialization.
7. Alignment buttons edit only the current column's separator metadata. In un-prettified output the forms were `:-`, `:-:`, and `-:` for left/center/right.
8. `Copy Table` copies a prettified Markdown table to the clipboard, even when the document source itself remains unaligned.
9. Irregular loaded rows are displayed as a rectangular table using the header column count: missing cells appear blank, while extra cells were not exposed in the accessibility table. The unedited source remained byte-identical in the controlled load case.

## 3. UI and object model observations

| ID | Observation | Evidence | Confidence |
|---|---|---|---|
| R09T-01 | Valid pipe-table source renders as a structured table; header and body rows contain editable cell text areas. | `irregular-load` / table accessibility queries | high |
| R09T-02 | The Markdown separator row is hidden as a visual row and represented structurally. | all table fixtures | high |
| R09T-03 | Focusing/activating a table reveals floating controls: Resize Table, Align Left, Align Center, Align Right, Delete Table. | `table-menu.jpg`, toolbar query output | high |
| R09T-04 | Context menu operations include Add Row Above/Below, Add Column Before/After, Delete Row/Column, Copy Table, Prettify Source Code, Delete Table. | context menu captures and probe results | high |
| R09T-05 | Paragraph → Table main menu additionally exposes Move Table Row/Column commands. Menu glyphs show Ctrl+Command+arrow shortcuts. | `table-menu.jpg` | high |

## 4. Structural edit matrix

Base fixture unless otherwise noted:

```markdown
| A | B |
| - | - |
| r1x | r1y |
| r2x | r2y |
```

| ID | Operation | Saved result / behavior | Confidence |
|---|---|---|---|
| R09T-10 | Add Row Above with caret/selection in first body row | blank row inserted between header and first body row | high |
| R09T-11 | Add Row Below in first body row | blank row inserted after first body row and before second | high |
| R09T-12 | Add Column Before in first column | blank column inserted before column A; separator gains one column | high |
| R09T-13 | Add Column After in first column | blank column inserted after column A; separator gains one column | high |
| R09T-14 | Delete Row in first body row | first body row removed; second body row remains | high |
| R09T-15 | Delete Column in first column | first column removed; table becomes one column | high |
| R09T-16 | Move second body row up | row order becomes `r2`, then `r1` | high |
| R09T-17 | Move first body row down | row order becomes `r2`, then `r1` | high |
| R09T-18 | Move column 1 right in 3-column table | `A B C` becomes `B A C` | high |
| R09T-19 | Move column 2 right in 3-column table | `A B C` becomes `A C B` | high |
| R09T-20 | Move column 2 left in 3-column table | `A B C` becomes `B A C` | high |
| R09T-21 | Move column 3 left in 3-column table | `A B C` becomes `A C B` | high |

Implementation implication: row/column insertion and movement should be canonical table operations. They must not be implemented as line-oriented text edits, because they update every row and preserve rectangular consistency.

## 5. Alignment, formatting, and copy behavior

| ID | Operation | Observation | Confidence |
|---|---|---|---|
| R09T-30 | Align Left in first column | separator became `| :- | - |` | high |
| R09T-31 | Align Center in first column | separator became `| :-: | - |` | high |
| R09T-32 | Align Right in first column | separator became `| -: | - |` | high |
| R09T-33 | Prettify Source Code | cells and separator were padded to aligned columns, e.g. `| r1x  | r1y-long   |` | high |
| R09T-34 | Copy Table | plaintext clipboard contained a prettified Markdown table, even though document source remained compact | high |
| R09T-35 | Structural edit after compact input often caused normalized/padded serialization in edited tables | several context-operation outputs | high |

`Copy Table` plaintext result:

```markdown
| A    | B    |
| ---- | ---- |
| r1x  | r1y  |
| r2x  | r2y  |
```

## 6. Resize grid behavior

Pressing the floating **Resize Table** control opens a visual grid selector. The dimensions count the header row as part of the table. In the controlled 2-column/2-body-row fixture, choosing the third row/third column position produced a 3-column table while retaining the existing two body rows:

```markdown
| A | B |  |
| - | - | - |
| r1x | r1y |  |
| r2x | r2y |  |
```

Evidence: `resize-grid-selector.jpg`, `resize-grid-3x3.jpg`, `R09T-40` in JSON.

Unknown: exact maximum grid dimensions and whether the same control is also intended for width resizing. Despite its label, the observed control is a row/column-count selector, not a drag-to-resize-column-width UI.

## 7. Keyboard navigation matrix

The initial caret after opening the fixture was at the end of the last cell. Shift+Tab probes used explicit delays to avoid dropped key events.

| ID | Input sequence | Observed result | Interpretation | Confidence |
|---|---|---|---|---|
| R09T-50 | Tab at end of last cell | new empty row appended | end-of-table Tab is a row-creation operation | high |
| R09T-51 | Shift+Tab once from last cell, type `Z` | `r2x` became `Z` | backward move to previous cell; destination content selected/replaced | high |
| R09T-52 | Shift+Tab twice, type `Z` | `r1y` became `Z` | row-major backward navigation | high |
| R09T-53 | Shift+Tab three times, type `Z` | `r1x` became `Z` | row-major backward navigation across rows | high |
| R09T-54 | Shift+Tab twice, Tab once, type `Z` | `r2x` became `Z` | Tab moves forward in row-major order and selects destination cell content | high |
| R09T-55 | Enter in row 1 column 2, type `Z` | `r2y` became `Z` | Enter moves vertically to same column in next row; destination content appears selected/replaced | high |
| R09T-56 | Enter in last row | caret left table and `Z` became a paragraph after table | Enter in last row exits/creates following paragraph | high |
| R09T-57 | type `|tail` inside first column | saved as `r1x\|tail` | literal cell pipes are backslash-escaped | high |

Navigation order established by the probes:

```text
r1x → r1y → r2x → r2y
```

Backward navigation is the reverse. This is row-major order, not column-major order.

## 8. Irregular table loading

Input:

```markdown
| A | B |
| - | - |
| one |
| x | y | z |
```

Runtime accessibility observation:

- row 1 exposed `one` plus a blank second cell;
- row 2 exposed only `x` and `y`; `z` was not exposed as a table cell;
- two table columns were exposed, matching the header/separator column count;
- unedited saved source remained unchanged.

Evidence: `irregular-load` query and screenshot.

Interpretation: the hybrid table model is rectangular and uses header/separator column count as authoritative. Extra source cells may be hidden from the structured projection. Unknown: whether editing/saving the table preserves, migrates, or drops extra source cells.

## 9. Clean-room implementation requirements

A clone should model tables as a canonical node approximately like:

```ts
interface TableNode {
  type: 'table';
  columns: TableColumn[]; // alignment metadata
  header: TableCell[];
  rows: TableCell[][];
  source?: SourceSpanInfo;
}
```

Required behavior for compatibility:

1. Rectangular invariant: all rows have `columns.length` cells in the canonical model.
2. Separator row is metadata, not a user-visible content row.
3. Structural commands operate on the table node and serialize every row consistently.
4. Alignment is per-column metadata serialized into separator markers.
5. Tab/Shift+Tab use row-major cell order; destination cell content is selected as a unit.
6. Tab at the end appends a row; Enter moves down one row or exits after the last row.
7. Pipe characters in cell text must be escaped during Markdown serialization.
8. Copy Table should produce Markdown text independent of the visual source spacing in the document.
9. Prettify is a formatting command and should be undoable as one transaction.
10. Loading irregular tables needs an explicit preservation policy. Typora visually rectangularizes them; exact preservation after editing remains unknown.

## 10. Unknowns and future probes

- Whether extra cells in irregular rows survive after the table is edited.
- Exact behavior when adding rows/columns while multiple cells are selected.
- Table cell inline editing details: multiline content, inline math, links, images, nested markup.
- Copy Table rich pasteboard flavors beyond plaintext Markdown.
- Table width/resize interactions beyond the row/column-count grid.
- Merged cells: no evidence of support; GFM-style pipe tables do not naturally represent them.
- Behavior at boundaries when moving the first row up, last row down, first column left, or last column right.
- Undo grouping for structural table operations.
## 11. Implementation milestone — pipe escaping in cells

The token-authoritative prototype now escapes unescaped pipe characters typed or pasted as single-line text inside a structured table cell. The inserted canonical Markdown is `\|`, so the pipe remains literal cell content instead of splitting the row into extra cells; already escaped pipes are not double-escaped. Multi-line paste remains structural Markdown paste rather than cell-text escaping. Browser matrix coverage verifies typing `|tail` inside the first cell serializes as `Name\|tail` while preserving the original two-row/four-cell table structure.

Remaining limitation: irregular row rectangularization is still incomplete, and rich table copy/paste behavior is not implemented.
## 12. Implementation milestone — prettify table source

The token-authoritative prototype now has a `prettify` structural table command exposed in the table toolbar. It computes each column width as `max(4, widest cell source length)`, preserves left/center/right colon metadata in separator cells, rectangularizes missing cells, pads cells with trailing spaces, and rewrites the table as one canonical editing transaction. Browser matrix coverage reproduces the Typora probe output exactly for the controlled fixture:

```markdown
| A    | LongHeader |
| ---- | ---------- |
| r1x  | r1y-long   |
| r2x  | r2y        |
```

Remaining limitation: this intentionally rewrites irregular rows into rectangular rows; separate byte-preserving irregular-row projection policy is still unresolved. `Copy Table` clipboard export is not yet implemented.
## 13. Implementation milestone — copy table as prettified Markdown

The token-authoritative prototype now exposes a table `复制` toolbar action. It copies the current table to the system clipboard as prettified Markdown using the same width/alignment rules as the prettify command, while leaving the document's compact canonical source unchanged. Browser matrix coverage verifies Typora's controlled clipboard form exactly:

```markdown
| A    | B    |
| ---- | ---- |
| r1x  | r1y  |
| r2x  | r2y  |
```

The same matrix also verifies that the document source remains compact after copy. Rich Clipboard flavors, HTML table export, and paste-back specialization are not yet implemented.
## 14. Implementation milestone — delete table structural command

The token-authoritative prototype now exposes a table `删表` toolbar action. It removes the complete contiguous table block as one canonical editing transaction, including up to two line endings after the final table row so surrounding paragraphs do not accumulate an extra blank line. Browser matrix coverage verifies a table between two paragraphs is removed while the document serializes cleanly as:

```markdown
before

after
```

Remaining limitation: this is a destructive structural command and currently has no confirmation or table-specific undo grouping beyond the editor's ordinary transaction history.

## 15. Implementation milestone — TSV paste distribution

The token-authoritative prototype now treats tab-separated clipboard text pasted inside a table cell as structured cell data rather than plain text. Paste starts at the current row/column, overwrites the covered rectangular range, and expands the table with additional rows or columns when the pasted data extends beyond the existing table. Expansion preserves existing cells and separator alignment metadata, while the affected table is serialized in the canonical compact pipe-row form.

Browser matrix coverage verifies both in-place distribution:

```markdown
| A | B |
| - | - |
| a1 | b1 |
| a2 | b2 |
```

and row/column expansion from a 2×2 paste target to a 3-column, 5-data-row table. This is currently a plain-text TSV compatibility behavior; rich HTML table pasteboard flavors and direct Typora paste evidence remain future probes.

## 16. Implementation milestone — typed table creation and header/separator validation

The token-authoritative prototype no longer treats every isolated pipe-delimited line as a table. A table is recognized structurally only when a pipe row is followed by a valid separator row; later contiguous pipe rows become body rows. This aligns load/paste parsing with the Markdown table grammar and prevents typed partial pipe text from restructuring before the Enter boundary.

Typing a leading/trailing-pipe row such as `| A | B |` and pressing Enter now creates the table skeleton as one structural transaction:

```markdown
| A | B |
| - | - |
|  |  |
```

The caret is placed in the first body cell. Blank table cells now divide their padding whitespace into hidden leading/trailing cell metadata instead of treating all padding as trailing suffix, so typing `x` in the first empty body cell produces the natural compact form `| x |  |` rather than inserting text after the cell padding. Editing-feel matrix coverage verifies the complete typed flow and exact canonical serialization.

This intentionally implements the useful part of Typora's immediate first-row table transformation without copying the malformed multiline separator workflow observed in R04RT-17.


## 17. Implementation milestone — irregular-row rectangular projection

The token-authoritative prototype now projects irregular pipe-table rows into a rectangular visual table without rewriting the canonical source merely because the document was loaded. The header row defines the projected column count. Rows with fewer cells receive non-canonical `virtual` cells so the visual grid remains rectangular; rows with extra cells retain those cells as `overflow` nodes hidden from the visual projection while their source text remains intact.

Missing cells are materialized only when the user edits or navigates into them. For example, loading:

```markdown
| A | B |
| - | - |
| x |
| y | z | extra |
```

preserves that exact source while visually showing one empty second-column cell in the `x` row. Moving forward from `x` with Tab materializes the missing canonical cell; typing `y` produces:

```markdown
| A | B |
| - | - |
| x | y |
| y | z | extra |
```

The matrix also now covers Shift+Tab moving backward to the previous cell and selecting its content for replacement. Remaining limitation: overflow cells are preserved in canonical source but not directly editable in the visual grid, and richer policies for exposing/deleting overflow content still need Typora probes.
