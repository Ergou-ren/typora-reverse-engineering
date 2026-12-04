# Atomic transaction bundle dry-run matrix (phase103)

Machine evidence from custom probe scenario `atomic-transaction-bundle-matrix`. The bundle builder is a controller-facing dry-run skeleton: it validates completeness and consistency but never replaces production storage or accessibility. Controller commit remains fail-closed `-115`.

## Required bundle components

A valid bundle requires visual text storage, nonzero attribution spans, exact canonical caret mapping into the target visual text, accessibility text equal to visual storage, target epoch equal to current epoch + 1, lease invalidation, geometry/accessibility invalidation, and at least one supported explicit-shadow construct. Missing any component rejects the whole bundle.

## Matrix

- `quote-lf-idle injection=none valid=true failures=none visualUTF8=7 spans=7 strong=4 caretCanonical=0 caretVisual=0 mapping=1 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `quote-lf-expanded injection=none valid=true failures=none visualUTF8=11 spans=7 strong=4 caretCanonical=4 caretVisual=4 mapping=1 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `quote-crlf-expanded injection=none valid=true failures=none visualUTF8=12 spans=7 strong=4 caretCanonical=4 caretVisual=4 mapping=1 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `quote-unicode-expanded injection=none valid=true failures=none visualUTF8=15 spans=7 strong=4 caretCanonical=4 caretVisual=4 mapping=1 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `nested-quote-expanded injection=none valid=true failures=none visualUTF8=15 spans=9 strong=4 caretCanonical=6 caretVisual=6 mapping=1 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `list-lf-expanded injection=none valid=true failures=none visualUTF8=11 spans=7 strong=4 caretCanonical=4 caretVisual=4 mapping=1 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `nested-list-exclusion injection=none valid=false failures=unsupported-no-construct visualUTF8=15 spans=5 strong=0 caretCanonical=6 caretVisual=6 mapping=1 constructs=0 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `failure-missing-attribution injection=missing-attribution valid=false failures=missing-attribution visualUTF8=11 spans=0 strong=4 caretCanonical=4 caretVisual=4 mapping=1 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `failure-bad-mapping injection=bad-mapping valid=false failures=bad-mapping visualUTF8=11 spans=7 strong=4 caretCanonical=4 caretVisual=16 mapping=1 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `failure-selection-remap-failure injection=selection-remap-failure valid=false failures=selection-remap-failure|selection-remap-failure visualUTF8=11 spans=7 strong=4 caretCanonical=12 caretVisual=none mapping=-116 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`
- `failure-accessibility-mismatch injection=accessibility-mismatch valid=false failures=accessibility-mismatch visualUTF8=11 spans=7 strong=4 caretCanonical=4 caretVisual=4 mapping=1 constructs=1 controllerValidate=1 controllerCommit=-115 execution=not-executed observerStates=1 partialCommit=false productionUnchanged=true`

## Failure injection evidence

Missing attribution, out-of-range bad mapping, canonical selection remap failure, and accessibility mismatch each produce `valid=false` with the corresponding failure, `execution=not-executed`, and `partialCommit=false`. Nested-list exclusion rejects as `unsupported-no-construct`. Supported rows prepare complete bundles but still do not execute because the controller has no real atomic production transaction.

Byte mapping correctness is not yet macOS UTF-16/grapheme adapter correctness. Exact-or-fail-closed mapping remains required; hidden-boundary ownership must never be clamped.
