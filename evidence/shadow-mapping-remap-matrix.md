# Shadow canonical/visual mapping and selection remap matrix (phase102)

Machine evidence from custom probe scenario `shadow-mapping-remap-matrix`; Rust FFI regression `ffi_shadow_mapping_remap_contract_matrix` also passes. APIs are shadow-only insertion-position primitives and are not connected to production editing/render/input.

## Contract

Canonical→visual mapping is deterministic for insertion positions that have exactly one exact visible projection position. Hidden delimiter interior boundaries fail `-116` when delimiters are hidden; when expanded delimiters are visible, the same canonical positions can map exactly. Visual→canonical mapping fails `-117` when hidden-delimiter boundaries collapse and the reverse position is ambiguous. Selection remap succeeds only if both endpoints map exactly. Unicode, CRLF, and combining marks are byte-offset mappings; platform UTF-16/grapheme conversion remains adapter responsibility. Container marker holes remain ordinary visible source-covering spans; unsupported nested-list rows may still have byte mappings but no construct and remain activation exclusions.

Mapping results are valid only for the projection epoch in which they were computed. Callers must discard them if the epoch changes before consumption; snapshot/intent lease invalidation remains the enforcement signal.

## Matrix

- `row=quote-lf-idle caret=idle canonical4=1:2 hiddenBoundary3=-116 reverse=-117:0 selection4to5=1:2-3 hiddenSelection=-116 constructs=1`
- `row=quote-lf-expanded caret=4 canonical4=1:4 hiddenBoundary3=1 reverse=1:4 selection4to5=1:4-5 hiddenSelection=1 constructs=1`
- `row=quote-crlf-expanded caret=4 canonical4=1:4 hiddenBoundary3=1 reverse=1:4 selection4to5=1:4-5 hiddenSelection=1 constructs=1`
- `row=quote-unicode-expanded caret=4 canonical4=1:4 hiddenBoundary3=1 reverse=1:4 selection4to5=1:4-5 hiddenSelection=1 constructs=1`
- `row=quote-combining-expanded caret=4 canonical4=1:4 hiddenBoundary3=1 reverse=1:4 selection4to5=1:4-5 hiddenSelection=1 constructs=1`
- `row=nested-list-exclusion caret=6 canonical4=1:4 hiddenBoundary3=1 reverse=1:4 selection4to5=1:4-5 hiddenSelection=1 constructs=0`
- `mapping-epoch epoch=0->1 mapping=1:2 leaseBefore=7 leaseAfter=-110 contract=discard-mappings-on-epoch-change`

## Unsafe fail-closed evidence

Idle hidden delimiter boundary canonical `3` fails canonical→visual `-116`; reverse visual `2` fails `-117` because both sides of the hidden opening delimiter collapse there. A selection beginning at canonical `3` rejects as a whole `-116` rather than clamping ownership. In expanded state delimiter positions are visible, so exact mapping is valid. Epoch advance makes the old snapshot lease stale `-110`, documenting the epoch coupling for mapping consumption.
