# Atomic shadow snapshot lease/version matrix

Machine evidence for the shadow-only snapshot prototype. A snapshot is an opaque lease borrowing one document revision and caret state. Before mutation, spans/envelopes/segmented/selection queries are consistent for that state. Any mutation invalidates the lease and all snapshot query families fail closed with `-110`; legacy parallel APIs remain unchanged.

```text
SCENARIO shadow-snapshot-lease-stale-matrix
ASSERT-PASS snapshot-reset-delete
snapshot-before delete spans=7 constructs=1 segmented=6 selection=3
ASSERT-PASS snapshot-before-consistent-delete
snapshot-after delete spans=-110 constructs=-110 segmented=-110 selection=-110
ASSERT-PASS snapshot-stale-delete
ASSERT-PASS snapshot-reset-replace
snapshot-before replace spans=7 constructs=1 segmented=6 selection=3
ASSERT-PASS snapshot-before-consistent-replace
snapshot-after replace spans=-110 constructs=-110 segmented=-110 selection=-110
ASSERT-PASS snapshot-stale-replace
ASSERT-PASS snapshot-reset-paste
snapshot-before paste spans=7 constructs=1 segmented=6 selection=3
ASSERT-PASS snapshot-before-consistent-paste
snapshot-after paste spans=-110 constructs=-110 segmented=-110 selection=-110
ASSERT-PASS snapshot-stale-paste
ASSERT-PASS snapshot-reset-undo
snapshot-before undo spans=7 constructs=1 segmented=6 selection=3
ASSERT-PASS snapshot-before-consistent-undo
snapshot-after undo spans=-110 constructs=-110 segmented=-110 selection=-110
ASSERT-PASS snapshot-stale-undo
ASSERT-PASS snapshot-reset-redo
snapshot-before redo spans=7 constructs=1 segmented=6 selection=3
ASSERT-PASS snapshot-before-consistent-redo
snapshot-after redo spans=-110 constructs=-110 segmented=-110 selection=-110
ASSERT-PASS snapshot-stale-redo
```

Rust FFI matrix additionally verifies same-caret consistency with direct v2 selection status, capacity `-104` without partial write, mutation staleness across all query families, and no output write after stale.
