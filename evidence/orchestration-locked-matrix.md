# Approval-aware orchestration locked matrix (phase211)

Orchestration entrypoint exists and can create a validated disposable target, generate random runID/capability transport internally, validate lookup, invoke exactly one positive helper path, capture cursor/cache/async/teardown artifacts, and emit hash-chained bundle evidence. It solves the metadata-only runHash irreversibility by holding the runID inside orchestration and passing transport directly; it never reverses metadata or uses substitute targets.

Default operation is locked. Missing approval, wrong/missing commit binding, wrong runbook hash, expired approval, wrong approval token, or implementation diff hard-fail before inquiry. Valid approval shape is tested only with `--dry-run=true`: lookup validates target, positive helper reports eligible-no-execution, cursor delta/value inquiries are zero, teardown invalidation succeeds. No positive inquiry has been executed. Conditional GO remains suspended.
