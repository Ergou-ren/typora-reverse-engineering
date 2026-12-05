# Production migration blueprint v1

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Status: design freeze for migration planning only. This blueprint does not authorize production integration, activation, accessibility support, observer-closure claims, or structural replacement execution. `productionCallSites` remains 0.

## 1. Controlled assets: reuse vs rewrite

### Reusable as architecture evidence or implementation material

- Rust canonical document/core editing model: canonical Markdown byte ownership, UTF-8 offsets, inverse edit transactions, shadow segmentation/construct envelopes, and projection state machine are reusable in substance.
- Adapter boundary contracts: snapshot/input/intent lease concepts, projection epochs, typed failure categories, fail-closed input cancellation, deterministic teardown ordering, and ownership vocabulary are reusable as design contracts.
- Controlled surface lessons: selection mapping must canonicalize through projection; hidden syntax ownership is token/model-owned, not text-storage-owned; typing coalescing is a narrow typing-run concern; structural edits must not be coalesced into typing groups; undo inverse data belongs to the Rust transaction stream while executable undo closures belong to the surface.
- Controlled probes and corpus: useful as regression references, but not as production proof.

### Must be rewritten or replaced for production-adjacent implementation

- The controlled probe facade, debug-only probe APIs, fixture seam calls, and ad hoc event-log correlation are not production interfaces.
- `CustomTextKitInputSurface` probe behavior is a proof-of-channel spike, not the production surface. Its storage/layout/container internals cannot become hidden adapter dependencies.
- Manual callback registration/fixture-driven invalidation must become adapter-owned lifecycle machinery with explicit object identity and teardown ordering.
- Undo metadata and schema rows remain diagnostics. They must not become a second undo truth or drive `NSUndoManager` registration.
- Existing Web prototype behavior may inform UX/spec cases, but must not constrain native ownership boundaries.

## 2. Real ownership map

| Concern | Owner | Must not own / forbidden direction |
|---|---|---|
| Canonical Markdown bytes | Rust core | AppKit text storage must not independently rewrite canonical bytes |
| Canonical inverse transactions | Rust core transaction stream | Surface undo metadata must not replace inverse ownership |
| Projection construction and token ownership | Rust core / shared model layer | AppKit attributes are derived display state, not syntax truth |
| Projection epochs and lease invalidation | Swift adapter object | Surface must not silently reuse stale snapshots/input intents |
| Input intent interpretation | Swift adapter + Rust core contract | Raw key/IME events must not bypass adapter boundary |
| IME pending composition lifecycle | AppKit surface owns UI interaction; adapter owns boundary decision | Adapter/core must never auto-commit a cancelled pending composition |
| Undo executable registration | AppKit surface/`NSUndoManager` | Schema metadata is diagnostic-only; Rust inverse alone is not executable UI truth |
| Undo grouping/coalescing policy | Surface undo controller, constrained by adapter-owned transaction metadata | Typing coalescing must not absorb structural intent |
| Selection restoration semantics | Surface selection controller using canonical↔visual mapping | Layout/rendering must not redefine canonical selection truth |
| Layout and rendering | AppKit/TextKit surface | Must not mutate canonical bytes or token ownership |
| Hidden syntax visibility | Model/projection policy surfaced through adapter | Text storage attributes must not own hidden syntax semantics |
| Canonical serialization/persistence | Rust core document owner | UI serialization/pasteboard representations are derived copies |
| Document/window lifecycle | Native document coordinator | Surface instances must not own cross-document state |

## 3. Migration order

1. **Canonical document spine**: instantiate Rust canonical document behind a real Swift adapter object. Input is canonical bytes plus document identity; output is projection snapshots and typed failures.
2. **Adapter object boundary**: replace fixture leases with adapter-owned snapshot/input/intent lease lifecycle. Epoch propagation and teardown are mandatory from the first executable slice.
3. **Projection snapshot rendering**: AppKit surface renders from immutable adapter snapshots. No direct mutable access to Rust canonical bytes.
4. **Input pipeline skeleton**: keyboard/paste/delete/input-method boundary enters adapter intents. Fail closed on stale epochs, conflicting pending input, teardown, or unknown leases.
5. **Selection mapping**: implement canonical↔visual mapping as an explicit surface service. Preserve caret/range/direction where representable; clamp or caret-fallback only through explicit restoration logic.
6. **Undo execution lane**: surface owns `NSUndoManager` registration; Rust inverse data is correlated but not a second authority. Structural edits remain separate from typing coalescing.
7. **Hidden syntax/projection interactions**: integrate hidden-syntax projection only after base rendering/input/selection channel is stable.
8. **Layout/rendering damage optimization**: migrate narrow damage calculations only after semantic correctness is observable. Never trade correctness for invalidation cleverness.
9. **Canonical serialization/persistence**: save/load through Rust canonical ownership, with atomic file writes outside this slice or in a later document slice.
10. **IME composition integration**: connect real NSTextInputClient behavior only with explicit cancellation semantics. Pending IME must never auto-commit across projection epochs.
11. **Multi-window/multi-document lifecycle**: split after single-document channel is stable; do not globalize mutable adapter state.

## 4. Production migration gates

A migration step may advance only when all applicable gates pass:

- Ownership gate: every mutation/event/release path has exactly one owner and no unowned fallback path.
- Epoch gate: stale snapshot/input/intent leases fail closed; no silent reuse.
- Input gate: pending IME cancellation is explicit; no auto-commit on cancellation or epoch transition.
- Undo gate: executable registration ownership is surface-local, inverse ownership is core-local, and diagnostic correlation cannot mutate either authority.
- Projection gate: rendering consumes immutable snapshots; no direct canonical mutation from display state.
- Failure gate: unknown identity, ambiguous ownership, or unrepresentable restoration is a hard failure.
- Rollback gate: each slice can be disabled or abandoned without changing existing production behavior.

## 5. Rollback and feature-flag/seam strategy

- Use a compile-time and runtime-disabled native adapter seam initially; no production editor routing.
- Each vertical slice is a separate executable target or isolated scene/window, not a replacement for the existing editor path.
- Rollback means removing the isolated slice target or keeping its feature flag off. There is no requirement to roll back shared core APIs if they remain additive and unused by production.
- Feature flags must default off and must not alter production behavior when off.
- Adapter seams must expose typed errors rather than booleans where failure affects ownership or lifecycle.

## 6. Multi-window/multi-document split

Later lifecycle work should split into:

- document identity/canonical store lifecycle;
- per-window surface/view state;
- shared immutable projection snapshot distribution;
- per-document adapter and undo lifecycle;
- window activation/focus/input routing;
- teardown ordering across document, adapter, surface, and callbacks.

No singleton mutable document state is acceptable for multi-window use.

## 7. Explicit non-goals

This blueprint does not solve accessibility observer closure, real assistive-technology receipt, OS-level AppKit async/cache behavior, production atomicity, full Markdown parity, table UI, reference links/images, entities/autolinks/math/footnotes/HTML, or mixed tree planning. It must not be read as production readiness or activation approval.

## Phase235 target/module boundary note

The first executable skeleton remains inside the isolated prototype executable target. `VerticalSliceAdapter` is adapter-library-shaped but is not yet extracted as a reusable library; no future app integration seam or production editor path references it. Extraction can happen only after the isolated executable channel has been reviewed.
