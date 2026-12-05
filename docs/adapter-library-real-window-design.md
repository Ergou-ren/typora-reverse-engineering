# Adapter-library extraction and isolated real-window executable design (phase236)

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Status: design freeze only. No production integration, activation, app seam, accessibility/observer/AT claim, or controlled detection matrix is added. `productionCallSites=0`.

## 1. Adapter-library extraction boundary

### Reusable adapter-library-shaped API

The following parts of `VerticalSliceAdapter` are suitable for extraction into a reusable internal adapter module after review:

- ownership of one Rust `CoreDocument` instance per adapter instance;
- projection epoch monotonic advancement after canonical mutation;
- immutable snapshot value objects carrying identity, epoch, projected text, canonical length/hash;
- explicit typed errors for closed/stale/unknown/non-literal/composition-unsupported states;
- fail-closed lifecycle close exactly once;
- literal insertion/deletion intent entry points once their input contract is generalized;
- structured diagnostics that expose canonical hash/length, snapshot identity/epoch, input intent, and lifecycle state.

### Prototype-only pieces

These must remain prototype-only for now:

- insertion always at canonical end and delete-last-character convenience behavior;
- monospaced single-view rendering diagnostics;
- omission of undo;
- treating every non-literal input as unsupported rather than routing structured intents;
- probe-scenario construction and assertion wiring;
- direct use of `shadowProjectedText` without a frozen projection snapshot schema;
- simple canonical hash diagnostics (useful for review, not a public identity contract).

### Extraction conclusion

Do **not** extract a reusable module yet. The adapter shape is directionally correct, but its API is still slice-specific because input position/selection semantics and projection snapshot schema are not frozen. The next implementation step should first introduce an adapter API boundary file inside the isolated target or internal module with explicit input-intent and snapshot types. No future app integration seam may reference it.

## 2. Isolated real-window executable design

### Scope

Build a separate debug-only executable scenario/window that demonstrates:

- real `NSWindow` lifecycle;
- real event loop and keyboard input delivery;
- custom surface redraw after adapter/core mutation;
- deterministic close/teardown ordering;
- structured diagnostics capture to a probe/log destination.

It remains an isolated executable prototype, not a production editor and not a document architecture replacement.

### Runtime path

1. App/debug entry creates one `VerticalSliceWindowController`.
2. Window controller creates one adapter instance and one surface view instance.
3. Surface acquires initial immutable projection snapshot and renders it.
4. Real keyboard key-down events are translated only into literal insertion/deletion intents.
5. Adapter applies literal intent to Rust canonical document, advances epoch, and returns a new snapshot.
6. Surface redraws from the new snapshot and appends structured diagnostics.
7. Window close invokes surface shutdown, then adapter close exactly once; post-close input/snapshot acquisition fails closed.

### Keyboard/input contract

- Printable ordinary literal characters may insert at the current slice-defined insertion location.
- Backspace/delete may use the narrow literal-delete behavior only while selection mapping is undefined.
- Newline, tab, control keys, paste, drag/drop, dictation, marked text, IME composition, and structural editing fail closed or are ignored with explicit diagnostics.
- No accidental partial IME commit is allowed. Since the first surface is a custom `NSView` rather than a full `NSTextInputClient` implementation, composition is unsupported by design.

### Rendering lifecycle

- Rendering consumes immutable snapshots only.
- Redraw is triggered by new snapshot acquisition, never by direct canonical mutation in the view.
- Rendered range diagnostics may initially be whole-text `0..utf16Length`; this is acceptable for architecture-channel validation but not final damage behavior.

### Close/teardown ordering

1. disable further keyboard/input handling;
2. invalidate surface snapshot state;
3. close adapter exactly once;
4. emit final lifecycle diagnostic;
5. close window.

Unknown close ordering or post-close use must hard-fail in diagnostics.

## 3. Selection mapping decision

Selection mapping service skeleton should **not** block the first real-window executable. The first slice may use caret/insertion diagnostics only, with selection explicitly unsupported. Rationale: introducing canonical↔visual selection mapping before the real event loop exists would combine two independent risks. The real-window slice must state `selection=unsupported` or `caret-diagnostic-only` in structured output.

Immediately after the real-window channel is validated, the next slice should freeze and implement a selection mapping service skeleton. Until then, range selection, deletion across ranges, and restoration semantics are outside scope.

## 4. Acceptance criteria

- A real window appears in the isolated executable/debug scenario.
- Initial projected text comes from Rust canonical document through adapter snapshot.
- Typing a printable literal character through the real keyboard path changes canonical bytes and triggers redraw from a new epoch snapshot.
- Backspace/delete behavior is limited to the explicitly documented narrow literal-delete path.
- Pressing newline/tab or attempting unsupported input emits explicit fail-closed/unsupported diagnostics and does not mutate canonical bytes.
- IME/marked text is unsupported and cannot partially commit.
- Snapshot identity/epoch, canonical length/hash, input intent, rendered range, and close lifecycle appear in structured diagnostics.
- Window close tears down adapter exactly once; post-close input or snapshot acquisition fails closed.
- Selection is diagnostic-only/unsupported, with no fake range correctness.
- `productionCallSites=0`; production behavior unchanged.

## 5. Failure modes

Hard-fail or explicit diagnostic failure is required for closed adapter use, stale/unknown snapshot validation, non-literal input, composition/marked text, structural input, teardown re-entry, post-close input, and any ambiguity about input ownership. Silent mutation or silent fallback is not acceptable.

## 6. Remaining blockers after this design

- adapter input intent lacks position-aware contract;
- projection snapshot schema is still diagnostic rather than frozen API;
- selection mapping service is absent;
- real keyboard/window lifecycle is designed but not implemented;
- undo executable lane remains omitted;
- IME integration is intentionally absent;
- no multi-document/multi-window lifecycle exists;
- no production integration seam may be created yet.

## Phase237 implementation note

The isolated real-window skeleton is implemented in `VerticalSlicePrototype.swift` and exercised by the debug custom probe. It uses append-at-end narrow literal editing only, not position-aware editing. Machine-readable diagnostics distinguish `event-loop-keydown` from `direct-test-method`, record unsupported non-literal input, and are captured in the deterministic custom-probe log. The adapter remains a thin prototype seam and does not implement protocol-v1 lease lifecycle semantics.

## Phase238 correction and mapping skeleton

Review correction applied: probe input is honest `direct-keydown-invocation`, not evidence of AppKit event-loop dispatch. Provenance is emitted once at the outer invocation path; inner helpers only emit neutral intent/mapping diagnostics. External close now performs deterministic teardown. Phase238 adds `VerticalSliceInputIntent` (`insertLiteral`/`deleteBackward`/`deleteForward`/`unsupported`) and `VerticalSliceCaretMapper` with typed failures for non-scalar boundary, hidden-syntax boundary, outside projection, and unsupported selection. Narrow caret cases use real visual UTF16→visual UTF8→canonical UTF8 mapping; range selection remains unsupported/fail-closed. This remains a thin prototype seam, not protocol-v1 lease lifecycle. Caret-after-edit values are diagnostic-only rather than correctness proof, and caret-dependent expanded projection is not represented because mapping currently uses `caretUTF8Offset:nil`.


## Phase239 dispatch evidence

`NSApp.sendEvent` is now proven in the isolated probe: first responder is the surface, the surface receives keyDown, provenance is `appkit-sendEvent`, and typed failure is none. `NSApp.postEvent` plus runloop drain is machine-recorded as not delivered in this probe environment (`typedFailure=not-delivered`), so it is not claimed as successful. Direct keyDown remains a separate comparison channel (`direct-keydown-invocation`).
