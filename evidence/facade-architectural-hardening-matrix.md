# Facade architectural hardening audit (phase151)

Purpose: determine whether legacy direct observer/mutation paths in the controlled harness can be removed or wrapped behind `ControlledTransitionFacade` without a broad rewrite. Production integration and activation remain no-go.

## Legacy path inventory and disposition

| legacy path | hardening disposition | verdict |
|---|---|---|
| direct `storage` reads/mutations inside `CustomTextKitInputSurface` input/render/probe methods | cannot be wrapped without rewriting the harness editing/rendering implementation around the facade | open architectural bypass |
| direct `layoutManager` use for layout, caret geometry, hit testing, line lookup, invalidation | cannot be exhaustively owned while layout manager callbacks and direct internal queries remain implementation primitives | open architectural bypass |
| direct `characterIndex` hit testing | mediated facade exists only as an additional probe facade; original direct path remains required by mouse/input behavior | open architectural bypass |
| accessibility custom actions/reads | action handlers/read paths are implemented directly on the surface and not facade-owned | open architectural bypass |
| arbitrary storage delegates | gate delegate can defer processing only when installed; ownership cannot prevent another delegate in the harness process | open architectural bypass |
| layout callbacks | no single owner/defer mechanism exists for all callback entry points | open architectural bypass |
| direct `NSAccessibility.post` outside facade wrapper | facade queues its own posts but cannot prevent direct posts elsewhere in the harness | open architectural bypass |

## Assessment

A genuine exhaustive closure requires redesigning the controlled harness around a facade-first editing/rendering implementation, not merely wrapping probe entry points. That would be a broad architectural rewrite of the spike harness and would risk turning evidence construction into production architecture by accident. Runtime guards could detect some violations but cannot prove unknown or unowned paths impossible, so they do not satisfy the atomicity standard.

## Verdict

**Hard architectural blocker remains; exhaustiveClosure=false. Recommendation: stop the atomic-transition spike route in the current harness.** Continue only if a future native adapter architecture is designed facade-first from the start; do not invest further in retrofitting this probe harness or lowering atomicity standards.

Existing narrow evidence remains useful as bounded scaffolding: exact visual/attribution compare, mapping/selection/lease checks, rollback slices, and mediated-operation facade behavior. None of it establishes atomic transition semantics.
