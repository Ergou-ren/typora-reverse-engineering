# Typora R06 — undo/redo consistency rules

Date: 2026-12-01  
Target: Typora macOS 1.14.16 (build 7791)  
Method: REA-led controlled keyboard probes with explicit no-undo controls, plus bounded static evidence.

Clean-room boundary: this document records behavior needed for independent implementation. It does not copy Typora implementation or proprietary assets.

## 1. Why this report corrects R03

R03 established that simple undo/redo behavior needed more work, but some early R03 cases did not fully control two confounds:

1. hybrid edits can be lost if mode switching happens before synchronization;
2. caret position after a mode switch is not always document end.

R06 therefore uses no-undo control cases and explicitly forces the caret to document end before each insertion. Early uncontrolled outputs are excluded. **The undo rules in this report supersede the simpler R03 interpretation.**

## 2. Evidence artifacts

- Probe runner: `experiments/run_r06_undo_redo.py`
- Machine-readable results: `evidence/r06-undo-redo-results.json`
- Static evidence index: `docs/r06-static-evidence-index.md`
- Shared harness: `experiments/typora_harness.py`

## 3. Executive conclusions

1. **Hybrid mode behaves like the global document undo surface.** After returning to hybrid, undo removes prior edits in reverse chronological order across both hybrid-originated and source-originated edits. Evidence: `R06RT-05` to `R06RT-10`.
2. **Source mode does not expose pre-entry hybrid edits through undo.** In controlled cases, undo inside source mode removed edits made in source mode, but did not remove the hybrid edit made before entering source mode, even when pressed again. Evidence: `R06RT-11` to `R06RT-13`.
3. **Undo continuity is therefore asymmetric:** source→hybrid edits are undoable after returning to hybrid; hybrid→source edits are not undoable while still inside source mode. Evidence: `R06RT-07`, `R06RT-10`, `R06RT-13`.
4. **Redo works within the same editing surface in both modes.** Hybrid redo and source redo both restored the tested insertion. Redo did not cross a mode switch when undo was performed before switching. Evidence: `R06RT-14` to `R06RT-17`.
5. **If a source edit is undone after returning to hybrid, redo in hybrid can restore it.** Redo follows the surface/global history where undo happened, not merely the originating edit surface. Evidence: `R06RT-18`.
6. **Adjacent simple typed insertions were grouped as one undo unit in both modes** in the controlled `x` then `y` sequence, despite delays/caret movement used by the probe. Exact grouping rules remain unknown. Evidence: `R06RT-01` to `R06RT-04`, `R06U-01`.
7. **Saving does not destroy hybrid undo history.** A save between two hybrid edits still allowed undoing the pre-save edit after undoing the post-save edit. Evidence: `R06RT-19` to `R06RT-20`.
8. **Mode switching alone does not create an undo step.** After a hybrid→source→hybrid round trip with no additional edit, undo removed the preceding text insertion. Evidence: `R06RT-21`.

## 4. Controlled behavior matrix

All cases start from `abc`; `x`, `y`, `z` are single-character insertions at document end. H = hybrid, S = source. “saved” means Cmd+S was used after the first H edit to eliminate synchronization loss as a confound.

| ID | Sequence | Final saved text | Interpretation | Confidence |
|---|---|---|---|---|
| R06RT-01 | H type `x`, H type `y`, no undo | `abcxy` | control: both insertions reached document | high |
| R06RT-02 | same, undo once | `abc` | adjacent simple insertions grouped into one undo unit in this probe | high for observation, not general rule |
| R06RT-03 | same, undo twice | `abc` | second undo no-op after grouped insertion removed | medium |
| R06RT-04 | S type `x`, S type `y`, no undo / undo once / undo twice | `abcxy` / `abc` / `abc` | same grouping observation in source mode | high for observation |
| R06RT-05 | S type `y`, exit H, H type `x`, no undo | `abcyx` | control for cross-mode ordering | high |
| R06RT-06 | same, undo once in H | `abcy` | newest hybrid edit `x` undone first | high |
| R06RT-07 | same, undo twice in H | `abc` | earlier source edit `y` undone second; undo crosses S→H after return | high |
| R06RT-08 | S type `y`, exit H, no further edit | `abcy` | control | high |
| R06RT-09 | same, undo once in H | `abc` | source-originated edit is undoable from H | high |
| R06RT-10 | saved H `x`, enter S type `y`, exit H, undo once / twice | `abcx` / `abc` | after returning to H, undo order is LIFO across modes | high |
| R06RT-11 | saved H `x`, enter S type `y`, undo once inside S | `abcx` | source-mode undo removes source edit `y` | high |
| R06RT-12 | same, undo twice inside S | `abcx` | second undo does not remove pre-entry H edit | high |
| R06RT-13 | H `x`, enter S, undo once or twice inside S without any S edit | `abcx` | pre-entry H edit is not exposed to source-mode undo | high |
| R06RT-14 | H `x`, undo in H, redo in H | `abcx` | same-surface hybrid redo works | high |
| R06RT-15 | S `y`, undo in S, redo in S | `abcy` | same-surface source redo works | high |
| R06RT-16 | H `x`, undo in H, enter S, redo | `abc` | redo does not cross H→S in tested sequence | high |
| R06RT-17 | S `y`, undo in S, exit H, redo | `abc` | redo does not cross S→H in tested sequence | high |
| R06RT-18 | S `y`, exit H, undo in H, redo in H | `abcy` | redo works when undo/redo both occur in H, even for source-originated edit | high |
| R06RT-19 | H `x`, save, H `y`, undo once | `abcx` | post-save insertion undone first | high |
| R06RT-20 | same, undo twice | `abc` | hybrid undo crosses the save point | high |
| R06RT-21 | H `x`, H→S→H without editing, undo once | `abc` | mode switches alone do not consume/create undo steps | high |
| R06RT-22 | H `x`, undo, H `z`, redo | `abcz` | new edit clears redo availability for `x` | high |

## 5. Static architecture evidence

| ID | Static fact | Meaning for behavior model |
|---|---|---|
| R06ST-01 | entering source mode clears CodeMirror local history | source undo cannot be explained as continuous CodeMirror history across modes |
| R06ST-02 | central editor operations use command objects with separate undo/redo arrays | hybrid undo is document-model-level, not merely text-input undo |
| R06ST-03 | some undo operations store cursor positions | caret restoration is part of undo design, though not fully tested here |
| R06ST-04 | rendering/brush operations can register selection/document undo state | hybrid undo may include structural re-rendering operations, not only raw typing |
| R06ST-05 | some subsystems append associated operations to the last registered undo command | operation coalescing exists, at least in some subsystems |
| R06ST-06 | source history can be serialized/restored in document/window restoration paths | restoration behavior exists but should not be confused with ordinary mode switching |

## 6. Clean-room implementation requirements

1. Maintain a **document-level undo stack** in the canonical editor core, independent of the hybrid visual editor and source text editor.
2. Treat hybrid mode as the surface that exposes the global document undo stack.
3. Treat source mode as a local text-editor surface with its own undo scope. Do not automatically expose pre-entry hybrid edits to source-mode undo if strict compatibility is desired.
4. When returning to hybrid, source-mode edits must be represented as document-level undo operations so they participate in global LIFO ordering.
5. Mode switching itself must not create an undoable operation.
6. Saving must not clear document-level undo history.
7. Redo should be surface-scoped in compatibility mode: undo in one mode, switch mode, redo does not cross. Same-surface redo works in both modes.
8. A new edit must clear the redo branch.
9. Implement explicit typing-coalescing rules. Typora appears to group adjacent simple insertions, but exact timing/movement boundaries need more evidence before copying behavior.
10. Undo operations should store caret/selection restoration metadata, but exact restoration behavior requires further probes.

## 7. Open unknowns

| ID | Unknown | Why it matters | Next probe |
|---|---|---|---|
| R06U-01 | exact typing coalescing timeout and boundary rules | affects every text editor implementation | vary delay, caret movement, punctuation, IME, paste |
| R06U-02 | caret/selection restoration after undo/redo | required for polished editing | insertion/deletion at known positions, then compare caret after undo |
| R06U-03 | structural operations: headings, lists, tables, images | typing-only evidence is insufficient | operation matrix by block type |
| R06U-04 | multi-block and multi-line undo grouping | determines document transaction granularity | insert paragraphs/lists/table rows in controlled sequences |
| R06U-05 | interaction between save, native document change count, and undo ownership | needed for close/save lifecycle | combine R06 with R07 dirty-state probes |
| R06U-06 | large-document busy mode undo behavior | performance architecture | repeat simple matrix in large file |
| R06U-07 | exact behavior after source-local history is exhausted | current evidence shows no fallthrough, but more sequences needed | multiple alternating edit bursts and mode switches |

## 8. Verdict

R06 is sufficient for P0 architecture:

- use a document-level undo model;
- make hybrid mode the global undo surface;
- scope source-mode undo locally while source mode is active;
- register source edits into the document undo stack when returning to hybrid;
- do not treat save or mode switching as undo barriers in hybrid mode.

Full bug-for-bug compatibility still needs typing-grouping, caret-restoration, and structural-operation matrices.
