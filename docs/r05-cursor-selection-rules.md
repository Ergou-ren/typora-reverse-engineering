# Typora R05 — caret and selection behavior rules

Date: 2026-12-01  
Target: Typora macOS 1.14.16 (build 7791)  
Method: REA-led controlled UI probes, accessibility-tree inspection, screenshots, insertion-marker roundtrips, and bounded static CSS/JS evidence.

Clean-room boundary: this document describes externally observable behavior and high-level architecture needed for independent implementation. It does not copy Typora implementation, styling, assets, or proprietary code.

## 1. Scope

R05 asks: **when the caret enters a block or inline construct in hybrid mode, when does Markdown source become visible, and how do caret/selection positions behave?**

This report covers:

- inline expansion for bold, italic, inline code, and links;
- block-level markers for headings, lists, quotes, tables, and fenced code blocks;
- caret mapping in both hybrid→source and source→hybrid directions;
- selection visibility rules and selection behavior across mode switches;
- static DOM/CSS evidence for the expansion mechanism.

## 2. Evidence artifacts

Primary artifacts:

- Probe results JSON: `evidence/r05-probe-results.json`
- Static evidence index: `docs/r05-static-evidence-index.md`
- Fixture: `fixtures/r05-cursor-selection.md`
- Selection probe runner: `experiments/run_r05_selection_copy.py`
- Reverse-caret runner: `experiments/run_r05_reverse_caret.py`
- R05 screenshots: `evidence/r05-screenshots/`

Related R03 artifact corrected during R05:

- `docs/r03-mode-sync-matrix.md` — the inline-bold probe table was corrected after re-reading retained output files. The corrected data shows one-source-character arrow movement in the tested inline range.

## 3. Executive conclusions

1. **Inline Markdown metadata is hidden by default and revealed only for the active/local inline construct.** Caret entry into bold, italic, inline code, or link text reveals that construct’s delimiters; link entry also reveals the destination. Evidence: `R05RT-01` to `R05RT-05`, `R05ST-01` to `R05ST-05`.
2. **Block-level Markdown markers are not revealed as editable text in hybrid mode.** Caret entry into a heading, list item, quote, table, or fenced code block keeps the structural rendering: no `#`, `-`, `>`, pipe table source, or fence delimiters appear. Evidence: `R05RT-06` to `R05RT-10`.
3. **Within simple inline constructs, arrow-key caret movement maps one source character per step, including hidden delimiters.** This was confirmed forward H→S for bold and links, and reverse S→H for bold. Evidence: `R05RT-11` to `R05RT-13`.
4. **Block-content start is a special asymmetric boundary.** Direct insertion in hybrid at the start of heading/list content lands after the block marker (`# ` or `- `), but H→S insertion without moving landed before the block marker. In the reverse direction, source offsets inside the marker clamp to content start. Evidence: `R05RT-14` to `R05RT-16`.
5. **Selections do not survive mode switches in tested single-line cases.** Copying after H→S or S→H produced no selected text. Insertion probes collapsed the caret to the right/end boundary of the former selection for both forward and backward selections. Evidence: `R05RT-21` to `R05RT-26`.
6. **Local selection can expand inline metadata, but broad selection does not.** Double-clicking inside bold revealed `**`; fresh Cmd+A and triple-click paragraph selection did not reveal inline delimiters. Evidence: `R05RT-17` to `R05RT-20`.
7. **The implementation architecture separates content, metadata, and expansion state.** Static CSS/DOM evidence shows hidden `md-meta`/`md-content` spans made visible by expansion classes. This is a useful clean-room architectural model, but the exact implementation need not be copied. Evidence: `R05ST-01` to `R05ST-10`.

## 4. Runtime behavior matrix

| ID | Initial state | Operation | Observation | Reimplementation requirement | Confidence / limitation |
|---|---|---|---|---|---|
| R05RT-01 | paragraph with `**bold text**` | click/place caret inside bold text | opening and closing `**` appear around the active bold span, visually de-emphasized; bold formatting remains visible | active inline construct must reveal delimiters without changing document text | high; screenshot `caret-bold-expand.png` |
| R05RT-02 | paragraph with `*italic text*` | place caret inside italic text | opening/closing `*` appear for the italic span; previous bold expansion collapses | only current active inline construct remains expanded | high; screenshot `caret-italic-expand.png` |
| R05RT-03 | paragraph with `` `inline code` `` | place caret inside code text | accessibility tree exposes separate backtick nodes around inline code | inline code delimiters participate in active inline expansion | high for AX observation; visual delimiters are subtle |
| R05RT-04 | `[link text](docs/guide.md)` | click inside link text | visual rendering expands to `[link text](docs/guide.md)` with destination visible | links expose text brackets and destination metadata while active | high; screenshot `caret-link-expand.png` |
| R05RT-05 | link active | click outside the link | expanded link metadata collapses after caret leaves | expansion is transient focus/caret state, not a document mutation | medium-high |
| R05RT-06 | `# Heading One` | click in heading / move to visual start | no `#` marker appears in hybrid rendering | heading marker is structural block metadata, not revealed as inline editable source | high; screenshot `heading-start-no-marker.png` |
| R05RT-07 | `- bullet item` | click inside list item | bullet remains `•`; raw `-` does not appear | unordered-list marker is structural metadata | high; screenshot `list-caret-no-hyphen.png` |
| R05RT-08 | `> quote text` | click inside quote | quote bar remains; `>` does not appear | quote marker is structural metadata | high; screenshot `quote-caret-no-marker.png` |
| R05RT-09 | fenced Python code block | click inside code content | code remains in embedded code block; fence delimiters do not appear | fenced block uses embedded code editing surface rather than visible fence source in hybrid | high; screenshot `codeblock-caret-no-fences.png` |
| R05RT-10 | Markdown table | click table cell | table remains a grid; pipes/separator row do not appear | table editing is structural/grid-based in hybrid | high; screenshot `table-caret-grid.png` |
| R05RT-11 | `aa **bb** cc` | move N right arrows in H, switch to S, insert `|` | tested N values map to the same source offsets, including hidden `*` positions | inline caret movement must account for hidden delimiter positions | high for simple bold case |
| R05RT-12 | `[x](u)` | same forward probe | tested offsets 0–5 map exactly to source offsets | link metadata characters are real caret positions | high for simple link case |
| R05RT-13 | `aa **bb** cc` | place caret at source offset in S, switch to H, insert `|` | tested in-range offsets map back to the same offsets; out-of-range offset clamps to end | simple inline reverse mapping can use source-offset identity | high for simple inline case |
| R05RT-14 | `# abc`, `- ab`, `abc` | Cmd+Up in H, insert directly in H | heading/list insertion lands at source offset 2 after block marker; plain paragraph insertion lands at 0 | hybrid block caret starts at content start, not before structural marker | high |
| R05RT-15 | `# abc`, `- ab` | Cmd+Up in H, switch to S without moving, insert `|` | insertion lands at offset 0 before block marker | H→S block-start mapping is lossy/asymmetric in tested case | high as observation; exact internal cause unknown |
| R05RT-16 | `# abc`, `- ab` | place caret at source offsets inside block marker, switch to H, insert `|` | offsets inside `# `/`- ` clamp to content start offset 2 | source→hybrid must clamp non-editable block-marker positions to content start | high for heading/list simple cases |
| R05RT-17 | `aa **bb** cc` | double-click `bb` in H | selected word remains highlighted and surrounding `**` become visible | local selection inside an inline construct expands its metadata | high; screenshot `doubleclick-bold-expand.png` |
| R05RT-18 | rich paragraph fixture | triple-click paragraph | whole visual paragraph selected; no inline delimiters expand | paragraph-scale selection does not use the same inline expansion behavior | high; screenshot `tripleclick-paragraph-no-expansion.png` |
| R05RT-19 | rich fixture, fresh state | Cmd+A | whole document selected; no inline delimiters expand | broad/document selection suppresses or does not trigger inline expansion | high; screenshot `select-all-no-inline-expansion.png` |
| R05RT-20 | `aa **bb** cc` | extend local selection from inside bold toward trailing text | bold delimiters remain visible while selection locally intersects/extends around the construct | selection expansion depends on selection shape/range, not only collapsed caret | medium; exact rule unresolved |
| R05RT-21 | `abcdef` | select `bc` in H and copy before switching | clipboard is `bc` | probe control: keyboard selection was real | high |
| R05RT-22 | `abcdef` | select `bc` in H, switch to S, copy | clipboard remains sentinel; no selection copied | H→S does not preserve selection in tested case | high |
| R05RT-23 | `abcdef` | select `bc` in S and copy before switching | clipboard is `bc` | probe control: source selection was real | high |
| R05RT-24 | `abcdef` | select `bc` in S, switch to H, copy | clipboard remains sentinel; no selection copied | S→H does not preserve selection in tested case | high |
| R05RT-25 | `abcdef` | forward-select `bc`, H→S, insert `|` | result `abc|def`; caret at right/end boundary offset 3 | if matching Typora, collapse forward selection to its end on mode switch | high for simple single-line case |
| R05RT-26 | `abcdef` | backward-select `bc`, H→S, insert `|` | result `abc|def`; caret still at right/end boundary offset 3 | direction/anchor is not preserved in tested case | high for simple single-line case |
| R05RT-27 | `abcdef` | forward-select `bc` in S, S→H, insert `|` | result `abc|def`; caret at right/end boundary offset 3 | same collapse behavior in reverse direction | high for simple single-line case |
| R05RT-28 | link in hybrid | first normal click on link | informational bar appears: Cmd+Click opens links / footnote definitions | link clicking positions the caret; opening requires modifier click | medium; peripheral UI behavior |

## 5. Detailed caret mapping results

### 5.1 Forward hybrid→source: simple bold

Fixture: `aa **bb** cc`  
Method: Cmd+Up, N right-arrow steps in hybrid, switch to source, insert `|`.

| N | Result | `|` index |
|---:|---|---:|
| 0 | `|aa **bb** cc` | 0 |
| 2 | `aa| **bb** cc` | 2 |
| 3 | `aa |**bb** cc` | 3 |
| 4 | `aa *|*bb** cc` | 4 |
| 5 | `aa **|bb** cc` | 5 |
| 6 | `aa **b|b** cc` | 6 |
| 8 | `aa **bb*|* cc` | 8 |
| 9 | `aa **bb**| cc` | 9 |
| 10 | `aa **bb** |cc` | 10 |
| 12 | `aa **bb** cc|` | 12 |

Interpretation: in this simple inline case, right-arrow movement corresponds to source-character movement even through hidden `*` delimiters. The delimiters are hidden visually but remain part of the position model.

### 5.2 Forward hybrid→source: simple link

Fixture: `[x](u)`

| N | Result | `|` index |
|---:|---|---:|
| 0 | `|[x](u)` | 0 |
| 1 | `[|x](u)` | 1 |
| 2 | `[x|](u)` | 2 |
| 3 | `[x]|(u)` | 3 |
| 4 | `[x](|u)` | 4 |
| 5 | `[x](u|)` | 5 |

Interpretation: brackets, parentheses, and URL characters are traversable source positions in hybrid mode even when hidden/collapsed visually.

### 5.3 Reverse source→hybrid: simple bold

Fixture: `aa **bb** cc`  
Method: enter source mode, move N right arrows, return to hybrid, insert `|`, save after synchronization.

| Source offset N | Result | `|` index |
|---:|---|---:|
| 0 | `|aa **bb** cc` | 0 |
| 3 | `aa |**bb** cc` | 3 |
| 6 | `aa **b|b** cc` | 6 |
| 7 | `aa **bb|** cc` | 7 |
| 9 | `aa **bb**| cc` | 9 |
| 11 | `aa **bb** c|c` | 11 |
| 13 | `aa **bb** cc|` | 12 |

Interpretation: in-range simple inline positions map back one-to-one. Offset 13 is beyond the 12-character fixture and clamps to end.

### 5.4 Block-start boundary asymmetry

Direct insertion in hybrid after Cmd+Up:

| Fixture | Direct H insertion result | Index |
|---|---|---:|
| `# abc` | `# |abc` | 2 |
| `- ab` | `- |ab` | 2 |
| `abc` | `|abc` | 0 |

But if the caret is first moved to document start in hybrid and then the mode is switched to source without any arrow movement, insertion lands before the block marker:

| Fixture | H→S insertion result | Index |
|---|---|---:|
| `# abc` | `|# abc` | 0 |
| `- ab` | `|- ab` | 0 |

Reverse source→hybrid clamping:

| Fixture | Source offset | Result after S→H insertion | Index |
|---|---:|---|---:|
| `# abc` | 0, 1, or 2 | `# |abc` | 2 |
| `# abc` | 3 | `# a|bc` | 3 |
| `- ab` | 0 or 2 | `- |ab` | 2 |
| `- ab` | 3 | `- a|b` | 3 |

Implementation interpretation:

- Hybrid editing treats block content start as the first editable position.
- Source mode can represent positions inside the block marker.
- Source→hybrid clamps marker-internal positions to content start.
- Hybrid→source block-start mapping is not an identity mapping in the tested no-movement case; it falls back to source offset 0.
- This boundary must be explicitly specified and tested in any clone.

## 6. Static architecture evidence

| ID | Static evidence | Architectural meaning |
|---|---|---|
| R05ST-01 | `.md-meta` hidden by default in `base-control.css` | delimiter spans exist in DOM even when invisible |
| R05ST-02 | `.md-content` hidden by default | link destinations and similar metadata are represented separately |
| R05ST-03 | `.md-expand .md-meta` / `.md-expand .md-content` become visible | expansion is visual state over existing DOM, not document mutation |
| R05ST-04 | `.md-expand-on-selection` exists | selection-specific expansion behavior exists |
| R05ST-05 | strong/emphasis/code render as paired wrapper spans with before/after metadata spans | inline constructs have explicit delimiter nodes |
| R05ST-06 | links use a metadata-containing wrapper with separate `[`, `]`, destination/content, and closing metadata spans | link expansion is structured, not plain-text re-rendering |
| R05ST-07 | cursor/selection update logic removes prior `.md-expand` before recalculating | active expansion is transient and single-current-element oriented |
| R05ST-08 | active inline element receives `.md-expand`; containing block receives `.md-focus` | caret state has both inline expansion and block focus dimensions |
| R05ST-09 | inline math has separate `.md-inline-math.md-expand` logic | math expansion may differ and requires separate probes |
| R05ST-10 | images also have expansion-related behavior | image source/alt/path expansion requires separate probes |

## 7. Clean-room implementation requirements

1. Represent inline constructs as structured spans/nodes that include delimiter/metadata positions even when those positions are visually hidden.
2. Do not mutate canonical Markdown when expanding or collapsing inline metadata; expansion is view state.
3. Reveal inline metadata only for the active inline construct or a local selection that intersects it. Suppress expansion for broad document/paragraph selections.
4. Style revealed delimiters as secondary metadata while preserving the visual formatting of content.
5. Treat heading markers, list markers, quote markers, table structure, and code fences as block structure in hybrid mode, not editable literal text.
6. Implement source-position mapping with at least three position classes:
   - ordinary text positions;
   - inline metadata/delimiter positions;
   - block-marker structural positions.
7. For simple inline ranges, preserve one-to-one source-offset movement including delimiters.
8. For block-marker positions, implement explicit clamping rules in the source→hybrid direction.
9. Decide whether to replicate Typora’s asymmetric hybrid→source block-start behavior or choose a more intuitive identity mapping. Strict compatibility requires the asymmetry; safer UX may intentionally diverge.
10. Decide whether to replicate selection collapse on mode switch or preserve selections. Strict compatibility observations indicate collapse to the right/end boundary; user-friendly design may preserve selection instead.
11. If compatibility is chosen, do not preserve selection direction/anchor through mode switches; tested behavior collapses both forward and backward selections to the right/end boundary.
12. Maintain separate block-focus state from inline expansion state.

## 8. Open unknowns

| ID | Unknown | Why it matters | Recommended probe |
|---|---|---|---|
| R05U-01 | exact expansion rule for selections that partially overlap nested inline constructs | affects nested bold/italic/link behavior | nested fixture matrix with selection start/end positions |
| R05U-02 | mouse-click boundary behavior before/after expansion reflow | clicking hidden delimiter positions may be ambiguous | high-resolution click probes at pixel boundaries |
| R05U-03 | image source/alt expansion behavior | images are important inline/block objects | controlled local image fixture |
| R05U-04 | inline math expansion and editing behavior | math has custom static logic | enable inline math and probe click/caret/selection |
| R05U-05 | footnote/reference-link expansion | reference-style links use more complex metadata | controlled reference-link and footnote fixture |
| R05U-06 | multi-block selection collapse/mapping | current selection result is single-line only | select across paragraph/list/table boundaries then switch modes |
| R05U-07 | table cell caret mapping to table source offsets | needed for table/source roundtrip | probe row/column positions and pipe offsets |
| R05U-08 | code-block caret mapping to fence/content offsets | needed for source mode fidelity | probe first/last code line, info string, closing fence |
| R05U-09 | whether block-start H→S asymmetry is intentional or a boundary defect | affects compatibility decision | repeat with headings levels 1–6, lists, quotes, empty blocks |
| R05U-10 | exact screen-reader/accessibility exposure of generated metadata | needed for accessibility implementation | compare visual state and AX tree systematically |

## 9. Verdict for R05

R05 is sufficiently complete to guide the P0 caret/selection architecture:

- inline metadata must exist in the position model even when hidden;
- expansion is view state tied to active/local inline context;
- block structural markers require separate mapping/clamping rules;
- selection does not round-trip across modes in the tested baseline.

Not yet sufficient for full compatibility:

- nested inline constructs;
- images/math/footnotes;
- tables/code-block internals;
- multi-block selections;
- mouse-boundary behavior.

Recommended next step: continue with **R06 undo/redo consistency** if following the original critical path, or perform a short targeted follow-up on `R05U-06` to `R05U-08` if caret accuracy is considered higher risk than undo behavior.
