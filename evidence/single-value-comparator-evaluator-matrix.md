# Single-value comparator fixture evaluator matrix (phase194)

Fixture evaluator only; no inquiry execution. Machine rows cover success, abort, failure-before-commit/mixed state, mid-failure, unsupported, stale, wrong epoch, duplicate, unknown provenance, unknown ordering, and async duplicate ordering. Evaluator sorts by `(seq,epoch,transitionState)`; timestamp is diagnostic only. Pass does not prove AT receipt, observer closure, production readiness, or atomic behavior. Conditional GO remains suspended.
