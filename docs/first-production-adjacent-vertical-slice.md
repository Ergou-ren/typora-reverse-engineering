# First production-adjacent vertical slice design

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Status: design freeze only. The slice is production-adjacent because it exercises the real architecture channel, not because it is integrated into production. It must not connect to the existing production editor path, must not activate user-facing behavior, and must preserve `productionCallSites=0`.

## 1. Selected slice

**Rust canonical document + real Swift adapter object + custom AppKit surface rendering/input skeleton in an isolated executable prototype window.**

This is the smallest slice with real architectural value because it crosses all critical ownership boundaries end to end:

1. canonical bytes are owned by Rust;
2. Swift adapter owns boundary lifecycle, leases, epochs, and typed failures;
3. AppKit surface consumes immutable projection snapshots and sends input intents back through the adapter;
4. no existing production editor path is involved.

## 2. Inputs and outputs

### Inputs

- initial canonical Markdown text supplied to the isolated prototype;
- user keyboard input limited to ordinary literal insertion/deletion in the first slice;
- explicit selection/caret changes in the AppKit surface;
- lifecycle events: open, close, teardown.

### Outputs

- immutable projection snapshot rendered by the custom AppKit surface;
- canonical document state visible through a diagnostic readout;
- typed adapter errors for stale/unknown/conflicting lifecycle operations;
- selection/caret representation after canonical↔visual mapping;
- diagnostic undo correlation information only where already representable.

## 3. Ownership boundaries frozen for the slice

- Rust core owns canonical bytes and inverse edit data.
- Swift adapter object owns projection epochs, snapshot/input/intent leases, callback lifecycle, and teardown ordering.
- AppKit surface owns view state, layout/rendering, selection UI, executable undo registration, and NSTextInputClient interaction.
- Surface must render only from adapter snapshots and must not mutate Rust canonical bytes directly.
- Adapter must not hold or manipulate TextKit storage/layout/container internals.
- Rust core must not know about AppKit objects, windows, run loops, or undo closures.

## 4. Executable prototype vs controlled fixture

### Executable prototype behavior

The first slice may execute, in its isolated target/window:

- load canonical Markdown into Rust core;
- acquire immutable projection snapshots through the adapter;
- render basic projected text in a custom AppKit surface;
- send ordinary literal insertion/deletion intents through the adapter;
- invalidate stale input/snapshot state on projection epoch changes;
- close/teardown adapter and surface deterministically.

### Still controlled fixture or diagnostic-only

- undo metadata correlation/schema rows;
- hidden syntax/projection edge cases beyond the minimal snapshot projection;
- IME composition behavior beyond fail-closed cancellation plumbing;
- narrow damage optimization;
- multi-window/multi-document behavior;
- accessibility/observer evidence.

## 5. Failure modes

The slice must fail closed for:

- unknown or stale snapshot/input/intent lease;
- input submitted against an old projection epoch;
- double consume/release;
- input conflict while a mutation or invalidation is pending;
- teardown or closed adapter use;
- selection restoration that is unrepresentable;
- ownership ambiguity or unknown transaction identity.

Failure must be surfaced as typed errors or explicit hard-fail diagnostics. Silent fallback is not acceptable where ownership or lifecycle is ambiguous.

## 6. Acceptance criteria

- The isolated executable prototype can open without touching the existing production editor path.
- Initial canonical Markdown is rendered through Rust projection snapshots, not direct text-buffer parsing.
- Ordinary literal insertion/deletion round-trips through AppKit input → adapter intent → Rust canonical edit → new projection snapshot → surface render.
- Projection epoch increments invalidate stale input/snapshot leases.
- Close/teardown releases adapter lifecycle exactly once and post-close operations fail closed.
- Selection/caret behavior is explicit for the narrow editable projection used by the slice.
- Undo metadata remains diagnostic-only; executable undo registration remains surface-owned if included.
- No production integration, activation, or routing exists.
- `productionCallSites=0`; production behavior unchanged.

## 7. Why this slice first

A narrower Rust-only or document-only test would repeat existing controlled evidence without proving the real architecture channel. A broader full-editor migration would mix rendering, input, undo, IME, hidden syntax, accessibility, persistence, and window lifecycle before ownership boundaries are executable. This slice proves the critical channel while remaining reversible and isolated.

## 8. Explicit non-goals

The first slice does not attempt complete Markdown editing parity, structural replacement execution, table UI, mixed tree planning, reference links/images, entities/autolinks/math/footnotes/HTML, accessibility support, observer-closure proof, production undo correctness, or activation. It validates architecture plumbing only.

## Phase235 implementation status

The isolated executable skeleton is implemented in `platform/macos-spike/Sources/macos-spike/VerticalSlicePrototype.swift` and exercised only inside the debug `--custom-ui-probe` isolated probe. Target/module boundary is frozen: the surface and adapter shapes live in the prototype executable, not a reusable production library and not any future app integration seam. The executable path loads Rust canonical Markdown, acquires adapter-owned projection snapshots, renders projected text in a custom `NSView`, sends ordinary literal insertion/deletion intents through the adapter, emits structured diagnostics, detects stale snapshots after epoch advance, fails closed for composition input, and closes teardown exactly once. Undo is explicitly omitted. Non-literal input and IME composition are unsupported/fail-closed rather than partially committed. `productionCallSites=0`.
