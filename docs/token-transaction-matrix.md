# Token editor multi-edit transaction matrix

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

Date: 2026-12-02
Status: first controlled transaction matrix completed on the isolated single-paragraph token editor

Evidence: `evidence/token-transaction-matrix.json`  
Runner: `prototype/scripts/token-transaction-matrix.mjs`

## Results

| Case | Observed result | Interpretation |
|---|---|---|
| select all + delete | empty paragraph, 0 syntax nodes | raw deletion works |
| undo clear | exact initial fixture restored, 11 syntax nodes | structural restoration through undo works |
| type `**xy**` | exact serialized source, 4 syntax nodes, one strong element | complete strong input retokenizes into syntax-node structure |
| type `[z](w)` | exact serialized source, 5 syntax nodes, one link element | complete simple link input retokenizes |
| type `**incomplete` | remains literal, 0 syntax nodes | incomplete constructs are not forced into structure |
| undo once after typed `**xy**` | serialized `**xy*`, emphasis structure survives | undo granularity is wrong: it removes one typed character/step rather than the grouped typed sequence |

## Key findings

1. **The token-authoritative retokenization loop works for typed input.** Complete strong/link syntax becomes real syntax nodes; incomplete syntax remains literal.
2. **The first serious production blocker is undo grouping.** Because normalization replaces the paragraph after each input transaction, browser/ProseMirror history does not merge adjacent typing into the behavior observed in Typora. One undo after `**xy**` produced `**xy*` rather than removing a coherent input unit.
3. **Malformed intermediate states are structurally meaningful.** `**xy*` is not just text in the current model: it can retokenize into emphasis plus literal syntax, matching the deletion rules but making undo semantics more complex.
4. **Caret restoration is approximate.** One observed undo restoration left the reported position at 0, outside the normal editable paragraph start; caret mapping needs explicit clamps/tests.

## Architectural consequence

The token-authoritative direction remains validated, but whole-paragraph replacement after every keystroke is insufficient. The next implementation milestone must introduce a transaction pipeline that distinguishes:

- user input transactions;
- normalization transactions;
- undoable semantic units;
- non-undoable or normalization-only metadata updates.

ProseMirror history cannot be treated as an afterthought: normalization must either be folded into the same undo unit without breaking adjacent typing groups, or the editor must own a custom command history above raw text transactions.

## Next implementation target

Implement explicit history-aware normalization in the isolated editor and test these acceptance cases:

1. typing `x` then `y` undo behavior matches observed Typora grouping;
2. typing `**xy**` does not require one undo per character;
3. deleting one delimiter plus retokenization remains one undo unit;
4. undo never restores stale marks or malformed token/node mismatch;
5. caret stays within valid logical positions after every undo/redo.

Selection-across-delimiter behavior remains untested.

## Follow-up experiment: input-rule transformation attempt

A short implementation attempt tried to avoid append-only normalization by transforming complete typed constructs through ProseMirror input rules. This exposed another blocker: strong/emphasis delimiter ambiguity. In `**xy**`, the first closing `*` can prematurely complete an emphasis-shaped substring before the second closing `*` arrives. A naive input-rule implementation produced object-placeholder text and incorrect emphasis structure, so the experimental code was reverted rather than committed.

Conclusion: typed transformations cannot be implemented as simple independent regex input rules. They need delimiter-run-aware parsing with lookahead/rewrite semantics, or a transaction pipeline that understands `**` as a delimiter run rather than two independent `*` tokens.

## Resolution update: delimiter-run-aware input rules

The input-rule blocker has now been fixed in the isolated spike:

1. emphasis input rules use a negative lookbehind so the second `*` of an opening `**` run cannot prematurely open emphasis;
2. the inline tokenizer applies the same delimiter-run rule and no longer parses `**xy*` as emphasis;
3. structural fingerprints avoid whole-paragraph normalization when typing only changes visible text;
4. input-rule transformation creates token syntax nodes in the user input transaction itself.

Controlled result after a history-time gap:

- typing `**xy**` produces exact serialized `**xy**`, four syntax nodes, and one strong element;
- one undo removes the whole typed construct and returns to the empty paragraph rather than stepping through `**xy*` one character at a time;
- incomplete `**incomplete` remains literal.

The regression suite now includes a unit test ensuring `**xy*` is not treated as emphasis. Paste verification was added: pasting `pre **bold** [x](u) post` produces exact source, nine syntax nodes, one strong structure, and one link; after a history gap, one undo removes the entire paste. This validates the first delimiter-run-aware transaction design, though typed nested input and exact cross-paragraph caret offset mapping remain untested.


Nested paste update: pasting `**bold *it* end**` now preserves exact source, creates six syntax nodes, and renders nested emphasis inside strong. The visible strong range is split into multiple DOM strong elements because ProseMirror represents marks on text segments; this is expected in the spike and does not indicate three semantic strong constructs.


Selection deletion update: selecting the complete `**bb**` range including delimiters and deleting it removes the whole construct, leaving exact source `aa  cc [x](u) and `code``; one undo restores the original source, syntax nodes, and strong structure.


Multi-paragraph update: the spike schema now accepts multiple paragraphs and paste of `aa **bb**\n\nsecond [x](u)` produces two paragraphs, exact blank-line-preserving serialization, paragraph-scoped construct IDs, and correct strong/link token structures. Caret position display remains a raw ProseMirror position rather than a normalized multi-paragraph source offset.

## Typed nested-input blocker

A direct typed-input probe for `**bold *it* end**` exposed a deeper input-rule limitation: once the inner emphasis has been transformed into syntax nodes, ProseMirror input-rule text matching sees those leaf atoms as object replacement characters rather than their Markdown characters. The outer strong input rule therefore tokenizes corrupted source such as `**bold ￼it￼ end**` instead of the intended nested Markdown.

A quick range-serialization patch was tried and reverted because it regressed even simple strong completion; the committed implementation remains the stable multi-paragraph version. Correct typed nested input requires input transformation driven by the token-authoritative source model rather than ProseMirror regex input rules over rendered document text. This has now been implemented for single-paragraph typing: the spike intercepts text input, updates a canonical source string, tokenizes that source, and replaces the editor document from the token structure in the same user transaction.


Canonical typed-input update: typing `**bold *it* end**` now preserves exact nested source, creates six syntax nodes, and renders nested emphasis inside strong. Typing simple strong/link/code also works through the canonical pipeline. After a history gap, one undo removes the typed construct as a coherent unit. Multi-paragraph limitation update: source-position mapping now accounts for top-level block boundaries and the two newline characters that separate serialized paragraphs. Typing strong syntax at the end of the second paragraph produces exact canonical Markdown and correct token structure. Canonical Backspace/Delete handling also edits the source buffer directly, including removal of the two-character paragraph separator when deleting across a boundary.


Canonical deletion update: Backspace/Delete now update the same canonical source buffer as typed input instead of relying on raw ProseMirror deletion plus a later normalization transaction. This preserves the verified delimiter deletion semantics while making deletion part of the token-authoritative pipeline. Multi-paragraph typing is verified by `type-strong-in-second-paragraph`; cross-boundary paragraph merge is now covered by the deterministic `delete-across-paragraph-boundary` matrix case. The spike exposes its EditorView only as a test hook so the matrix can place the caret at an exact hidden delimiter/block-boundary position.
