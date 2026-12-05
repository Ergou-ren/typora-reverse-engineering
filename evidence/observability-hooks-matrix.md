# Observability hooks matrix (phase108)

Machine evidence from custom probe scenario `observability-hooks-matrix`. This is instrumentation/probe visibility only; production rendering/editing/input/accessibility semantics are unchanged.

## Event ordering

Observed order: `storage-begin > storage-complete > attribution > visual > caret > hit > a11y-invalidate > selection > layout-request > layout`. Initial render now has explicit events rather than relying on absence of a damage event. Expanded caret rows can legitimately contain two complete sequences because reset render and caret-triggered re-render both occur.

## Matrix

- `row=plain order=storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout missing=none initialRenderExplicit=true accessibilityRead=true productionCanonicalStable=true behavior=instrumentation-only atomicBoundarySufficient=partial-needs-real-epoch-callbacks`
- `row=quote-lf-idle order=storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout missing=none initialRenderExplicit=true accessibilityRead=true productionCanonicalStable=true behavior=instrumentation-only atomicBoundarySufficient=partial-needs-real-epoch-callbacks`
- `row=quote-lf-expanded order=storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout>storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout missing=none initialRenderExplicit=true accessibilityRead=true productionCanonicalStable=true behavior=instrumentation-only atomicBoundarySufficient=partial-needs-real-epoch-callbacks`
- `row=quote-crlf-expanded order=storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout>storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout missing=none initialRenderExplicit=true accessibilityRead=true productionCanonicalStable=true behavior=instrumentation-only atomicBoundarySufficient=partial-needs-real-epoch-callbacks`
- `row=quote-unicode-expanded order=storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout>storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout missing=none initialRenderExplicit=true accessibilityRead=true productionCanonicalStable=true behavior=instrumentation-only atomicBoundarySufficient=partial-needs-real-epoch-callbacks`
- `row=nested-quote-expanded order=storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout>storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout missing=none initialRenderExplicit=true accessibilityRead=true productionCanonicalStable=true behavior=instrumentation-only atomicBoundarySufficient=partial-needs-real-epoch-callbacks`
- `row=list-lf-expanded order=storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout>storage-begin>storage-complete>attribution>visual>caret>hit>a11y-invalidate>selection>layout-request>layout missing=none initialRenderExplicit=true accessibilityRead=true productionCanonicalStable=true behavior=instrumentation-only atomicBoundarySufficient=partial-needs-real-epoch-callbacks`

## Boundary assessment

Events are now sufficient to observe the existing legacy rendering pipeline ordering and to detect missing steps in a future atomic transaction. They are not yet sufficient to prove an atomic epoch observer boundary because there are no real epoch callbacks, no transaction-scoped observer suppression, and no accessibility user/AT notification evidence. Remaining missing pieces are atomic commit callbacks, geometry/hit-test version tokens, accessibility post-commit validation, and real input transaction activation.
