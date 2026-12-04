# Review: facade-first implementation dependency map, phase 158

Reviewed commit: `fbf6302` (`Freeze facade implementation dependency map`).
Review date: 2026-12-05.

Evidence inspected directly: `docs/facade-first-implementation-dependency-map.md`.

## Verdict

The dependency map is acceptable as a design freeze and sufficient to justify the first extremely narrow disposable TextKit fixture slice. It correctly prevents adapters from calling each other directly, prevents read models from mutating, forbids bypass input/accessibility/lifecycle/notification paths, and requires commit-only publication.

## Strengths

- explicit ownership and call-direction constraints;
- initialization order begins with state/ownership before platform bindings;
- prerequisites explicitly include fixture state machine, adverse interleavings, violation enum coverage, exact snapshot semantics, and platform entry audit checklist;
- highest-risk platform seams are correctly identified;
- the first disposable slice is deliberately narrow: non-document TextKit stack, one ASCII transition, no IME/undo/lifecycle/custom accessibility/production callers;
- old harness observer evidence is correctly marked non-transferable as architecture proof.

## Risks / watch items

The map is still declarative. The disposable fixture must test whether dependency injection can actually prevent shared mutable direct storage references and whether callback timing can be observed rather than assumed.

Any platform behavior outside the exact slice must fail closed. In particular, IME, undo, accessibility custom actions, document lifecycle, and production callers must not silently appear in the first fixture.

## Recommendation

Proceed with phase 159 under the exact slice already frozen. Treat any uncontrolled callback/direct access as hard failure, not as a caveat to be documented away.
