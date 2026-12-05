# Review: IME composition hardening phase 10 (`73b59a0`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`73b59a0`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/73b59a06de57d0e634963b9f4593d253325cfc3c) — harden IME composition commit handling

## Scope

Determine and fix the reviewer-reproduced IME commit duplication (`[[]`, `- - `, `# # `, `> > `), distinguishing CDP harness artifacts from product/browser-integration composition handling. In scope: bracket/list/heading/quote commits, inline retokenization, Chinese composition, table-cell composition, caret behavior, undo, and repeat stress.

## Validation performed

- Reviewer-run `npm run test:ime-composition`: 40/40 pass.
- `npm test`: 11 files, 144/144 tests passed.
- `npm run lint`: exit 0; existing warnings only.
- `npm run build`: exit 0.
- Checked-in evidence contains 7/7 instrumented cases, 5/5 caret/undo cases, 22/22 stress cases, and 5/5 plain-contenteditable controls passing.
- Reviewer inspection of event logs confirms normal CDP composition cases include `compositionstart`, `insertCompositionText` input events, and `compositionend`; final sources are not duplicated.

## Positive observations

- The harness root cause is convincingly addressed: `readSourceText()` no longer switches hybrid → source → hybrid while composition is active, removing the measurement path that could turn a later commit into ordinary typing.
- The probe is genuinely useful evidence: it records DOM composition/input events, ProseMirror transactions, plain-contenteditable controls, stress repetitions, caret follow-up typing, and undo behavior.
- The plain control supports the development session's Chromium interpretation: stable active compositions do commit correctly through CDP `Input.insertText`.
- The product-side canonical snapshot/repair approach is directionally reasonable as a protective invariant against silent duplication or partial composition replacement.
- Coverage is much stronger than the original editing-feel IME assertions: repeated clean/nonclean cases, forward/reverse ordering, caret continuation, table structure, and undo are all behaviorally asserted.

## Findings

### 1. P2 — the silent-drop fallback path appears under-proven and may leave composition suppression active

The product fallback in `handleTextInput` handles a pending `compositionSnapshot` when a non-composition `insertText` arrives. However, the normal instrumented cases all show a real `compositionend`; they do not prove this fallback path executes. If the fallback truly happens without a compositionend, the code clears `compositionSnapshot` but does not call `setCompositionActive(false)`. Since `compositionActive` suppresses retokenization, a silent-drop path could leave later Markdown typing permanently suppressed until another composition lifecycle occurs.

This needs either a deterministic reproduction/assertion or a small defensive fix: clear composition-active state whenever the pending snapshot is consumed as a commit. The current evidence does not demonstrate that edge.

### 2. P3 — composition cancellation/replacement-range semantics remain untested

The implementation derives expected canonical source as `before + committed + after` from the composition-start selection. That is reasonable for ordinary collapsed composition, but cancellation with empty `compositionend.data`, explicit replacement ranges, reconversion, and selection-changing IME interactions are not covered. The development session correctly disclosed advanced replacement-range/reconversion risk; cancellation should also be explicitly probed before this is treated as complete IME semantics.

### 3. P3 — browser/desktop validation remains environment-sensitive

The dedicated IME probe is strong, but full editing-feel and Electron desktop remain expensive/flaky in this reviewer environment. This review does not independently claim a full editing-feel 421/421 run or desktop PASS unless separately completed; it relies primarily on the dedicated probe plus unit/static validation.

## Recommended follow-up ordering

1. Add a deterministic silent-drop fallback test or simplify/remove unreachable fallback logic; at minimum clear composition-active state when consuming the pending snapshot.
2. Probe composition cancellation and explicit replacement-range behavior before expanding IME claims.
3. Keep the dedicated IME probe as a required Markdown-editor gate; it is more valuable than broad flaky harness retries.
4. Continue phase 11 scanner fidelity separately; IME follow-up can be folded into the next Markdown correctness phase if confirmed.

## Overall assessment

`73b59a0` is a substantial improvement and convincingly fixes the reviewer-visible duplication in ordinary CDP composition flows. The harness measurement artifact is real and correctly removed, and the dedicated probe passes independently. The remaining concern is narrow but important: the silent-drop repair path is not yet evidence-backed and may leave composition suppression active. Subject to that follow-up, phase 10 should be accepted as a successful ordinary-path IME hardening step.
