# Structural intent lease-to-planner FFI matrix (phase92)

Machine evidence extracted from custom probe scenario `structural-intent-lease-ffi-matrix`. The lease API is additive and shadow-only. It does not connect to production input or change production editing semantics.

## FFI contract

`CoreShadowIntentLease` is an opaque host-process handle. It records document identity, document revision, caret state, exact visual range, input provenance, and explicit entry action. It does not own or borrow document data. Ordinary mouse/keyboard/accessibility selection provenance cannot create a lease; callers must pass an explicit entry constant (`keyboard-one-shot`, `accessibility-action`, `context-menu`, `command-palette`, or harness-only `programmatic-api`). Consumption APIs are single-use and consume even if the planner rejects the shape.

Snapshot leases and intent leases are independent opaque handles. Snapshot leases borrow document state for atomic queries; intent leases store document identity/revision only for validation and never borrow document data. Neither handle owns the document, so there is no double ownership; each handle must still be released exactly once before document destruction.

## Enforcement matrix

| case | machine row |
|---|---|
| `lease-arm-rejections` | `lease-arm-rejections collapsedNull=true unknownEntryNull=true` |
| `lease-programmatic` | `lease-programmatic valid=1 selectionMoved=-112 consumeSelection=3 repeatStructural=-111 validateAfter=-111` |
| `lease-keyboard` | `lease-keyboard structuralConsume=1 repeat=-111` |
| `lease-accessibility` | `lease-accessibility structuralConsume=1 repeat=-111` |
| `lease-document-edit` | `lease-document-edit invalidate=-112` |
| `lease-undo` | `lease-undo invalidate=-112` |
| `lease-redo` | `lease-redo invalidate=-112` |
| `lease-legacy-compat` | `lease-legacy-compat legacy=1 detailed=1 productionPath=unchanged snapshotRelation=independent-no-double-ownership` |

## Interpretation

- collapsed selection and unknown entry return null at acquire time;
- exact visual-range mismatch models selection movement and returns `-112`;
- first consume succeeds through selection-union or structural planner (`3` selection records / `1` structural planner range in fixture);
- repeat consume and post-consume validate return `-111`;
- document edit, undo, and redo invalidate through revision mismatch with `-112`;
- keyboard and accessibility entries have identical enforcement semantics;
- legacy structural status remains `1` and detailed status remains `1`, proving legacy FFI behavior is unchanged.

The production editing path remains ordinary/direct as before; the new APIs were exercised only from probe code.
