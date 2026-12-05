# Explicit-shadow activation readiness audit

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Status: **no-go for production activation**. This document is a decision gate, not an implementation plan to execute immediately. It consolidates the explicit-shadow migration evidence through phase73 and identifies the precise blockers that must be resolved before any user-visible projection changes.

## Scope boundary

In scope:

- narrow direct inline constructs: emphasis/strong, inline code, direct links;
- document-aware explicit-shadow scanner/resolver migration;
- softbreak and narrow quote/list container continuation segmentation;
- ABI v3 segmented ownership records;
- selection-union deletion and native UndoManager packaging evidence.

Out of scope for this gate and still prohibited in the next implementation slice:

- reference links/images;
- entities/autolinks/inline math/footnotes/HTML;
- table UI/widgets;
- replacing the full parser or production projection.

## Machine evidence index

| Area | Committed evidence | Current claim supported |
|---|---|---|
| Legacy effective projection parity | `evidence/inline-effective-projection-report.md`, `experiments/check_inline_effective.sh` | Simple explicit-inline fixtures retain legacy projection parity; differences are classified rather than assumed correct. |
| Explicit resolver oracle matrix | `evidence/inline-shadow-resolver-report.md`, `experiments/check_inline_shadow_resolver.sh` | Narrow strong/emphasis/code delimiter resolution, nesting, Unicode P+S flanking, and edge cases have executable evidence. |
| Document-aware shadow comparator | `evidence/inline-document-shadow-report.md`, `experiments/check_inline_document_shadow.sh` | Document-level canonical/visual offsets are consistent for the narrow shadow grammar. |
| Unified direct-link/delimiter token stream | `evidence/inline-unified-link-report.md`, `experiments/check_inline_unified_link.sh` | Brackets/parens/backslashes/code/delimiters enter one source-order token stream; cross-link delimiter rows are explicitly classified. |
| Softbreak segmentation | `evidence/inline-softbreak-report.md`, `experiments/check_inline_softbreak.sh` | Paragraph continuation lines can form logical inline input while interior newline bytes remain explicit source-covering roles. |
| Container segmentation | `evidence/inline-container-report.md`, `experiments/check_inline_container.sh` | Quote/list continuation markers can be excluded from logical inline text and emitted separately as structural marker holes. |
| Segmented ownership model | `evidence/inline-segmented-ownership-report.md`, `experiments/check_inline_segmented_ownership.sh` | Disjoint canonical ranges, memberships, holes, and line-ending bytes can be represented and inverse-restored in harness form. |
| ABI v3 serialization | `evidence/inline-abi-v3-report.md`, `experiments/check_inline_abi_v3.sh` | Additive fixed-size flattened records roundtrip without changing ABI v2 layouts or production zero sidecar behavior. |
| Unified shadow FFI snapshot | `evidence/inline-unified-ffi-report.md`, `experiments/check_inline_unified_ffi.sh` | Spans, construct envelopes, and segmented ranges are consistent for the same caret state as parallel arrays. |
| Selection-union FFI | `evidence/inline-selection-union-report.md`, `experiments/check_inline_selection_union.sh` | Visual-range input maps to disjoint canonical union plus memberships with invalid/crossing/capacity error contracts. |
| AppKit conversion/deletion | `evidence/appkit-selection-union-matrix.md` | UTF-8/UTF-16 conversion, Unicode/CRLF rows, descending deletion, and reverse inverse restoration work in adapter harness form. |
| UndoManager packaging | `evidence/appkit-segmented-undo-matrix.md` | A segmented deletion plus pre/post canonical-backed selection snapshots can be packaged as one native undo operation with byte-exact undo/redo in probe rows. |
| Decision/history record | `docs/rust-inline-tokenizer-decision.md` | Per-phase contracts and boundaries are documented, including shadow-only status. |

These checks prove harness correctness in the narrow matrix. They do **not** prove production readiness.

## Hard blockers

### P1 — container structural semantics after logical-content deletion is unresolved

Machine evidence currently shows that full logical-content deletion in:

```markdown
> **a
> b**
```

produces:

```markdown
> > 
```

This is byte-exactly undoable, but it is not necessarily the correct user-visible Markdown edit. Deleting the interior softbreak while preserving both continuation markers changes the structural meaning of the quote continuation: the second marker now appears on the same logical line region rather than marking a following line. The phase68 rule “exact full visible logical-content selection owns hidden delimiters and interior softbreak bytes; container markers are structural holes and are preserved” must therefore be treated as **provisional harness semantics only**, not a settled product rule.

Activation is blocked until a structural-edit decision is implemented or explicitly accepted as a documented deviation with user-visible UX evidence.

Candidate repair routes, none implemented in this phase:

1. **Block-aware structural edit**: deletion operates on inline content plus owning block/container structure, so continuation lines are rewritten or merged as a block edit rather than independent canonical byte ranges.
2. **Preserve the newline**: retain the interior softbreak byte even when deleting logical content, preserving line structure but possibly leaving an empty continuation line.
3. **Delete or rewrite continuation markers**: include some marker bytes in the structural edit or normalize markers after deletion, while avoiding accidental ownership of unrelated structural bytes.
4. **Documented intentional deviation**: accept the current byte-level result as a deliberate non-Typora behavior, but only after the rendered result, subsequent editing behavior, and user expectations are explicitly evaluated.

No route is currently selected. A no-go remains until the route is chosen and machine/probe evidence covers undo/redo and subsequent parse behavior.

### P1 — exact-range gesture/mode provenance is undefined

The shadow FFI interprets an exact full visible logical-content range as construct-content ownership. That differs from a literal visible selection: a user may select exactly the visible characters without intending to own hidden delimiters. Activation needs a product contract explaining which gesture, mode, or selection expansion rule chooses each interpretation. Without it, deletion can surprise users by deleting hidden syntax that was not visibly selected.

### P1 — production surface rendering and shadow visual coordinates are not unified

The shadow harness projects hidden delimiters and logical container text differently from the current production custom surface. Adapter tests can convert coordinates and restore canonical bytes, but container rows do not prove correct user-visible rendering, hit-testing, caret placement, selection geometry, accessibility output, or damage projection under the shadow projection. Activating selection logic before rendering parity would produce inconsistent visual and editing behavior.

### P1 — full CommonMark resolver oracle coverage is insufficient

The explicit resolver is a narrow migration implementation, not a complete CommonMark emphasis/link resolver. Current evidence covers useful adversarial cases but not the full delimiter-run algorithm, all link precedence interactions, or a reference implementation corpus. Activation requires either substantially broader oracle parity or an explicit list of intentional divergences with user-visible acceptance.

### P2 — unified snapshot is parallel arrays, not an atomic snapshot object

ABI v3 exposes spans, envelopes, segmented ranges, and selection results as parallel count/write arrays. Swift consistency checks prove compatible rows in harness use, but there is no snapshot handle/version/generation guaranteeing all arrays came from one immutable caret-state snapshot. Concurrent edit/reprojection activation could race or mix generations unless an atomic snapshot contract is introduced.

### P2 — UndoManager coverage is deletion-only

Phase73 packages segmented deletion and ordered inverse restoration. It does not cover replacement, paste, drag-and-drop, multi-step composition, or structural rewrites. Typing coalescing and existing menu/responder behavior remain unregressed, but activation needs the same canonical-backed selection/inverse packaging contract for every mutation path that can touch hidden ownership.

### P2 — selection restoration fallback is only partially characterized

Canonical-backed anchor/active/direction restoration is proven in narrow probe rows. Fallback behavior exists, but the matrix does not yet cover all cases where hidden delimiters disappear, constructs split/merge, container structure changes, or canonical endpoints no longer have representable visual positions. Activation needs explicit fallback assertions for these cases.

### P2 — link/direct-inline grammar remains intentionally narrow

Reference links/images and broader inline constructs are out of scope, but even within the direct-link slice the activation contract must state unresolved precedence differences and unsupported syntax behavior. This is not necessarily a hard blocker for a narrow vertical slice if the projection fails closed and does not corrupt source, but it cannot be silently treated as complete Markdown support.

## Readiness matrix by subsystem

| Subsystem | Harness readiness | Production activation readiness | Blocking issue |
|---|---:|---:|---|
| Narrow delimiter lexer/resolver | High for matrix | Medium | Full CommonMark oracle gaps; precedence/divergence contract incomplete. |
| Direct-link unified token stream | Medium | Low-medium | Narrow oracle; cross-boundary cases classified but not exhaustive. |
| Softbreak segmentation | Medium-high in paragraphs | Medium | Interaction with containers is blocked by P1 structural semantics. |
| Quote/list container segmentation | Medium as byte model | **No-go** | Structural deletion semantics unresolved; residual `> > ` demonstrates semantic hazard. |
| Ownership segmentation model | High as representation | Medium | Model can represent disjoint ranges, but product ownership semantics are unsettled. |
| ABI v3 serialization | High as additive harness | Medium | Parallel arrays lack atomic generation/snapshot handle. |
| Selection-union FFI | High for narrow matrix | Low-medium | Gesture provenance and fail-closed UX need activation contract. |
| AppKit coordinate conversion | Medium-high | Medium | Scalar-boundary conversion proven, but surface projection mismatch remains. |
| UndoManager inverse packaging | Medium for deletion | Low-medium | Replacement/paste/structural operations uncovered; deletion semantics P1. |
| Accessibility/selection geometry | Existing production coverage only | Low | No equivalent shadow-projection activation matrix. |
| IME/document lifecycle | Existing production coverage stable | Medium | Must be rerun after projection switch; no evidence under shadow activation. |

## Minimum activation vertical slice

A first activation candidate should be deliberately smaller than the full shadow grammar:

1. Root-level paragraphs only; no quote/list container continuation.
2. Strong/emphasis/inline code only; direct links remain inert or shadow-only until link ownership UX is separately gated.
3. No softbreak-crossing construct activation unless newline deletion semantics are explicitly tested.
4. Exact full-content hidden-delimiter ownership enabled only after gesture/mode provenance is defined.
5. Atomic snapshot/versioned FFI state.
6. UndoManager inverse packaging for deletion, replacement, paste, and typing-boundary interactions.
7. Full custom-surface probe matrix for caret, selection geometry, accessibility text/ranges, visual damage, IME, lifecycle, copy/paste, and undo/redo under the activated projection.
8. Fail-closed parser behavior for unsupported constructs, preserving canonical bytes and never partial-editing hidden ownership.

### Go/no-go checklist in user-visible risk order

| Priority | Check | Current status |
|---:|---|---|
| 1 | Container structural edit semantics selected and proven | **No-go — hard blocker** |
| 2 | Exact-range gesture/mode provenance contract selected | **No-go — hard blocker** |
| 3 | Shadow projection renders and hit-tests identically to the coordinates used by selection/edit logic | **No-go — hard blocker** |
| 4 | Canonical source byte preservation under every edit/undo/redo path | Harness pass; activation unproven |
| 5 | Full narrow vertical-slice custom probe pass | Not run because activation not implemented |
| 6 | Accessibility visual text and UTF-16 ranges match activated projection | Not proven |
| 7 | IME marked text/cancellation/middle-commit behavior stable under activation | Production pass only |
| 8 | Undo/redo replacement/paste/deletion/coalescing complete | Deletion only |
| 9 | Atomic snapshot/version consistency across FFI arrays | Missing |
| 10 | Broad reference oracle or documented divergence list | Incomplete |
| 11 | Unsupported syntax fail-closed behavior explicit | Partially documented, not activation-proven |
| 12 | Performance/memory impact acceptable for document-scale input | Not measured as activation gate |

## Recommended next stage

Phase75 should choose and prototype the **container structural deletion decision** in shadow form only. It should compare the candidate routes against byte-exact inverse, subsequent parse state, visible result, and selection restoration. The output should be a narrow implementation or explicit rejection of routes, not production activation.

## Phase75 update — container structural deletion prototype

The P1 container deletion semantics now have a provisional shadow prototype decision: **block-aware structural edit**. The executable route matrix is `evidence/inline-structural-deletion-report.md`. It shows that the old byte-level deviation preserves bytes inverse-exactly but can change quote depth (`> **a\n> b**` residual `> > ` parses as deeper quote structure), while block-aware deletion collapses the narrow full-content fixtures to one empty structural container item with the original depth.

This reduces but does not remove the activation blocker. The prototype is narrow and fail-closed: it requires the construct to span the deepest container leaf payload and does not yet cover partial selections, trailing sibling content, mixed nested containers, replacement/paste, or production rendering/undo integration. Activation remains no-go until those semantics are implemented and probed in the real shadow surface path.

## Phase76 update — structural deletion integration evidence

The block-aware route is now integrated into the selection-union/UndoManager shadow probe through additive flattened FFI kind 7 records. Exact full logical-content deletion in narrow quote/list matrix rows produces structurally coherent residuals and byte-exact undo/redo. Partial selections and trailing sibling content fail closed with `-6`; mixed nested quote/list continuation fixtures currently fail even earlier with no construct (`0`).

This is integration evidence, not activation. The structural planner remains narrow, mixed nested containers are unsupported, and replacement/paste plus real user-visible rendering remain unresolved.

## Phase77 update — structural deletion generalization remains constrained

The generalization gate confirms that byte-range expansion is not a safe strategy for mixed nested containers or multi-paragraph payload. A newly documented hazard is cross-line partial ownership: diagnostic deletion can merge source lines while remaining byte-inverse correct. Activation remains no-go unless partial structural intersections fail closed and any trailing-sibling extension passes an exact-boundary oracle.

## Phase78 update — cross-line partial guard and trailing boundary oracle

Cross-line partial ownership now fails closed with `CrossesContainerStructure` / FFI `-6` when it intersects line-ending or marker structure outside exact full construct-content selection. Trailing-sibling exact full single-line deletion has executable boundary evidence across quote/list/root/Unicode/CRLF. These are safety improvements, but activation remains no-go due to unresolved gesture provenance, rendering mismatch, replacement/paste coverage, mixed containers, atomic snapshots, and CommonMark oracle gaps.

## Phase79 update — replacement/paste transaction evidence

Replacement now has shadow UndoManager evidence: descending disjoint deletion, insertion at the lowest deleted canonical offset, reverse inverse ordering, and canonical-backed selection snapshots are packaged as one native operation. Paste is only a replacement-with-clipboard-bytes harness. Activation remains no-go because real pasteboard/input paths, replacement selection provenance, mixed containers, atomic snapshots, rendering parity, and broader resolver oracle coverage remain unresolved; `-6` also needs a finer error taxonomy before production use.

## Phase80 update — selection restoration/fallback matrix

Dedicated shadow evidence now distinguishes exact-representable restoration, nearby canonical boundary fallback, and legal collapsed fallback. Forward/backward selection direction and redo post-selection restoration are machine-asserted across deletion, replacement, paste-flavored replacement, idle, and expanded rows. Earlier `0,0,none` restoration values are fixture artifacts where no selection was assigned, not product evidence. Activation remains blocked by exact-selection gesture provenance, rendering mismatch, replacement/paste input integration, mixed containers, atomic snapshots, and resolver oracle gaps.

## Phase81 update — detailed error taxonomy

Shadow-only v2 APIs now distinguish invalid visual range, capacity, hidden ownership, non-exact structural intersection, non-spanning planner input, unsupported/no construct, mixed nested containers, and reserved stale snapshot/version. Legacy `-2/-4/-5/-6` behavior remains frozen. This reduces the `-6` ambiguity for future harnesses but does not activate production paths; parallel arrays remain non-atomic and no snapshot handle/version exists.

## Phase82 update — snapshot lease prototype

Shadow-only snapshot leases now prototype atomic revision/caret-state consistency and stale `-110` invalidation across delete, replace, paste-flavored replacement, undo, and redo mutations. This is evidence toward atomic snapshot design only. Activation remains blocked because the lease is a raw borrowing FFI contract rather than a production-safe resource abstraction, real surface rendering/provenance/paste integration is unresolved, mixed containers lack tree planning, and resolver/rendering oracle gaps remain.

## Phase83 update — rendering parity audit

Rendering parity audit confirms activation remains no-go. Plain Unicode baseline agrees, but container-crossing hidden syntax has a real production/shadow mismatch: shadow hides delimiters while the custom surface/accessibility still render and expose them. Expanded textual equality can be a false positive harness artifact. Activation requires semantic span-attribution parity plus geometry/hit-testing/accessibility gates, not merely equal projected bytes.

## Phase84 update — gesture/mode provenance decision

The provenance hard blocker is narrower but not resolved. Shadow harness labels now distinguish mouse drag, keyboard shift, accessibility selection, paste operation flavor, and programmatic probe input. Provisional decision: source-dependent behavior; literal visible semantics remains default, while exact construct-content semantics requires explicit structural intent or a future explicit mode. Activation requires this provenance/intent metadata to be part of the selection-union/planner input contract and wired through real input paths, not only probes.

## Phase85 update — provenance/intent FFI

The provenance blocker is further narrowed: shadow-only FFI can now represent literal-visible versus explicit-structural intent and fails closed for default/unknown intent. Activation still requires real input paths to pass trustworthy provenance/intent and a product decision for explicit structural mode; production behavior remains unchanged.

## Phase86 update — resolver oracle gap

Activation remains blocked by resolver correctness gaps: partial strong close `**foo*` incorrectly resolves as emphasis and intraword underscore rows incorrectly form emphasis/strong. Rule-of-three nested rows and Unicode/astral rows have positive evidence; crossing rows need spec interpretation. Minimum activation coverage is now machine-indexed in `evidence/resolver-oracle-gap-matrix.md`.

## Phase87 update — resolver false positives corrected

The phase86 partial-run and intraword underscore findings are corrected: both are CommonMark-correct residual/outer-pair behavior, now locked by regression tests and oracle evidence. Remaining resolver activation gaps are crossing-row spec interpretation and broader oracle coverage, not those two rows.

## Phase88 update — crossing delimiter interpretation

Representative crossing-input rows are no longer activation blockers: micromark 4.0.3/CommonMark 0.31.2 reference outputs are nested emphasis trees, and the resolver emits exact matching byte ranges. Priority-role plus sidecar can represent these because overlaps are nested memberships with uniquely owned delimiter bytes. Remaining resolver risk is untested broader delimiter-algorithm/pathological coverage, which must be fail-closed or documented until oracle coverage expands.

## Phase89 update — pasteboard/IME replacement integration audit

Real pasteboard paste and non-composition `insertText` currently use ordinary visual-range replacement, while IME commit uses a direct single replacement transaction. These paths have pre/post selection snapshots and undo grouping, but they do not thread selection provenance, literal/explicit structural intent, or the explicit shadow replacement transaction. IME cancel is a safe no-mutation path.

Minimum activation gate: real pasteboard paste and input-method commit must thread operation flavor plus selection provenance into one explicit replacement transaction. Literal-visible semantics remains the default; explicit structural intent is required for hidden delimiter ownership. Missing provenance, intent, or coherent snapshots must fail closed into ordinary byte replacement rather than infer structural intent. Evidence matrix: `evidence/input-integration-audit-matrix.md`.

## Phase90 update — real-input metadata wiring shadow slice

Pasteboard paste, keyboard command-V paste, non-composition `insertText`, IME commit, and IME cancel now emit machine-visible operation flavor/provenance metadata and run shadow planner evaluation in parallel. Production editing semantics are unchanged: paste/insertText still use ordinary visual replacement, IME commit still uses its direct single replacement transaction, and IME cancel remains mutation-free.

Branch evidence: ordinary paste and insertText rows choose conservative `ordinary-literal`; explicit structural evaluation remains rejected (`-107`/`-108`) for these real-input rows; default/unknown intent remains `-108`; IME composition's collapsed virtual range fails closed. Keyboard command-V provenance is observable, but it is input-source metadata only and never grants structural intent.

Remaining hard blocker: real input still does not execute through the explicit segmented replacement transaction, and there is no trustworthy structural-intent signal. Hidden delimiter ownership must remain unavailable until an explicit mode/action exists.

## Phase91 update — explicit structural mode/action design gate

Recommended explicit structural intent representation is a one-shot selection lease rather than a persistent structural editing mode. The lease is armed only by an explicit user action on a non-collapsed selection, is bound to the exact selection and document transaction state, invalidates on selection movement or document mutation/undo/redo, and is consumed at most once. Unknown entry points, collapsed selections, repeat consumption, paste flavor, IME input, and input provenance all fail closed or remain non-structural.

Activation gate recommendation: keyboard one-shot entry plus accessibility action are minimum required; programmatic API is harness-only; context menu and command palette are discoverability follow-ups; persistent mode is rejected for the minimum slice due latent-state risk. Machine evidence: `evidence/structural-intent-design-matrix.md`.

## Phase92 update — intent lease-to-planner FFI shadow integration

Additive shadow-only FFI now defines an opaque one-shot `CoreShadowIntentLease`. Lease acquisition requires explicit entry metadata (`keyboard-one-shot`, `accessibility-action`, `context-menu`, `command-palette`, or harness-only `programmatic-api`); ordinary selection provenance cannot itself create or upgrade to structural intent. The lease binds document identity, document revision, caret state, and exact visual range. Consume APIs connect it to structural planner and selection-union evaluation, are single-use, return `-111` after consumption, and return `-112` for stale/mismatched leases.

Machine evidence covers collapsed/unknown arm rejection, selection movement mismatch, document edit/undo/redo invalidation, repeat consume, keyboard/accessibility equivalence, capacity behavior, and legacy FFI compatibility. Snapshot leases and intent leases are independent handles: snapshot leases borrow query state while intent leases store validation identity/revision only; neither owns the document. Production behavior remains unchanged. Evidence matrix: `evidence/structural-intent-lease-ffi-matrix.md`.

## Phase93 update — entry acquisition shadow wiring

Probe entry wiring now covers keyboard command-option-S and an accessibility-entry method. Both acquire real opaque FFI intent leases and consume them through the structural planner exactly once; repeat consume returns `-111`. Collapsed selections and ordinary mouse/keyboard movement/paste/IME input do not acquire leases. Accessibility evidence is harness-entry only, not a real OS accessibility user gesture; real accessibility automation remains an evidence gap. Production editing is unchanged.

## Phase94 update — accessibility real action gate

`NSAccessibilityCustomAction` exposure is feasible and its handler can acquire/consume a real FFI lease, but direct handler invocation is not assistive-technology invocation evidence. No public API was found to synthesize the user/AT action in automation, so real accessibility user-path verification remains a hard evidence blocker; manual or AT-driven verification is required before activation.

## Phase95 update — crossline rendering mismatch diagnosis

The crossline hidden delimiter mismatch is rooted in legacy production inline construct discovery/projection emission, not in the custom surface renderer or accessibility inheritance. Legacy projection emits zero strong roles for quote/list container continuations and leaves delimiters visible; explicit-shadow groups supported same-chain continuations, discovers the construct, and emits hidden/expanded strong roles. The surface faithfully renders the legacy projection it consumes, and accessibility inherits that storage.

Minimum correct fix is a coordinated activation-time switch of production visual text, attribution, selection geometry, hit-testing, accessibility, and canonical/visual mapping to the explicit-shadow projection model for supported same-kind container continuation groups (or an exactly equivalent backport). Renderer-only or accessibility-only fixes are insufficient. Nested-list rows currently emit no construct in either model and remain coverage exclusions. Evidence matrix: `evidence/rendering-mismatch-diagnosis-matrix.md`.

## Phase96 update — projection consumption switch preflight

Projection switching must be a single projectionEpoch commit covering visual text storage, attribution, canonical/visual mapping, canonical-backed selection remapping, hit-testing/caret geometry invalidation, accessibility text/range invalidation, IME/paste boundary handling, and snapshot/intent lease invalidation. Layout/glyph metrics may recompute lazily afterward; the other state cannot be partially switched.

Dry-run evidence shows current snapshot leases cover document revision/caret but not projection model epoch: the same snapshot remains valid while legacy versus explicit-shadow outputs differ. Therefore a model epoch or explicit lease invalidation is required before any activation. Minimum slice candidates are root inline constructs plus supported contiguous same-kind quote/list groups (LF/CRLF/Unicode; nested quote baseline). Nested-list no-construct rows and mixed/multi-paragraph/lazy container shapes remain exclusions. Evidence matrix: `evidence/projection-switch-preflight-matrix.md`.

## Phase97 update — projection model epoch lease contract

Shadow snapshot and intent leases now include a projection model epoch in addition to document revision, caret state, and exact visual range where applicable. Advancing the epoch without a document edit makes old snapshot queries stale `-110` and old intent leases invalid `-112`; newly acquired leases are valid. Document edit/undo/redo continue to invalidate through revision changes. This is shadow-only coherence infrastructure: production projection/editing behavior and legacy parallel-array APIs are unchanged. Evidence matrix: `evidence/projection-epoch-lease-matrix.md`.

## Phase98 update — atomic projectionEpoch commit simulation

The shadow-only simulation models a projection switch as preparation plus one epoch commit. A supported commit exposes exactly two observer states (legacy before, coherent explicit-shadow after), invalidates hit-testing/geometry/accessibility/mapping at the epoch boundary, remaps canonical-backed selection into the after projection, and makes old snapshot/intent leases stale while new leases validate. Cancel and injected failure never advance the epoch and expose only the before state. Nested-list unsupported input fails closed before the boundary. Evidence matrix: `evidence/atomic-projection-switch-simulation-matrix.md`.

## Phase99 update — production-input integration boundary preflight

Projection epoch activation must not allow an in-flight IME composition to cross the boundary. Pending composition is canceled before activation or activation fails closed; already committed IME input is a finalized canonical transaction. Paste and typing must finalize before the boundary, and undo grouping/typing coalescing must break there. Undo/redo canonical inverse transactions may still execute after the boundary, but selection restoration must remap through the active projection and fail closed if unsafe. Evidence matrix: `evidence/input-projection-boundary-matrix.md`.

## Phase100 update — activation design freeze / no-go gate

The first activation slice is frozen as root inline constructs plus supported contiguous same-kind quote/list continuation groups (LF/CRLF/Unicode and nested quote baseline). Nested-list no-construct rows, mixed/multi-paragraph/lazy containers, pathological resolver shapes, reference links/images, entities/autolinks/math/footnotes/HTML, and table UI remain exclusions.

The implementation order is frozen as: projection epoch controller, canonical/visual selection remap, atomic storage/attribution/accessibility commit, input boundary controller, explicit replacement transaction plumbing, disabled production explicit-shadow consumption, verification gate, then narrow enablement. Rollback is another atomic projection epoch transaction back to legacy projection, never byte undo or a partial renderer patch.

Decision remains **NO-GO** because production rendering parity, real explicit input transaction plumbing, and trustworthy real AT/user accessibility evidence are missing. Full checklist: `evidence/activation-design-freeze-checklist.md`.

## Phase101 update — runtime projection controller skeleton

A no-behavior-change runtime projection controller skeleton now exposes current model/epoch and commit validation/rejection APIs. Legacy remains the only active production model. Explicit-shadow targets can validate syntactically but commit execution fails closed `-115`; unsupported models reject `-113` and same-model no-op requests `-114`. Rejected commits leave model/epoch and snapshot leases unchanged, while document edits still invalidate leases through revision. This is not activation and does not implement storage/attribution/accessibility switching. Evidence matrix: `evidence/projection-controller-contract-matrix.md`.

## Phase102 update — canonical/visual mapping primitive

Shadow-only insertion-position mapping primitives now define canonical→visual, visual→canonical, and canonical selection remap behavior. Hidden delimiter interior boundaries fail `-116` while hidden; ambiguous reverse mappings fail `-117`; selection remap succeeds only when both endpoints exact. Expanded delimiter positions are visible and may map exactly. Mapping results are epoch-scoped and must be discarded if projection epoch changes before consumption. Evidence matrix: `evidence/shadow-mapping-remap-matrix.md`.

## Phase103 update — atomic transaction bundle dry-run

The controller-facing dry-run bundle now validates complete visual storage, attribution spans, canonical/visual caret mapping, accessibility equality, epoch increment, lease invalidation, geometry/accessibility invalidation, and construct support as one all-or-nothing input. Supported rows can prepare valid bundles, but execution remains unimplemented and controller commit stays fail-closed `-115`. Missing attribution, bad mapping, selection remap failure, accessibility mismatch, and nested-list no-construct rows reject without partial commit. Byte mapping remains distinct from macOS UTF-16/grapheme adapter correctness. Evidence matrix: `evidence/atomic-transaction-bundle-matrix.md`.

## Phase104 update — UTF-16/grapheme adapter correctness

The adapter contract is canonical UTF-8 insertion positions → exact shadow visual UTF-8 positions → AppKit UTF-16 indexes, with reverse conversion defined in the opposite direction. Only grapheme-cluster boundaries are legal; UTF-8/scalar/UTF-16 surrogate and CRLF cluster interiors fail closed. Hidden idle reverse mappings can still fail `-117` because delimiter collapse makes canonical ownership ambiguous. Accessibility selected ranges and line APIs use AppKit UTF-16 indexing, but real AT evidence remains missing. Evidence matrix: `evidence/utf16-grapheme-adapter-matrix.md`.

## Phase105 update — input boundary controller skeleton

A runtime input boundary state machine now distinguishes `idle-ready`, `blocked-pending-composition`, `requires-typing-flush`, and `blocked-unsafe-selection`. Pending IME composition blocks projection epoch validation unless canceled first and is never auto-committed. Finalized IME/paste input is ready; open typing coalescing must break; unsafe selection remap blocks. Validation may then pass syntactically, but cross-model commit still fails closed `-115` and production input/editing/undo behavior is unchanged. Evidence matrix: `evidence/input-boundary-controller-matrix.md`.

## Phase106 update — explicit replacement transaction plumbing skeleton

Paste, insertText, and IME commit now construct parallel explicit replacement transaction objects containing flavor/provenance, visual range, literal/structural statuses, lease state, input-boundary state, validation, and execution mode. Real paste falls back to literal ordinary execution; collapsed/untrusted input fails closed; IME cancel has no transaction. A valid structural lease can only be `structural-ready-unimplemented`, while stale leases and unsafe boundaries reject. Paste flavor never implies structural intent and production execution remains ordinary. Evidence matrix: `evidence/explicit-replacement-plumbing-matrix.md`.

## Phase107 update — rendering implementation preflight

The current rendering pipeline mutates legacy visual storage and attribution inside `applyNarrowVisual`, restores canonical selection afterward, updates layout height, and serves accessibility from current storage on demand. Measurement shows storage damage is only partly observable, attribution/layout invalidation lacks explicit hook events, and caret geometry/hit-testing invalidation hooks are missing. Atomic activation must prepare the full bundle, flush input, remap canonical selection, replace storage+attribution, switch mapping/epoch, and invalidate geometry/hit-testing/accessibility before observers run. Evidence matrix: `evidence/rendering-implementation-preflight-matrix.md`.

## Phase108 update — observability hooks instrumentation

Rendering pipeline instrumentation now emits explicit probe-visible events for storage mutation begin/complete, attribution application, visual text update, caret geometry invalidation, hit-testing invalidation, accessibility invalidation, selection restore, layout invalidation request, and layout update. Initial render is explicitly represented. These events measure legacy pipeline ordering but do not yet prove atomic epoch boundaries because real epoch callbacks, transaction-scoped observer suppression, geometry/version tokens, and accessibility post-commit evidence are still missing. Evidence matrix: `evidence/observability-hooks-matrix.md`.

## Phase109 update — epoch observer/version tokens

Rendering observability events now carry `model;epoch;rev;render` tokens. A render sequence shares one token; document edits change revision/render generation while projection epoch remains unchanged; rejected cross-model commits leave tokens unchanged. These tokens support future observer suppression/version comparison but do not themselves implement atomic commit. Evidence matrix: `evidence/epoch-token-matrix.md`.

## Phase110 update — observer suppression dry-run

The suppression dry-run defines commit begin blocking, prepare/validate deferral, and coherent release semantics. Simulated success exposes before then complete after token; reject/cancel/failure release the unchanged before token; no mixed token or partial event family is visible. Real AppKit observer suppression remains an evidence gap requiring explicit gating/version checks. Evidence matrix: `evidence/observer-suppression-matrix.md`.

## Phase111 update — atomic execution feasibility decision

Decision is conditional GO for disabled-by-default infrastructure only, and NO-GO for real cross-model projection commit or activation. A production-adjacent transition coordinator may prepare/validate bundles, input-boundary state, observer tokens, and rollback metadata behind a disabled compile-time/debug boundary, and may spike observer version gating. It must not switch projection/storage/attribution/accessibility/editing/input. Real AppKit observer suppression is unproven; versioned deferred observer reads require a narrow feasibility spike before commit implementation. Full decision matrix: `evidence/atomic-execution-feasibility-decision.md`.

## Phase112 update — disabled transition coordinator and observer version-gate probe

A DEBUG-only `ProjectionTransitionCoordinator` skeleton now models prepare/validate outcomes, observer token metadata, input-boundary readiness, and rollback metadata while remaining `enabled=false` with zero production call sites. A real `NSTextStorage` delegate probe shows callbacks can use version checks to defer processing, but callbacks still fire and suppression is not proven; layout/accessibility observer coverage remains unknown. No projection/storage/attribution/accessibility/editing/input behavior changes. Evidence matrix: `evidence/transition-coordinator-version-gate-matrix.md`.

## Phase113 update — layout/accessibility version-gating feasibility

`NSLayoutManager` completion callbacks are observable and can defer work by version token, but callback suppression is not proven. Synchronous layout and accessibility reads cannot truly defer; they require versioned pre-commit snapshots or post-commit-only access to avoid partial responses. Accessibility custom actions can be filtered by version, but real AT/user invocation remains unproven. Atomic execution therefore requires blocking external entry before mutation or serving coherent pre-commit snapshots, then invalidating and releasing after commit. Evidence matrix: `evidence/layout-accessibility-gating-matrix.md`.

## Phase114 update — pre-commit coherent snapshot provider prototype

A DEBUG-only versioned snapshot provider can capture accessibility value/selection/line ranges and layout height before mutation, serve that immutable before snapshot during preparation even after direct storage changes, and release either a complete after snapshot on success or the unchanged before snapshot on reject/failure. This prevents partial reads only for provider-mediated callers; real AppKit callers that bypass the provider and storage/layout callbacks remain integration constraints. Evidence matrix: `evidence/precommit-snapshot-matrix.md`.

## Phase115 update — atomic execution go/no-go re-evaluation

Re-evaluation decision: conditional GO for a disabled isolated-instance real commit execution spike, but continued NO-GO for production integration or activation. The spike must use a DEBUG-created isolated surface/document, control or exclude all observers/readers, execute only real storage/attribution mutation inside that instance, and roll back by destroying the instance/reverting code. Provider-mediated snapshots prevent partial reads only for mediated callers; bypass callers remain a production hard risk. Full decision matrix: `evidence/atomic-execution-reevaluation-decision.md`.

## Phase116 update — isolated-instance real commit execution spike

A DEBUG-only spike created a separate isolated surface/document and executed a real storage/attribution transition. The unavoidable storage/layout callbacks fired, but provider-mediated reads during mutation returned the coherent pre-commit snapshot; reject/failure paths had no partial commit and released the unchanged before snapshot. Production call sites remain 0 and rollback is destruction of the isolated instance. This does not prove global observer suppression, real AT support, or production rendering parity. Evidence matrix: `evidence/isolated-real-commit-matrix.md`.

## Phase117 update — post-commit validation and notification coverage

Post-commit isolated validation shows success transitions coherent across visual storage, attribution runs, accessibility value/selection/line ranges, layout height/geometry, caret/hit-testing, and version token transition for LF, CRLF, and Unicode rows. Storage/layout callbacks are observable, and custom invalidation hooks cover caret geometry, hit-testing, accessibility, and layout. Remaining notification gaps are real accessibility posting, caret notification verification, and platform-native hit-testing invalidation coverage. This remains isolated-instance evidence only; production integration/activation remains no-go. Evidence matrix: `evidence/post-commit-validation-matrix.md`.

## Phase118 update — explicit accessibility/caret notification feasibility

An isolated DEBUG probe can invoke `NSAccessibility.post` for `.valueChanged` and `.focusedUIElementChanged` after a successful transition, in post-commit order with the post-commit token; reject/failure paths send no misleading notifications. This only proves posting feasibility/order, not real AT receipt or user-visible accessibility correctness. Hit-testing remains synchronously layout-derived, so custom invalidation is internally sufficient and no higher-level platform hit-testing notification is currently identified. Evidence matrix: `evidence/accessibility-caret-notification-matrix.md`.

## Phase119 update — production integration gate architecture freeze

Production integration gate frozen: every accessibility/layout read, callback, notification, input path, undo/IME/paste boundary, document lifecycle path, and rollback path must be mediated, blocked, versioned, or documented unsafe before a production-disabled execution spike. Isolated spike evidence does not cover visible surface lifecycle, real focus/selection, real input clients, undo manager behavior, external accessibility clients, or the production layout/display loop. Release builds must have no activation path or behavior change. Checklist: `evidence/production-integration-gate-checklist.md`.

## Phase120 update — production path inventory audit

Machine-readable inventory now classifies 18 real custom-surface paths by caller, synchronous behavior, versioning/mediation feasibility, transition risk, and required mitigation. Current documented-unsafe paths include synchronous accessibility reads, caret geometry, hit testing, and undo/redo selection restoration. Unknown/minimum-probe paths include layout usedRect/glyph queries, focus/first-responder interleaving, real AT custom action behavior, and document lifecycle serialization. No integration implementation was added. Evidence matrix: `evidence/production-path-inventory-matrix.md`.

## Phase121 update — focus/layout/document lifecycle minimum probes

Controlled DEBUG probes narrowed unknowns: focus assignment can remain stable across a local isolated mutation, but real user focus churn is unproven; synchronous layout reads reflect current storage and require precommit snapshots or blocking; document open/save/load did not change revision/epoch in the no-edit probe but still requires serialization against any future transition. Real close/revert menu flow remains unproven. Evidence matrix: `evidence/focus-layout-lifecycle-matrix.md`.

## Phase122 update — production-shaped harness go/no-go decision

Decision: conditional GO for a DEBUG-only production-shaped real-window harness, with continued NO-GO for production integration or activation. The harness must create its own document/window/surface, control or fail-closed input/focus/undo/accessibility/display-loop/document-lifecycle variables, keep production call sites at 0, and roll back by closing/removing the harness and reverting code. Harness success must not be represented as global observer suppression, real AT support, production rendering parity, or production readiness. Decision matrix: `evidence/production-shaped-harness-decision.md`.

## Phase123 update — production-shaped harness no-transition baseline

A DEBUG-only production-shaped harness can create/show/close an independent real-window `MarkdownDocument`/surface and run the display/layout loop without executing any projection transition. Baseline evidence covers inventory count, focus control, clean IME/typing/undo state, accessibility API reads, layout height, stable revision/epoch/token, and unchanged production fixture state. Real AT/user receipt and uncontrolled input remain evidence gaps. Evidence matrix: `evidence/production-shaped-baseline-matrix.md`.

## Phase124 update — production-shaped controlled-input baseline

Controlled-input baseline in the DEBUG-only harness verifies typing coalescing/boundary break, paste flavor/provenance observability, IME block/cancel/commit behavior, and undo/redo canonical restoration without any projection transition. Evidence remains controlled-harness-only; real user input timing, real IME clients, bypass callers, and AT/user behavior remain gaps. Matrix: `evidence/controlled-input-baseline-matrix.md`.

## Phase125 update — caller mediation decision

Conditional GO for a DEBUG-only caller-mediation spike inside the production-shaped harness; production integration/activation remains NO-GO. Accessibility/layout/hit/input/undo paths can be prototyped through provider wrappers, facades, explicit gates, and versioned precommit snapshots. Document lifecycle and display-loop behavior need further platform spikes. Any family whose bypass callers cannot be closed remains activation-blocking. Decision matrix: `evidence/caller-mediation-decision-matrix.md`.

## Phase126 update — caller-mediation skeleton prototype

DEBUG-only provider/facade skeleton shows mediated accessibility/layout/hit reads can return coherent before/release snapshots with no partial reads or misleading notifications across success/reject/failure. Direct internal layout/hit callers remain bypass risks; external direct layout access, document lifecycle, display loop, and real AT remain hard gaps. Matrix: `evidence/caller-mediation-skeleton-matrix.md`.

## Phase127 update — internal layout/hit bypass closure

Harness mediation-path inventory now reports zero internal direct layout/hit bypasses; direct layout access is restricted to the privileged pre-transition snapshot capture path. External direct layout access, document lifecycle, display loop, real AT, and inventory completeness remain hard activation gates. Matrix: `evidence/bypass-closure-matrix.md`.

## Phase128 update — inventory completeness gate

Machine gate now aggregates all 18 production paths and returns BLOCK whenever any unknown, documented unsafe, residual bypass, blocked-required, or mediated-partially row lacks explicit fail-closed exclusion. Current verdict is BLOCK with external/residual risks still present. Matrix: `evidence/inventory-completeness-gate-matrix.md`.

## Phase129 update — semantic inventory gate refinement

Inventory gate now has layered verdicts: harnessReady=true, productionDisabledReady=false, activationReady=false. Controlled input rows are acceptable as harness evidence rather than blanket blockers, while uncontrolled accessibility/focus/callback/document/display/notification paths remain production-disabled blockers and all activation requirements remain open. Matrix: `evidence/semantic-inventory-gate-matrix.md`.

## Phase130 update — AX synchronous-read narrowing

axMediation matrix proves API-controlled AX reads return complete before/after with no partial/stale mixed; productionDisabledBlocking narrows by accessibilityValue/accessibilitySelectedTextRange/accessibilityRangeForLine/accessibilityCustomActions. Real AT remains activation-blocking.

## Phase131 update — focus/callback narrowing

Controlled harness evidence now treats focus serialization and storage/layout callback processing deferral as closed for production-disabled gating: mediated processing sees coherent state, while callback firing remains unavoidable and suppression is not claimed. Remaining productionDisabledBlocking rows are document lifecycle, display invalidation, and accessibility notifications. Matrix: `evidence/focus-callback-narrowing-matrix.md`.

## Phase132 update — document lifecycle narrowing

Open/save/revert/close are now classified serialize-or-block in the controlled harness, with coherent revision/epoch/canonical bytes across success/reject/failure. Real menu/user lifecycle flow remains an evidence gap. Remaining productionDisabledBlocking rows are display invalidation and accessibility notifications. Matrix: `evidence/document-lifecycle-narrowing-matrix.md`.

## Phase133 update — display invalidation narrowing

Display invalidation is now classified post-commit-only in the controlled harness for LF/Unicode success/reject/failure rows, with no misleading redraw on failure. Accessibility notifications remain the only productionDisabledBlocking row. Matrix: `evidence/display-invalidation-narrowing-matrix.md`.

## Phase134 update — accessibility notification narrowing

Notification ordering is post-commit-only with token consistency and no reject/failure posts in the controlled harness. This closes the final productionDisabledBlocking row for controlled harness readiness only; real AT receipt and activation remain blocked. Matrix: `evidence/notification-narrowing-matrix.md`.

## Phase135 update — production-disabled final gate

Final gate decision: conditional GO for a controlled production-shaped harness real projection transition spike, but continued NO-GO for production integration or activation. The spike is limited to DEBUG compile-time probes, independent harness documents/windows, narrow LF/CRLF/Unicode rows, finalized input boundaries, mediated reads, post-commit-only notifications, and rollback by closing/removing the harness plus reverting code. `productionDisabledReady=true` does not mean activation readiness. Decision matrix: `evidence/production-disabled-final-gate.md`.

## Phase136 update — controlled harness projection transition spike

Controlled production-shaped harness spike executed narrow LF/CRLF/Unicode transition rows with coherent epoch/storage/accessibility/layout evidence and post-commit-only notifications; reject/failure rows had no transition, partial state, or misleading notifications. Evidence remains controlled-harness-only and activation/production integration remain no-go. Matrix: `evidence/controlled-projection-transition-matrix.md`.

## Phase137 update — controlled transition independent audit

Independent audit found that the phase136 controlled transition matrix had material false-positive risk: some success rows could be no-op because target text matched the already projected surface; attribution/mapping/selection/lease assertions were partly self-certifying; failure rows were mostly non-execution rather than full-chain injected failure. Therefore phase136 is useful scaffolding but not sufficient atomic-transition evidence, and conditional GO for further controlled spike work is suspended until the minimum fix slice is completed. Audit matrix: `evidence/controlled-transition-audit-matrix.md`.

## Phase138 update — real visual difference exact compare

Controlled transition success rows now force real visual storage differences and machine-compare explicit-shadow projected text, visible/hidden span counts, and bold attribution runs for LF/CRLF/Unicode rows. This eliminates the no-op false-positive for visual storage/attribution. Mapping, selection remap, lease invalidation, and full-chain failure-injection gaps remain open. Matrix: `evidence/controlled-transition-exact-compare-matrix.md`.

## Phase139 update — mapping/selection/lease verification

Controlled transition success rows now machine-verify exact mapping, hidden interior `-116`, reverse ambiguity `-117`, UTF16 boundary conversion, caret/forward/backward/expanded selection remaps, and snapshot/intent lease invalidation across LF/CRLF/Unicode rows. Full-chain failure injection remains open, so conditional GO remains suspended. Matrix: `evidence/mapping-selection-lease-matrix.md`.

## Phase140 update — full-chain failure injection

Storage/attribution/mapping/notification failure injection now occurs after transaction preparation and verifies atomic rejection: no visual mutation, no mixed attribution, no epoch advance, no notifications, and no partial mediated reads across LF/CRLF/Unicode rows. Independent re-audit remains required before conditional GO can be reconsidered. Matrix: `evidence/full-chain-failure-injection-matrix.md`.

## Phase141 update — fixed controlled transition independent re-audit

Re-audit verdict: conditional GO remains suspended. Real visual difference and representative mapping/lease checks improved materially, but exact attribution span comparison, selection invariance, stronger CRLF/Unicode boundaries, distinct failure-injection side-effect points, rollback/partial-state proof, and controlled-transition-specific observer mediation remain open. Production integration and activation remain no-go. Matrix: `evidence/controlled-transition-reaudit-matrix.md`.

## Phase142 update — exact span-by-span attribution compare

Controlled transition success rows now machine compare every projection span's serialized role, visibility, canonical range, and visual range, plus exact visible-range attribution segmentation. LF, CRLF, and Unicode rows pass; Unicode exposes exact platform-normalized emoji fallback segmentation (`2+1:bold;3+2:plain`) rather than hiding it behind a Boolean. This closes the exact-attribution residual gap only; conditional GO remains suspended for the other phase141 gaps. Matrix: `evidence/span-exact-attribution-compare-matrix.md`.

## Phase143 update — selection invariance and grapheme boundaries

Reject/failure rows now machine compare exact selection state before and after preparation for caret, forward, backward, and expanded representative shapes across LF/CRLF/Unicode. Unicode boundary probes scan every UTF8 and UTF16 offset in both directions for astral, combining-sequence, CRLF, and mixed CJK/astral rows, proving only grapheme/legal boundaries convert and interiors fail closed. These close the selection-invariance and boundary-conversion evidence slices only. Conditional GO remains suspended because side-effect-begin failure injection/rollback and controlled-transition-specific observer mediation remain open. Matrix: `evidence/selection-grapheme-boundary-matrix.md`.

## Phase144 update — begun-side-effect atomic rollback boundary

Failure injection now includes real begun side effects for storage text mutation, attribution mutation, and selection mutation. Each begins before injection and is rolled back with exact machine comparison of attributed storage, text, projection spans, selection tuple, epoch, lease statuses, and zero notifications. Notification/post-commit begun side effects remain unproven because a posted accessibility notification cannot be rolled back and mediation around such a post is not yet evidenced. Conditional GO remains suspended. Matrix: `evidence/begun-side-effect-atomicity-matrix.md`.

## Phase145 update — observer/mediation and notification atomicity hard blocker

Controlled-transition-specific probing shows that accessibility reads can observe mixed state during a real begun storage mutation and storage callbacks fire/process immediately rather than version-deferring. A failure injected after a first accessibility notification leaves an unrollbackable partial post. Normal success ordering is post-commit-only, but multi-notification posting is not atomic. Verdict: hard blocker for atomic controlled-transition semantics; conditional GO remains suspended. Matrix: `evidence/observer-notification-atomicity-matrix.md`.

## Phase146 update — controlled harness versioned mediation gate

A DEBUG controlled-harness mediation gate prototype now covers accessibility, selection, line, layout, hit-testing, storage callbacks, and notification posting during begun mutations. Across LF/CRLF/Unicode rows, mediated reads return complete-before snapshots or fail closed, callback processing is deferred without mixed-state processing, and notifications queued before an injected failure are discarded with zero externally visible partial posts. This addresses the phase145 hard blocker only at harness-gate prototype scope; end-to-end integration/re-audit and production/activation remain no-go. Matrix: `evidence/versioned-mediation-gate-matrix.md`.

## Phase147 update — end-to-end mediation gate integration and bypass audit

The controlled transition rows now integrate the DEBUG mediation gate rather than only using an isolated prototype. Accessibility/selection/line/layout/hit paths are mediated or fail closed in the harness probe, storage callback processing is deferred, and failure-time queued notifications produce zero externally visible partial posts. However, the audit cannot machine-prove absence of bypass for every layout callback or direct internal storage/layout access. Atomic observer evidence therefore remains incomplete/hard-blocked and conditional GO remains suspended. Matrix: `evidence/end-to-end-mediation-gate-audit-matrix.md`.

## Phase148 update — observer-path completeness hard architectural blocker

Observer-path completeness audit shows the mediation gate owns accessibility value/selection/line reads, but direct internal storage access, direct layout access, direct hit testing, accessibility custom reads/actions, layout callbacks, and non-gate delegates remain unowned or bypass-capable. Runtime probing detects active-transition violations directly. Verdict: hard architectural blocker; controlled transition atomic observer semantics cannot be claimed and conditional GO remains suspended. Matrix: `evidence/observer-path-completeness-matrix.md`.

## Phase149 update — atomic spike architectural decision

Decision: pursue route A only — rebuild the DEBUG controlled harness around a single mediated facade — because runtime guards on the current harness cannot prove exhaustive observer closure and stopping would yield no atomic-transition evidence. This is not a conditional GO. If the frozen minimal facade slice cannot make unmediated observer access impossible or fail-closed, the route remains hard-blocked. Matrix: `evidence/atomic-spike-architectural-decision.md`.

## Phase150 update — minimal ControlledTransitionFacade slice

A DEBUG-only `ControlledTransitionFacade` now owns the probed storage, attribution, selection, layout, hit, accessibility, callback-processing, and notification-queue operation slice. LF/CRLF/Unicode rows pass without mixed mediated reads or partial failure posts. However, this is explicitly not exhaustive architectural closure: legacy direct storage/layout/hit/custom accessibility paths and unowned callback/delegate routes still exist. Atomicity remains hard-blocked and conditional GO remains suspended. Matrix: `evidence/controlled-transition-facade-ownership-matrix.md`.

## Phase151 update — facade hardening audit / stop recommendation

Audit of legacy direct access shows exhaustive facade hardening would require rewriting the controlled harness's editing/rendering implementation around a facade-first design. Direct storage/layout/hit/custom accessibility paths, arbitrary delegates/layout callbacks, and wrapper-external notification posting cannot be exhaustively closed by incremental wrappers or runtime guards. Verdict: hard architectural blocker remains; stop the atomic-transition spike route in the current harness. Matrix: `evidence/facade-architectural-hardening-matrix.md`.

## Phase152 update — facade-first native adapter architecture frozen

The current harness retrofit is stopped. Long-term direction is a facade-first native adapter where storage, attribution, selection, layout/hit, accessibility, callback processing, notifications, input boundary, and lifecycle have explicit owners and external reads are complete-before/complete-after/fail-closed. Existing exact compare/mapping/lease/rollback probes remain reusable tests, but direct-access harness implementation must be rewritten rather than migrated. First slice: fixture-only `NativeTransitionFacade` ownership skeleton; no production integration or conditional GO. Details: `docs/facade-first-native-adapter-architecture.md`.

## Phase153 update — fixture-only NativeTransitionFacade skeleton

A DEBUG fixture-only `NativeTransitionFacadeFixture` now implements explicit states, versioned snapshots, violation cases, notification queueing, fail-closed hit reads, commit flush, and abort discard semantics. Matrix: `evidence/native-transition-facade-skeleton-matrix.md`. This is not TextKit/platform integration and does not change the suspended conditional GO.

## Phase154 update — NativeTransitionFacade contract tests

Fixture-only contract tests now cover legal/illegal state transitions, lifecycle serialize-or-block behavior, input boundary fail-closed semantics, snapshot epoch consistency, lease staleness, and notification outcomes with explicit violation enums. Matrix: `evidence/native-transition-facade-contract-matrix.md`. This remains non-platform evidence; conditional GO remains suspended.

## Phase155 update — facade-first TextKit interface mapping frozen

AppKit/TextKit entry mapping is frozen in `docs/textkit-facade-interface-mapping.md`. Storage mutation, hit testing, accessibility custom actions, input composition, and notification publication must be facade-first adapter objects rather than wrappers around the old harness. Next implementation order is fixture adapter object skeletons before any disposable TextKit connection. No integration or conditional GO.

## Phase156 update — fixture-only adapter object model skeletons

Fixture-only adapter object contracts now model transaction facade, read facade, accessibility mediator, input coordinator, notification publisher, lifecycle coordinator, and callback gate ownership. Cross-owner/unowned mutation/read/publish attempts are explicit violations. Matrix: `evidence/fixture-adapter-object-model-matrix.md`. No TextKit integration or conditional GO.

## Phase157 update — cross-object fixture interaction tests

Fixture-only adverse interleavings now cover commit/abort racing with callbacks, input/IME, lifecycle operations, notifications, lease epochs, and cross-owner direct access. Matrix: `evidence/cross-object-fixture-interaction-matrix.md`. These tests remain platform-independent ownership contracts and do not restore conditional GO.

## Phase158 update — facade-first implementation dependency map

Dependency/call-direction map, initialization order, disposable TextKit prerequisites, high-risk seams, first minimal fixture slice, and evidence reuse/redo boundaries are frozen in `docs/facade-first-implementation-dependency-map.md`. No platform connection or conditional GO.

## Phase159 update — exact disposable TextKit fixture slice

A disposable non-document TextKit fixture now verifies the first facade-first slice for one ASCII transition: active mediated reads stay complete-before/fail-closed, storage callback processing defers, notifications flush only after commit or discard on abort, and abort rollback is exact. Matrix: `evidence/disposable-textkit-fixture-slice-matrix.md`. This remains outside production and does not restore conditional GO.

## Phase160 update — disposable TextKit fixture audit

Independent audit accepts the fixture's narrow storage ownership, callback deferral, and exact attributed rollback evidence, but rejects expansion readiness: active reads are test-side conditional values rather than a real read facade, notification evidence is counter-based rather than platform-visible, and layout callback ownership is unproven. Matrix: `evidence/disposable-textkit-fixture-audit-matrix.md`. Conditional GO remains suspended.

## Phase161 update — real read facade interface fixture

Disposable fixture active reads now dispatch through `FixtureReadFacade` rather than test-side conditionals. Accessibility reads return facade-owned complete-before snapshots; hit/layout reads fail closed. Matrix: `evidence/read-facade-interface-matrix.md`. Real AppKit caller interception and layout callback ownership remain unproven; conditional GO remains suspended.

## Phase162 update — FixtureReadFacade boundary audit

Audit verdict: `FixtureReadFacade` proves fixture read semantics but is not yet a real adapter boundary because it is concrete/private, not injectable, and no real platform caller passes through it. A disposable read shim should wait for a protocol-based injected facade and direct-access violation audit. Matrix: `evidence/read-facade-boundary-audit-matrix.md`. Conditional GO remains suspended.

## Phase163 update — VersionedReadFacade protocol/DI boundary

`FixtureReadFacade` is now behind an injectable `VersionedReadFacade` protocol. Alternate violating implementations can be injected and are detected through actual dispatch. Matrix: `evidence/versioned-read-facade-di-matrix.md`. This is still fixture-only and does not complete shim prerequisites or restore conditional GO.

## Phase164 update — fixture-only read shim delegation

A fixture read shim now delegates accessibility/layout/hit reads exclusively through `VersionedReadFacade`, with exact active/post-commit outputs and delegation call recording. Violating facade injection remains detectable. Matrix: `evidence/fixture-read-shim-delegation-matrix.md`. Real caller interception and layout callback ownership remain open; conditional GO remains suspended.

## Phase165 update — shim caller prerequisite audit

Runtime reference inventory confirms the fixture shim and read facade hold no direct TextKit storage/layout/container references, while the adapter owns those platform objects privately. Verdict: a narrowly scoped disposable accessibility shim caller slice may proceed if the caller holds only the shim/protocol and all direct/unowned reads remain violations. Matrix: `evidence/shim-caller-prerequisite-matrix.md`. Real caller interception, layout callbacks, and conditional GO remain unproven/suspended.

## Phase166 update — disposable accessibility shim caller object

A narrow fixture caller now holds only the read shim and obtains active/post-commit/post-abort accessibility, hit, and layout reads through shim→facade. Runtime Mirror inventory confirms no direct platform object references. Matrix: `evidence/disposable-accessibility-shim-caller-matrix.md`. Real runtime interception and layout callback ownership remain open; conditional GO remains suspended.

## Phase167 update — notification publisher boundary audit

Notification evidence now distinguishes internal logical queued posts from platform-visible post invocations. Machine fixture coverage proves success/abort/failure-before-commit/direct-post violations and marks partial multi-post failure as unrollbackable hard blocker. Matrix: `evidence/notification-publisher-boundary-matrix.md`. This remains invocation evidence only, not AT receipt or observer closure; conditional GO remains suspended.

## Phase168 update — layout callback ownership seam

A minimal disposable fixture now separates layout callback firing from transaction-facade-owned processing. Machine coverage proves active defer/fail-closed behavior, post-commit owned drain, abort discard, and unowned-processing violation. Matrix: `evidence/layout-callback-ownership-seam-matrix.md`. Verdict remains hard-blocked for production/platform claims because asynchronous layout timing and AppKit-internal processing are not controllable; conditional GO remains suspended.

## Phase169 update — facade-first fixture synthesis and runtime seam requirements

Facade-first fixture evidence has been synthesized across storage, callbacks, read facade/shim/caller, notification publisher, and layout callback seams. The synthesis distinguishes controllable adapter ownership from platform-owned uncontrollable behavior and freezes runtime seam evidence requirements. Requirements doc: `evidence/facade-first-runtime-seam-requirements.md`. Main unresolved hard blockers: real runtime receipt/interception, layout timing/internal processing, platform-visible notification/AT receipt, excluded input/lifecycle surfaces, and observer closure. Conditional GO remains suspended.

## Phase170 update — runtime seam gap triage and implementation order

Runtime seam blockers have been triaged into non-bypassable architectural constraints, adapter-replaceable gaps, platform-experiment-required gaps, and unknowns. Triage/order doc: `evidence/runtime-seam-gap-triage.md`. The frozen order prioritizes inventory, fixture ownership, negative evidence, isolated disposable probes, then cross-seam interaction; production integration/activation remain no-go and conditional GO remains suspended.

## Phase171 update — runtime-facing accessibility caller provenance

Runtime-facing accessibility caller provenance has been inventoried from AppKit inquiry through adapter, caller, shim, facade, and privately owned TextKit objects. Matrix: `evidence/accessibility-caller-provenance-matrix.md`. Verdict: the existing fixture shim/caller chain cannot be adopted by AppKit as-is because it is not a runtime accessibility object in the hierarchy and runtime inquiry provenance is unmeasured; conditional GO remains suspended.

## Phase172 update — runtime-facing accessibility adapter contract

The exact minimal contract for a future runtime-facing accessibility adapter object is frozen in `evidence/runtime-accessibility-adapter-contract.md`: facade-owned host, accessibility-proxy child, shim/protocol-only references, static narrow metadata, no actions, and fail-closed threading/reentrancy/caching rules. Runtime probe requirements are separated from fixture-verifiable evidence. Conditional GO remains suspended.

## Phase173 update — disposable runtime accessibility probe plan

A future disposable runtime accessibility probe plan is frozen in `evidence/disposable-runtime-accessibility-probe-plan.md`, including host/window/teardown, inquiry logging schema, attribute/action matrix, and hard-fail conditions. The probe can measure routing/timing/thread/reentrancy/caching/invalidation/unsupported entries/notification/display-focus interactions, but cannot prove AT receipt, observer closure, production safety, or activation readiness. Conditional GO remains suspended.

## Phase174 update — inquiry logging fixture

The phase173 inquiry logging schema now has a fixture encoder/parser, deterministic non-reversible value hashing for change comparison, and a provenance classifier covering runtime-caller/fixture-api/unknown/direct/unowned/platform-owned. Matrix: `evidence/inquiry-logging-schema-matrix.md`. Bad logs are rejected and unknown provenance is hard-fail. No runtime connection exists; conditional GO remains suspended.

## Phase175 update — runtime host/adapter implementation prerequisites

Prerequisites for a narrowly scoped disposable runtime-facing host/adapter fixture implementation have been audited in `evidence/runtime-host-adapter-prerequisites-matrix.md`. Verdict: conditional yes for fixture implementation with strict shim-only references, host-only-proxy exposure, unsupported-entry fail closure, teardown invalidation, and machine inventory; runtime routing, AT receipt, observer closure, and platform-controlled timing remain unproven. Conditional GO remains suspended.

## Phase176 update — runtime-facing host/adapter object graph fixture

A narrow disposable host/proxy object graph now exists for controlled construction/access. Matrix: `evidence/runtime-host-adapter-object-graph-matrix.md`. Machine evidence shows shim-only proxy references, exactly-one-proxy-child host exposure, unsupported/action fail-closed behavior, direct/unowned violations, and teardown invalidation. No real runtime inquiry loop is connected; conditional GO remains suspended.

## Phase177 update — runtime inquiry probe execution prerequisites audit

Audit verdict: controlled runtime inquiry probe execution is not yet justified. Matrix: `evidence/runtime-inquiry-probe-execution-prerequisites.md`. The object graph and logging schema exist, but entry-point instrumentation, independent runtime trigger provenance, negative controls, thread/reentrancy capture, and caching/invalidation observation are missing; direct fixture API invocation must not be mislabeled as runtime evidence. Conditional GO remains suspended.

## Phase178 update — runtime inquiry instrumentation controls

Host/proxy accessibility entry points now emit parseable fixture schema events; direct fixture API invocation is labeled `fixture-api` and never `runtime-caller`. Unsupported entries/actions and post-teardown stale access are logged fail-closed/invalid, while unknown/direct provenance classify as hard-fail. Matrix: `evidence/runtime-inquiry-instrumentation-matrix.md`. No real runtime inquiry loop has been executed; conditional GO remains suspended.

## Phase179 update — independent runtime trigger and negative-control audit

Independent runtime-facing trigger and negative-control requirements are frozen in `evidence/runtime-inquiry-trigger-negative-control-audit.md`. Verdict: runtime inquiry execution remains closed because the independent trigger harness, disposable externally discoverable host assembly, real bypass negative control, permission capture, cache/invalidation sequencing, and async ordering comparator are not implemented. Conditional GO remains suspended.

## Phase180 update — disposable host assembly identity harness

A disposable host window/view hierarchy assembly now supports controlled external-style discovery of the proxy target without executing a real runtime inquiry. Matrix: `evidence/disposable-host-assembly-matrix.md`. Negative paths cover outside-host targets, bypass proxy/direct reads, stale teardown, and wrong hierarchy. Independent runtime trigger and routing proof remain missing; conditional GO remains suspended.

## Phase181 update — permission/trust and trigger dry run

Permission/trust capture and a non-inquiry independent-trigger dry-run harness now exist. Matrix: `evidence/permission-trigger-dry-run-matrix.md`. The harness captures `AXIsProcessTrusted()` and performs discovery/identity only with inquiryCount zero; direct/unknown/outside/stale controls fail closed. No runtime inquiry loop was executed; conditional GO remains suspended.

## Phase182 update — controlled runtime inquiry readiness audit

Single-value controlled runtime inquiry execution remains no-go because the independent client process/API trigger, routing proof, permission workflow, cache/invalidation comparator, and async ordering comparator are missing. Audit: `evidence/controlled-runtime-inquiry-readiness-audit.md`. Conditional GO remains suspended.

## Phase183 update — independent helper and permission workflow

An independent helper-process dry-run skeleton now launches as a distinct process, captures accessibility trust state, and proves `inquiryCount=0`/`targetLookup=none`; permission false is honestly classified as untrusted-or-denied rather than over-specified. Matrix: `evidence/independent-helper-permission-matrix.md`. Controlled runtime inquiry remains no-go; conditional GO remains suspended.

## Phase184 update — helper target resolution protocol

The helper-triggered target resolution protocol is frozen in `evidence/helper-target-resolution-protocol.md`: run identity, opaque capability, disposable hierarchy path, epoch/lifetime, teardown invalidation, anti-false-positive provenance rules, and negative controls. Resolution success would still not imply inquiry routing or AT receipt; controlled runtime inquiry remains no-go.

## Phase185 update — capability registry

Opaque run-id/capability issuance, validation, single-use consumption, epoch binding, and teardown invalidation now exist in fixture form. Matrix: `evidence/capability-registry-matrix.md`. Wrong/reused/stale/unknown/direct-reference cases are distinct violations. No runtime lookup or inquiry exists; conditional GO remains suspended.

## Phase186 update — capability transport fixture

Capability transport now uses parent→helper launch arguments as a disposable fixture choice, with leakage/forgery/replay/teardown risks documented. Matrix: `evidence/capability-transport-matrix.md`. Valid transport reaches an independent helper with inquiryCount zero; corrupt/wrong/reused/wrong-epoch/stale/unknown cases fail. No runtime lookup/inquiry exists; conditional GO remains suspended.

## Phase187 update — run identity exposure design

Externally discoverable run identity exposure rules are frozen in `evidence/run-identity-exposure-design.md`: public probe/static metadata and hashed run/epoch identity only, capability never exposed, canonical text/object references forbidden, teardown invalidates identity, and wrong/stale/forged/unknown cases hard fail. Identity discovery would still not imply target resolution or inquiry routing. Conditional GO remains suspended.

## Phase188 update — metadata carrier/encoding

The fixture proxy can now carry static probe metadata with hashed run identity and epoch through its accessibility identifier. Matrix: `evidence/fixture-metadata-carrier-matrix.md`. Machine coverage proves leakage prohibition, wrong/forged/epoch/stale/outside/unknown negative paths, and teardown invalidation. No runtime lookup/inquiry exists; conditional GO remains suspended.

## Phase189 update — helper runtime lookup prerequisites audit

Audit verdict: helper runtime lookup implementation remains no-go because no concrete validated accessibility-client hierarchy traversal/read path exists yet. Audit and frozen minimum lookup-only implementation slice: `evidence/helper-runtime-lookup-prerequisites-audit.md`. Lookup success would still not imply inquiry routing or AT receipt; conditional GO remains suspended.

## Phase190 update — lookup-only helper accessibility-client slice

The helper can now perform a real accessibility-client lookup limited to disposable hierarchy metadata: probe marker/runHash/epoch only, no value inquiry or actions. Matrix: `evidence/lookup-only-helper-matrix.md`. Parent consumes capability only after independent process identity and metadata corroboration; negative controls pass. This is target lookup evidence only, and controlled runtime inquiry remains no-go. Conditional GO remains suspended.

## Phase191 update — lookup-only anti-false-positive audit

Lookup-only evidence audit is recorded in `evidence/lookup-only-anti-false-positive-audit.md`. Verdict: candidate target lookup evidence is conditionally acceptable for fixture purposes, but self-reported no-inquiry fields, weak capability corroboration, missing duplicate detection, and missing real runtime negative controls prevent opening single-value inquiry execution. Comparator prerequisites and stop conditions are frozen. Conditional GO remains suspended.

## Phase192 update — strengthened lookup anti-false-positive controls

Lookup now includes recursive duplicate detection, capability/runHash/epoch binding validation, explicit AX error taxonomy, helper attribute-request instrumentation, and target-side zero-value-entry verification. Matrix: `evidence/strengthened-lookup-anti-false-positive-matrix.md`. Evidence is instrumented but not independent OS-level proof; runtime value inquiry remains no-go and conditional GO remains suspended.

## Phase193 update — single-value inquiry comparator design

Single-value inquiry comparator sequence, fields, expected rows, and diff logic are frozen in `evidence/single-value-inquiry-comparator-design.md`. No inquiry was executed. Comparator pass would still not imply AT receipt, observer closure, or production readiness; conditional GO remains suspended.

## Phase194 update — comparator evaluator

Fixture comparator data structures and diff evaluator now implement `(seq,epoch,transitionState)` ordering with hard-fail rows for mixed/unorderable/stale/wrong/duplicate/unknown/unsupported/mid-failure cases. Matrix: `evidence/single-value-comparator-evaluator-matrix.md`. No inquiry executed; conditional GO remains suspended.

## Phase194 update — comparator evaluator

Fixture comparator data structures and diff evaluator implement `(seq,epoch,transitionState)` ordering and hard-fail rows for mixed/unorderable/stale/wrong/duplicate/unknown/unsupported/mid-failure cases. Matrix: `evidence/single-value-comparator-evaluator-matrix.md`. No inquiry executed; conditional GO remains suspended.

## Phase195 update — cache/invalidation comparator

Cache read/write/invalidation events and boundary-aware sequencing comparator now exist in fixture form. Matrix: `evidence/cache-invalidation-comparator-matrix.md`. Machine rows cover stale hits, pre-commit leakage, post-abort stale values, missing invalidation, inconsistent duplicates, mid-failure, and unknown ordering. No real AppKit caching or inquiry evidence exists; conditional GO remains suspended.

## Phase196 update — async ordering comparator

Async duplicate/missing/display-focus/out-of-order/thread/reentrancy events now have a fixture comparator. Matrix: `evidence/async-ordering-comparator-matrix.md`. Correctness-relevant nondeterminism hard-fails; no real async runtime behavior is proven. Conditional GO remains suspended.

## Phase197 update — single-value inquiry readiness audit

Single-value inquiry execution remains no-go. Audit: `evidence/single-value-inquiry-execution-readiness-audit.md`. Fixture lookup/comparator/cache/async controls exist, but real runtime negative inquiry controls, OS-level independent observation, runtime cache/invalidation observation, and runtime async observation are missing. Conditional GO remains suspended.

## Phase198 update — runtime negative inquiry controls

A runtime-facing negative inquiry harness now uses the independent helper for unsupported attribute/action, wrong epoch, duplicate, and stale rows. Matrix: `evidence/runtime-negative-inquiry-control-matrix.md`. Unsupported runtime paths fail closed without mutation or value requests; outside-host/bypass remain fixture-only and are explicitly insufficient. Positive value inquiry remains no-go; conditional GO remains suspended.

## Phase199 update — runtime outside/bypass negative controls

Runtime-facing outside-host and hierarchy/path bypass negative controls now hard-fail through the independent accessibility-client path. Matrix: `evidence/runtime-outside-bypass-negative-matrix.md`. Direct object references are platform-inexpressible cross-process; hierarchy/path bypass equivalents are used rather than fixture direct-API masquerading. Positive value inquiry remains no-go; conditional GO remains suspended.

## Phase200 update — OS-level observation design

OS-level independent observation design is frozen: `evidence/os-level-independent-observation-harness-design.md`. No supported generally available macOS mechanism was identified that proves exact accessibility attribute mediation/delivery ordering for this fixture; unified logs/signposts remain self-report and Endpoint Security/DTrace are wrong-layer or impractical. Positive inquiry remains no-go; conditional GO remains suspended.

## Phase201 update — runtime cache observation fixture

Runtime-facing fixture cache lifecycle markers now feed the cache/invalidation comparator through redacted immutable artifacts. Matrix: `evidence/runtime-cache-observation-matrix.md`. Evidence remains fixture/comparator evidence, not OS-level proof or real AppKit cache proof. Positive value inquiry remains no-go; conditional GO remains suspended.

## Phase202 update — runtime async observation fixture

Runtime fixture async lifecycle markers now feed the async ordering comparator through immutable artifacts. Matrix: `evidence/runtime-async-observation-matrix.md`. Evidence remains fixture/comparator evidence, not OS-level proof or real AppKit async proof. Positive value inquiry remains no-go; conditional GO remains suspended.

## Phase203 update — single-value immutable runbook design

Single-value inquiry runbook/artifact capture design is frozen: `evidence/single-value-inquiry-immutable-runbook-design.md`. Execution requires explicit reviewer approval tied to commit/runbook hash; any pass would remain cross-process corroboration plus fixture comparator evidence, not OS-level/AT/observer/production proof. Positive inquiry remains no-go; conditional GO remains suspended.

## Phase204 update — single-value readiness re-audit

Re-audit verdict: no-go for execution and no actual approval request yet. Audit: `evidence/single-value-inquiry-readiness-reaudit-phase204.md`. Runbook/approval design and fixture corroboration controls exist, but executable artifact capture, approved one-value helper mode, and inquiry-connected cache/async integration are missing. Conditional GO remains suspended.

## Phase205 update — approval-aware harness dry-run

Approval-aware single-value harness skeleton and immutable artifact bundle/hash chaining now exist. Matrix: `evidence/approval-aware-single-value-harness-matrix.md`. Dry-run validates approval failures and cache/async wiring with zero positive inquiries. Positive inquiry remains no-go pending explicit reviewer approval; conditional GO remains suspended.

## Phase206 update — approval package only

Reviewer approval package generated at `evidence/approval-request.md`. No positive helper mode or inquiry exists; reviewer decision is pending. Conditional GO remains suspended.

## Phase207 update — locked positive mode approval package

Locked positive helper mode exists but cannot execute without a future reviewer decision; updated approval package is `evidence/approval-request.md`. No positive inquiry has been executed. Conditional GO remains suspended.

## Phase208 update — execution preflight hard-fail

Approved one-value execution did not occur. Result: `evidence/single-value-execution-result-phase208.md`. The approved locked implementation has no executable positive branch, so executing would require implementation change and invalidate approvedCommit. Zero inquiries; conditional GO remains suspended.

## Phase209 update — executable positive branch approval package

Executable positive branch now exists behind token-bound approval gating. Updated approval package: `evidence/approval-request.md`; matrix: `evidence/locked-positive-helper-matrix.md`. Dry-run valid shape still performs zero inquiries. Positive inquiry awaits new reviewer decision; conditional GO remains suspended.

## Phase210 update — execution preflight hard-fail

Approved one-value execution again did not occur. Result: `evidence/single-value-execution-result-phase210.md`. Implementation binding passed, but no approved orchestration entrypoint can create/expose/consume a validated disposable target and capture artifacts without bypassing scope. Zero inquiries; conditional GO remains suspended.

## Phase211 update — approval-aware orchestration entrypoint

Orchestration entrypoint now exists behind approval gating and can generate/consume transport internally without reversing metadata. Matrix: `evidence/orchestration-locked-matrix.md`; approval package updated. Valid-shape dry-run performs zero inquiries. Positive inquiry awaits new reviewer decision; conditional GO remains suspended.

## Phase212 update — one-value controlled execution

Exactly one controlled value inquiry was executed under reviewer approval. Result: `evidence/single-value-execution-result-phase212.md`. Machine verdict pass at cross-process corroboration + fixture comparator evidence level only; raw target immutable event lines were not exported, a harness artifact-completeness limitation. No production/AT/observer claim; conditional GO remains suspended.

## Phase213 update — artifact audit

Phase212 artifact audit: `evidence/single-value-artifact-audit-phase213.md`. Verdict: narrow machine-pass but artifact-incomplete; raw target/helper/cache/async/comparator details must be exported before any future new approval cycle. No additional inquiry was executed. Conditional GO remains suspended.

## Phase214 update — complete artifact export

Complete redacted artifact export now includes target event lines/event evidence, helper output, cache/async artifacts, comparator verdicts, negative controls, teardown, payload hashes, chain hashes, and bundleHash. Matrix: `evidence/artifact-completeness-matrix.md`; approval package updated. Valid-shape dry-run remains zero-inquiry; conditional GO remains suspended.

## Phase215 update — final artifact-complete execution hard-fail

Exactly one approved value inquiry executed, but unified artifact verdict is hard-fail because same-bundle negative controls were evaluated before primary teardown and truthfully recorded duplicate-target failures. Result: `evidence/single-value-execution-result-phase215.md`. No repeat execution; conditional GO remains suspended.

## Phase216 update — orchestration lifecycle ordering fix

Negative controls now run only after primary target teardown/stale validation and use isolated identities, eliminating duplicate-target contamination. Matrix: `evidence/orchestration-lifecycle-ordering-matrix.md`; approval package updated. Valid-shape dry-run remains zero-inquiry; conditional GO remains suspended.

## Phase217 update — final unified artifact validation run

Exactly one approved value inquiry executed with fixed negative isolation, but unified artifact validation remains hard-fail/incomplete because actual-run single-value comparator verdict and runtime-attributed target provenance are missing. Result: `evidence/single-value-execution-result-phase217.md`. No repeat execution; conditional GO remains suspended.

## Phase218 update — provenance and comparator artifact fix

Runtime-facing AX inquiries can now be marked `runtime-caller` while direct fixture calls remain `fixture-api`; actual-run singleValue comparator payload schema exists. Matrix: `evidence/provenance-comparator-artifact-matrix.md`; approval package updated. Valid-shape dry-run remains zero-inquiry; conditional GO remains suspended.

## Phase219 update — final unified artifact validation pass

The final approved one-value/one-target/one-run controlled execution passed unified artifact validation with runtime-caller provenance, actual-run singleValue comparator pass, isolated negative controls, and complete teardown evidence. Result: `evidence/single-value-execution-result-phase219.md`. This remains narrow cross-process corroboration + fixture comparator evidence only; the inquiry loop is closed and conditional GO remains suspended.
