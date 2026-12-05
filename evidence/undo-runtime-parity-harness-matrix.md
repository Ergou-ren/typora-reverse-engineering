# Controlled undo/redo runtime parity harness matrix (phase232)

Controlled runtime harness now compares diagnostic undo rows with real `CustomTextKitInputSurface`/`NSUndoManager` outcomes. Machine rows pass for exact restore with direction through undo/redo, inverse-registration correlation, clamped restoration through real UndoManager execution, caret fallback through real UndoManager execution, closure association presence, unknown/ownership hard-fail contract, and diagnostic-only schema boundary. Clamped coverage uses a crafted canonical-offset case executed through an actual registered undo closure; it is controlled surface evidence, not production proof.

Limits: schema remains diagnostic-only and does not drive registration. Runtime correlation is still narrow: typing coalescing mutation inside pending undo boxes, full grouping comparison, and complete selection-restoration matrix require deeper instrumentation. Divergence, unrepresentable restoration, unknown identity, or ownership ambiguity remain hard-fail/stop conditions. `productionCallSites=0`; production behavior unchanged.


### Phase233 deeper instrumentation

Typing coalescing now emits a diagnostic final mutable-box inverse row (`custom-typing-coalesce ... finalBox=...`) and undo registration rows include explicit grouping lifecycle state. The harness passes machine rows for one-registration/two-character typing coalescing with final-box observation, typing-vs-boundary grouping comparison, hidden-syntax/projection-boundary undo and redo parity, exact/clamped/fallback restoration, and direction preservation/collapse. These remain diagnostic observations only and do not alter ownership or registration semantics.
