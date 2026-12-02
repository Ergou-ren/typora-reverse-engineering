# Table behavior implementation

Date: 2025-12-02
Status: first R09-compatible table navigation milestone in the Milkdown demo shell

## Implemented behavior

- `Tab` moves to the next cell in row-major order.
- `Shift+Tab` moves to the previous cell.
- `Tab` in the final cell appends a row and moves into the new row.
- `Enter` in a non-final row moves to the same column in the next row and selects the target cell content.
- `Enter` in the final row exits the table by inserting a paragraph after it.

## Evidence

`prototype/scripts/table-behavior-matrix.mjs` writes `evidence/table-behavior-matrix.json`.

Verified results:

| Case | Result |
| --- | --- |
| initial fixture | 4 rows, 8 cells |
| Tab from first cell | selects `P0 status` |
| Shift+Tab | selects `Capability` |
| Tab at final cell | 5 rows, 10 cells |
| Enter in non-final row | selects `Source projection` in the same column of the next row |
| Enter in final row | exits table into a following paragraph |

## Implementation notes

- Milkdown already had row-major cell navigation but did not append a row at the end.
- The prototype adds a higher-priority table keymap in `src/lib/tableBehavior.ts`.
- The row insertion command preserves Milkdown's alignment-aware row creation.
- Vertical Enter navigation uses the table map rather than naive row-major `goToNextCell`, because Enter must preserve the column.

## Limitations

- Rowspan/colspan edge cases are not specially handled yet.
- Column/row move commands and alignment commands remain Milkdown/Crepe native behavior; they have not yet been mapped into a demo command UI.
- This is block/table behavior in the Milkdown shell, independent of the token-authoritative inline editing layer.
