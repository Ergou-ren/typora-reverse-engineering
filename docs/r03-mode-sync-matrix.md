# Typora R03 — hybrid/source mode synchronization behavior matrix

Date: 2026-12-01  
Target: Typora macOS 1.14.16 (build 7791), bundle `abnerworks.Typora`  
Method: REA-led, question-driven controlled runtime probes plus bounded static evidence.  
Clean-room boundary: this document records externally observable behavior and interoperability requirements. It does not copy Typora implementation, assets, themes, icons, or proprietary text.

## 1. Scope and question set

R03 asks:

1. After hybrid → source, is document text byte-for-byte consistent?
2. After source → hybrid, how is invalid/incomplete Markdown recovered?
3. When the caret is in a heading, bold text, link, list, or code block, how is position mapped?
4. After switching modes, are undo/redo continuous across modes?
5. Which layer owns the dirty marker and document content?
6. What are source mode line-number, soft-wrap, and indentation rules?

Status: **partially answered, enough to guide P0 design**. Content fidelity, malformed recovery, timing, undo/redo, and source editor basics are now evidence-backed. Precise caret mapping and dirty-state ownership still need dedicated experiments.

## 2. Evidence types and confidence labels

- `R03RT-*`: runtime observation from controlled Typora runs.
- `R03ST-*`: bounded static evidence from application resources; not runtime proof.
- `R03IN-*`: inference from multiple observations.
- `R03U-*`: unresolved unknown.
- Confidence `high` means repeated or directly observed in controlled cases. `medium` means observed but needs more coverage. `low` means a hypothesis only.

Primary artifacts:

- Runtime harness: `/Users/devin/.local/typora-analysis/typora_harness.py`
- Corrected mode/undo runner: `/Users/devin/.local/typora-analysis/run_mode_cases3.py`
- Source-copy runner: `/Users/devin/.local/typora-analysis/run_copy_source_cases.py`
- Cursor probe runner: `/Users/devin/.local/typora-analysis/run_cursor_probe_matrix.py`
- Encoding runner: `/Users/devin/.local/typora-analysis/run_encoding_cases.py`
- Static evidence index: `/Users/devin/.local/typora-analysis/r03-static-evidence-index.md`
- Controlled fixture directory: `/Users/devin/repos/typora-ui-demo`
- Source-mode screenshot: `/Users/devin/screenshots/ss_cf9cf8f9.png`
- Hybrid screenshot: `/Users/devin/screenshots/ss_e3ad98e2.png`
- Malformed hybrid screenshot: `/Users/devin/screenshots/ss_9345f266.png`
- Long-line source screenshot: `/Users/devin/screenshots/ss_f6a907a5.png`

Earlier probe results produced before the AppleScript newline fix are excluded unless repeated by the corrected `case3-*` harness.

## 3. Executive conclusions

1. **Mode switching alone does not normalize source text.** In controlled valid, malformed, inline, and long-line files, entering source mode and copying the full source buffer produced text exactly equal to the file content. Evidence: `R03RT-01` to `R03RT-04`.
2. **Hybrid editing is asynchronously synchronized, and mode switching does not flush it.** A simple end-of-document insertion was lost when switching after 0.2–1.0 s in repeated controlled runs, but preserved at 1.2 s. Direct Cmd+S preserved the edit even at 0.2 s, and saving before an early mode switch also preserved it. Source-mode insertion was preserved even at 0.2 s. Evidence: `R03RT-15` to `R03RT-19`, `R03RT-31`, `R03RT-32`. This is controlled behavior, not yet a proven product-level debounce specification.
3. **R03 undo observations are superseded by R06.** R06 controls showed a more precise asymmetric rule: hybrid mode exposes global document undo, while source-mode undo does not expose pre-entry hybrid edits. Redo does not cross a mode switch in tested sequences. See `docs/r06-undo-redo-rules.md`.
4. **Malformed inline Markdown is preserved literally rather than repaired.** Unclosed emphasis/link syntax remains visible as literal text in hybrid mode. An unclosed fenced code block is still treated as a code block and exposes the language input. Evidence: `R03RT-09` to `R03RT-11`.
5. **Source mode is a distinct CodeMirror-based raw-text editor.** Static evidence shows line wrapping, line numbers, visible whitespace, active-line styling, bracket/tag auto-closing, and Markdown-list Enter/Tab behavior. Runtime evidence confirms soft wrapping visually. Evidence: `R03ST-01` to `R03ST-08`, `R03RT-06`.
6. **Caret mapping is nontrivial and currently under-specified.** Hidden Markdown delimiters participate in movement, but heading/list probes show nonlinear or unexpected mappings. Do not implement caret sync as “visible character offset equals source offset.” Evidence: `R03RT-27` to `R03RT-30`, `R03U-01`.
7. **Likely architecture: native layer receives synchronized full content plus source-mode flag.** This is static evidence only; exact dirty-state ownership remains unresolved. Evidence: `R03ST-09`, `R03U-04`.

## 4. Controlled behavior matrix

**R06 correction note:** rows R03RT-20 to R03RT-25 were early timing-sensitive probes and should not be interpreted as final undo rules. Use `docs/r06-undo-redo-rules.md` as the authoritative undo/redo behavior matrix.

Legend: H = hybrid mode, S = source mode. “copy exact” means Cmd+A/Cmd+C in source mode produced Unicode text exactly equal to the controlled file content.

| ID | Initial text / state | Operation | Observation | Reimplementation requirement | Unknowns / confidence |
|---|---|---|---|---|---|
| R03RT-01 | `mode-sync-valid.md` | open in H, inspect rendering | headings, emphasis, inline code, lists, quote, table, code block, block math, links, image rendered structurally; inline math remained literal because inline math is off by default | H is structured rich-text rendering of Markdown, not a separate preview pane | high |
| R03RT-02 | `mode-sync-valid.md` | open → H→S → select all/copy | copied source exactly equals original file text | entering S must serialize faithfully without normalization when no edit occurred | high |
| R03RT-03 | `mode-sync-malformed.md` | open → H→S → select all/copy | copied source exactly equals original malformed file text | malformed input must round-trip without correction solely from mode switching | high |
| R03RT-04 | `mode-sync-inline.md` | open → H→S → select all/copy | copied source exactly equals original inline fixture | nested inline constructs must serialize exactly on no-edit switch | high |
| R03RT-05 | `mode-sync-longline.md` | open → H→S → select all/copy | copied source exactly equals original long-line file text, including trailing LF | long lines must not be reflowed in stored text by S | high |
| R03RT-06 | `mode-sync-longline.md` | inspect S visually | long logical line soft-wraps across visual rows; no horizontal scrolling needed in the test window | S needs soft wrapping enabled by default | exact gutter numbering under wrapping unresolved; high for wrap, low for gutter detail |
| R03RT-07 | valid fixture | enter S visually | raw Markdown visible with syntax coloring, visible whitespace marks, active line, floating “Source Mode ×” exit control; sidebar hidden | S is an editor mode with explicit exit affordance and different chrome | high |
| R03RT-08 | valid fixture | return to H from S | structured hybrid rendering restored | H/S transitions must be reversible for valid content | high |
| R03RT-09 | malformed fixture with `**unclosed bold`, `*unclosed italic` | inspect H | unclosed emphasis delimiters remain literal text | do not auto-close or discard incomplete inline syntax | high |
| R03RT-10 | malformed table fragment | inspect H | malformed table remains literal text rather than becoming a table | table recognition requires valid table structure; invalid table source remains editable text | medium |
| R03RT-11 | unclosed fenced code block | inspect H | content is presented as a code block; visible language input contains `python` | unclosed fence can still be an interactive block in H while source remains malformed | medium; exact recovery grammar unknown |
| R03RT-12 | CRLF bytes `a\r\nb\r\n` | enter S, append `X` at end, save | file bytes became `b'a\r\nb\r\nX'` | S preserves existing CRLF line endings during simple append | high for this case; broader newline normalization untested |
| R03RT-13 | LF file `abc\n` | enter H, append `X` after document end, wait 0.8 s, direct save without mode switch | file bytes became `b'abcX\n'` | H end insertion occurs before final newline in this representation | medium |
| R03RT-14 | LF file `abc` without trailing newline | same direct-save append test | file bytes became `b'abcX'` | absence of trailing newline is preserved in simple H append | medium |
| R03RT-15 | `abc` in H | type/paste `X` at end, wait 0.2 s, H→S, save | saved text `abc`; insertion lost | clone must decide whether to replicate this data-loss-like timing behavior or flush pending edits before switching | high as controlled observation; product rule unknown |
| R03RT-16 | `abc` in H | type `X`, wait 0.4/0.6/0.8/1.0 s, H→S, save | all controlled runs saved `abc` | synchronization latency is at least about 1 s in these conditions | high for observations; exact threshold unknown |
| R03RT-17 | `abc` in H | type `X`, wait 1.2 s, H→S, save | saved text `abcX` | after synchronization, H edit is included in S serialization | high for controlled observation |
| R03RT-18 | `abc` | enter S, append `Y`, wait 0.2 s, S→H, save | saved text `abcY` | S edits are committed into document content even on fast exit in tested case | medium |
| R03RT-19 | `abc` | enter S, append `Y`, wait 1.2 s, S→H, save | saved text `abcY` | same result at slower timing | high |
| R03RT-20 | `abc`, H insertion `X` synchronized | H→S, undo, save | saved text `abc` | undo must be document-level, not confined to one editor surface | high |
| R03RT-21 | same H insertion | H→S→H, undo in H, save | saved text `abc` | undo remains continuous after round-trip in tested simple case | high |
| R03RT-22 | `abc`, S insertion `Y` | S→H, undo in H, save | saved text `abc` | undo crosses S→H for simple insertion | high |
| R03RT-23 | H insertion `X`, undo in H | enter S, redo, save | saved text `abc`; redo did not reapply across mode | compatibility requirement: redo does not cross H→S in tested sequence | medium |
| R03RT-24 | H insertion `X`, undo in H | redo in H, save | saved text `abcX` | same-mode redo works normally | medium |
| R03RT-25 | H insertion `X`, save first | H→S→H, undo, save | saved text `abc` | saving does not destroy undo history in tested sequence | medium |
| R03RT-31 | `abc` in H | type `X`, wait 0.2 or 1.0 s, direct Cmd+S without mode switch | both saved `abcX` | save triggers/uses a flush path that early mode switching does not | high for controlled observations |
| R03RT-32 | `abc` in H | type `X`, wait 0.2 s, Cmd+S, then immediately H→S and save | saved `abcX` | explicit save before switching protects pending H edits in tested case | medium-high |
| R03RT-26 | any opened document | no movement, insert at initial caret | insertion occurs at document end; static evidence also points to end-of-last-block initial caret | opening a document places initial caret at end of last block | medium-high |
| R03RT-27 | `aa **bb** cc` | move caret N right-arrow steps from start in H, enter S, insert `\|` | positions mapped to source indices shown in §5 | hidden inline delimiters participate in caret movement | high for listed positions, not generalized |
| R03RT-28 | `[x](u)` | one right-arrow from document start in H, then S insertion probe | result `[|x](u)` | link delimiters are traversable source positions in at least some contexts | low-medium; only one step tested |
| R03RT-29 | `# abc` | N right-arrow probes | results were nonlinear: N0→before `#`, N2→between `b/c`, N3/N4→end | heading marker mapping cannot be approximated by raw or visible offsets | medium for observations, low for interpretation |
| R03RT-30 | `- ab` | N right-arrow probes | N0→before `-`; N2/N3/N4→end | list marker mapping is nonlinear in these probes | medium for observations, low for interpretation |

## 5. Detailed caret probe: inline bold

Fixture: `aa **bb** cc`  
Probe method: Cmd+Up in H, press Right Arrow N times, H→S, insert `|`, save, measure byte/character index of `|`.

| Right-arrow count N | Saved result | `|` index | Interpretation |
|---:|---|---:|---|
| 0 | `|aa **bb** cc` | 0 | document-start/boundary position |
| 2 | `aa| **bb** cc` | 2 | arrows move through plain visible text normally |
| 3 | `aa |**bb** cc` | 3 | before the opening `**` delimiter |
| 4 | `aa *|*bb** cc` | 4 | inside the opening delimiter |
| 5 | `aa **|bb** cc` | 5 | after the opening delimiter, before bold text |
| 6 | `aa **b|b** cc` | 6 | inside bold text |
| 8 | `aa **bb*|* cc` | 8 | inside the closing delimiter |


Observed implications:

- Hidden delimiter positions are real caret stops in this inline-bold case.
- For the tested inline range, right-arrow count advanced one source character at a time, including hidden `*` characters.
- Therefore visible-text position and source position diverge whenever hidden delimiters exist, even if raw source-offset movement is internally consistent.
- The probe does not establish the same rule for headings, lists, links, tables, or code blocks.

## 6. Static source-mode facts

These are static facts from bounded inspection of application resources. They describe configured behavior/capability, not proof that every path executes.

| ID | Static fact | Relevance |
|---|---|---|
| R03ST-01 | CodeMirror configured with `lineWrapping` enabled | S soft-wraps long lines |
| R03ST-02 | CodeMirror configured with `lineNumbers` enabled | S has a line-number gutter |
| R03ST-03 | `visibleSpace` enabled | whitespace can be visualized in S |
| R03ST-04 | active-line styling enabled | current source line is highlighted |
| R03ST-05 | bracket/tag auto-close controlled by pairing preference | S text entry is not plain textarea behavior |
| R03ST-06 | Enter uses Markdown-list continuation; Tab/Shift-Tab use Markdown-list indentation/unindentation | source editing has Markdown-aware indentation behavior |
| R03ST-07 | entering source mode clears local CodeMirror history | cross-mode undo cannot be explained solely by CodeMirror local undo |
| R03ST-08 | no-edit exit can use cached hybrid HTML; edited source is reparsed when leaving source mode | optimization path exists; correctness implementation need not copy it initially |
| R03ST-09 | web layer synchronizes full content and source-mode flag to native layer through `controller.syncFullContent` | native shell likely needs synchronized document state for save/dirty/window behavior |
| R03ST-10 | default shortcut is `CmdOrCtrl+/` | macOS observed shortcut Cmd+/ |
| R03ST-11 | large/expensive content can enter “busy mode” | large-document behavior may differ and needs separate tests |

## 7. Answers to the six R03 questions

### Q1. After hybrid → source, is document text byte-for-byte consistent?

**Conditional.**

- With no hybrid edit, yes: controlled valid/malformed/inline/long-line fixtures copied from source mode exactly matched file text.
- After a hybrid edit, not immediately: switching before synchronization can lose the edit in controlled tests. At 1.2 s the edit appeared; at 0.2–1.0 s it did not. However, direct Cmd+S at 0.2 s preserved the edit, and saving before an early switch also preserved it. Thus the loss is specific to early mode switching, not an inability of the document layer to save recent edits.

Implementation meaning: a clone should serialize from a fully synchronized canonical document, not directly from partial editor DOM state. For user safety, the clone should flush pending edits before mode switch; Typora appears to flush on explicit save but not on early mode switch in the probed timing window.

### Q2. After source → hybrid, how is invalid/incomplete Markdown recovered?

Observed rules:

- Unclosed inline emphasis/link syntax remains literal.
- Malformed table text remains literal.
- Unclosed fenced code block is still represented as a code block, with the info string exposed as an editable language field.
- The malformed original text round-trips exactly when no edit is made.

Unknown: complete recovery grammar and edge cases for malformed nested structures.

### Q3. Caret in heading/bold/link/list/code block: how is position mapped?

Partially answered:

- Bold inline mapping is evidence-backed and shows hidden delimiter stops.
- Link first-step probe shows delimiter participation.
- Heading/list results are nonlinear and not yet explained.
- Code-block caret mapping was not tested.

Conclusion: caret sync must be a first-class mapping layer between structured rich-text positions and source offsets. It cannot be implemented as simple visible-text indexing.

### Q4. Are undo/redo continuous across modes?

**Superseded by R06 controlled results:**

- Undo is asymmetric. Source-originated edits can be undone after returning to hybrid, but hybrid-originated edits are not exposed to undo while still inside source mode.
- After returning to hybrid, undo is global/LIFO across hybrid- and source-originated edits.
- Redo does not cross a mode switch in tested sequences; same-surface redo works in both modes.

Static note: entering source mode clears CodeMirror-local history, so cross-mode undo must involve a higher-level document/editor history mechanism. The exact data structure is unknown and need not be copied. See `docs/r06-undo-redo-rules.md` for the controlled matrix.

### Q5. Which layer owns the dirty marker and document content?

Unresolved. Static evidence shows full content plus source-mode flag synchronized from web layer to native layer, which suggests the native shell needs authoritative-ish state for save/window behavior. Runtime dirty-marker experiments were not completed.

### Q6. Source mode line numbers, soft wrap, indentation?

Evidence-backed:

- soft wrap enabled and visually confirmed;
- line numbers statically enabled and gutter visible;
- visible whitespace enabled;
- active line enabled;
- indent unit/tab size derive from the configured code indent size;
- Enter continues Markdown lists; Tab/Shift-Tab indent/unindent Markdown lists.

Unknown: exact line-number gutter labeling under soft wrapping; the long-line screenshot is ambiguous and needs a dedicated visual/accessibility probe.

## 8. Clean-room implementation requirements for the clone

These are behavioral requirements, not implementation copying:

1. Maintain a canonical Markdown document model independent of H and S editor surfaces.
2. Entering S must serialize the canonical document exactly when no edit has occurred; mode switching alone must not normalize whitespace, malformed syntax, or trailing newlines.
3. Preserve original line-ending style in simple edits where possible.
4. Treat malformed Markdown as data, not an error state. Do not auto-repair or silently drop incomplete syntax.
5. Implement a document-position mapping layer with explicit rules for hidden delimiters, block markers, links, lists, headings, code fences, tables, and math.
6. Implement a document-level undo stack spanning H and S. Decide whether to match Typora’s redo limitation or intentionally improve it; this must be a product decision.
7. Before switching modes, flush pending H edits into the canonical document. Typora’s observed timing behavior may lose edits; a clone should not copy likely data-loss behavior unless strict bug-for-bug compatibility is required.
8. Implement S as a real code editor surface with soft wrap, line numbers, active line, whitespace display, bracket pairing, Markdown-list Enter/Tab behavior, and configurable indentation.
9. Keep embedded interactive blocks in H, especially fenced code blocks, even when source is syntactically incomplete.
10. Do not rely on HTML cache as the source of truth in P0. A no-edit fast path can be added later after correctness is established.

## 9. Open unknowns and recommended next probes

| ID | Unknown | Why it matters | Recommended next probe |
|---|---|---|---|
| R03U-01 | exact caret mapping in headings/lists/code/tables/math | required for accurate mode switching | deterministic probes using mouse clicks and accessibility positions, not only arrow counts |
| R03U-02 | exact synchronization delay/debounce semantics | determines data-loss avoidance and mode-switch behavior | instrument repeated timings around 1.0–1.2 s and compare typed/pasted/input-method text |
| R03U-03 | exact redo model across modes | needed for compatibility decision | matrix of multi-step edits, save points, and direction changes |
| R03U-04 | dirty marker ownership and save command flow | needed for window close/save behavior | observe title/state while editing in H/S before save |
| R03U-05 | line-number rendering under soft wrap | visual fidelity requirement | use high-resolution screenshots/accessibility with controlled line lengths |
| R03U-06 | code-block internal caret mapping | important for embedded editor design | probes inside fenced blocks and language input field |
| R03U-07 | malformed nested Markdown recovery | needed for parser tolerance | systematic malformed matrix rather than one fixture |
| R03U-08 | large-document busy mode threshold and behavior | affects performance architecture | controlled file-size ramp |

## 10. Verdict for R03

R03 is sufficiently complete to unblock architecture design, but not sufficient for pixel-perfect or keystroke-perfect replication.

Unblocked now:

- canonical document architecture;
- dual editor-surface design;
- source-mode editor requirements;
- malformed-input preservation requirements;
- document-level undo design;
- need for explicit position mapping.

Still required before P0 editor implementation:

- caret/selection mapping experiments;
- dirty/save lifecycle experiments;
- more detailed input synchronization behavior.

Recommended next task: **R05 caret/selection behavior**, run in parallel with a smaller focused follow-up on R03U-02/R03U-04 if timing and dirty-state behavior are considered product-critical.
