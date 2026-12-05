# Crossline hidden delimiter rendering mismatch diagnosis (phase95)

Machine evidence from custom probe scenario `rendering-mismatch-diagnosis-matrix`. Production behavior was unchanged; this is measurement only.

## Root-cause matrix

| row | machine evidence |
|---|---|
| `quote-lf-idle` | `quote-lf-idle legacyText=> **a\n> b** shadowText=> a\n> b surface=> **a\n> b** legacyStrong={count=0 hidden=0 expanded=0} shadowStrong={count=4 hidden=2 expanded=0} shadowConstructs=1 surfaceEqualsLegacy=true accessibilityEqualsSurface=true surfaceBold=false rendererLayer=faithful-consumer accessibilityLayer=inherits-surface root=legacy-construct-discovery-plus-projection-emission` |
| `quote-lf-expanded` | `quote-lf-expanded legacyText=> **a\n> b** shadowText=> **a\n> b** surface=> **a\n> b** legacyStrong={count=0 hidden=0 expanded=0} shadowStrong={count=4 hidden=0 expanded=2} shadowConstructs=1 surfaceEqualsLegacy=true accessibilityEqualsSurface=true surfaceBold=false rendererLayer=faithful-consumer accessibilityLayer=inherits-surface root=legacy-construct-discovery-plus-projection-emission` |
| `quote-crlf-expanded` | `quote-crlf-expanded legacyText=> **a\r\n> b** shadowText=> **a\r\n> b** surface=> **a\r\n> b** legacyStrong={count=0 hidden=0 expanded=0} shadowStrong={count=4 hidden=0 expanded=2} shadowConstructs=1 surfaceEqualsLegacy=true accessibilityEqualsSurface=true surfaceBold=false rendererLayer=faithful-consumer accessibilityLayer=inherits-surface root=legacy-construct-discovery-plus-projection-emission` |
| `quote-unicode-expanded` | `quote-unicode-expanded legacyText=> **中\n> 文** shadowText=> **中\n> 文** surface=> **中\n> 文** legacyStrong={count=0 hidden=0 expanded=0} shadowStrong={count=4 hidden=0 expanded=2} shadowConstructs=1 surfaceEqualsLegacy=true accessibilityEqualsSurface=true surfaceBold=false rendererLayer=faithful-consumer accessibilityLayer=inherits-surface root=legacy-construct-discovery-plus-projection-emission` |
| `nested-quote-expanded` | `nested-quote-expanded legacyText=> > **a\n> > b** shadowText=> > **a\n> > b** surface=> > **a\n> > b** legacyStrong={count=0 hidden=0 expanded=0} shadowStrong={count=4 hidden=0 expanded=2} shadowConstructs=1 surfaceEqualsLegacy=true accessibilityEqualsSurface=true surfaceBold=false rendererLayer=faithful-consumer accessibilityLayer=inherits-surface root=legacy-construct-discovery-plus-projection-emission` |
| `list-lf-expanded` | `list-lf-expanded legacyText=- **a\n  b** shadowText=- **a\n  b** surface=- **a\n  b** legacyStrong={count=0 hidden=0 expanded=0} shadowStrong={count=4 hidden=0 expanded=2} shadowConstructs=1 surfaceEqualsLegacy=true accessibilityEqualsSurface=true surfaceBold=false rendererLayer=faithful-consumer accessibilityLayer=inherits-surface root=legacy-construct-discovery-plus-projection-emission` |
| `nested-list-expanded` | `nested-list-expanded legacyText=- - **a\n  - b** shadowText=- - **a\n  - b** surface=- - **a\n  - b** legacyStrong={count=0 hidden=0 expanded=0} shadowStrong={count=0 hidden=0 expanded=0} shadowConstructs=0 surfaceEqualsLegacy=true accessibilityEqualsSurface=true surfaceBold=false rendererLayer=faithful-consumer accessibilityLayer=inherits-surface root=no-text-mismatch` |
| `nested-list-idle` | `nested-list-idle legacyText=- - **a\n  - b** shadowText=- - **a\n  - b** surface=- - **a\n  - b** legacyStrong={count=0 hidden=0 expanded=0} shadowStrong={count=0 hidden=0 expanded=0} shadowConstructs=0 surfaceEqualsLegacy=true accessibilityEqualsSurface=true surfaceBold=false rendererLayer=faithful-consumer accessibilityLayer=inherits-surface root=no-text-mismatch` |

## Diagnosis

The mismatch root cause is legacy inline construct discovery plus projection-span emission, not the surface renderer or accessibility layer. In quote/list crossline rows, the legacy production projection emits zero strong roles and keeps all delimiter bytes visible; explicit-shadow groups same-chain container continuation lines, discovers one construct, and emits strong roles with hidden idle delimiters or expanded caret delimiters. The custom surface exactly matches the legacy projection it consumes, and accessibility exactly inherits surface storage. Therefore the renderer is a faithful consumer and accessibility is not an independent root cause.

Nested-list baseline rows emit no construct in either legacy or explicit-shadow mode, so they are not rendering-parity evidence; they remain scanner/planner coverage exclusions rather than a renderer bug.

## Minimum fix decision

This is a projection ownership/model inconsistency. A renderer-only or accessibility-only patch would be incorrect. The minimum correct activation-time fix is to make production visual text and attribution consume the same explicit-shadow projection model for supported same-kind container continuation groups, or equivalently backport that exact grouping/emission logic into the production projection path. Either way must be activation-gated because it changes visible bytes, selection geometry, hit-testing, accessibility text, and canonical/visual mappings together. Until that coordinated switch is made, crossline hidden delimiter rendering parity remains a hard blocker.
