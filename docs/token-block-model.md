# Token editor structural block model

Date: 2025-12-02
Status: first structural-block milestone in the isolated token-authoritative editor

## Implemented behavior

The token editor spike now understands three single-line structural block forms in addition to plain paragraphs:

- ATX headings such as `# Title`
- block quotes such as `> quote`
- unordered list-item lines such as `- item`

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

- Blocks are still separated by blank lines in the spike parser. Consecutive list lines without blank separators are not yet grouped correctly.
- The schema uses one ProseMirror paragraph node type with structural attributes and dynamic rendering. This is deliberate spike simplification, not the final document schema.
- Lists are flattened line items, not nested list trees.
- Fenced code blocks, tables, ordered lists, task lists, setext headings, multi-line paragraphs, and lazy block input transformations are not implemented yet.
- Typing `# ` currently structuralizes immediately when the pattern becomes valid; Typora's delayed Enter transformation is not yet modeled in this layer.
