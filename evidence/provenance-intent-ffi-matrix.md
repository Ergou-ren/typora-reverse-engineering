# Provenance/intent FFI branch matrix

provenance programmatic evidence=selection=programmatic-probe expected=programmatic-probe eventMatched=true flavor=replace intent={provenance=4 literal=1 explicit=3 default=-108 structuralLiteral=-108 structuralExplicit=1}
provenance accessibility evidence=selection=accessibility-selection expected=accessibility-selection eventMatched=true flavor=replace intent={provenance=3 literal=1 explicit=3 default=-108 structuralLiteral=-108 structuralExplicit=1}
provenance keyboard evidence=selection=keyboard-shift-selection expected=keyboard-shift-selection eventMatched=true flavor=replace intent={provenance=2 literal=1 explicit=3 default=-108 structuralLiteral=-108 structuralExplicit=1}
provenance mouse evidence=selection=mouse-drag-selection expected=mouse-drag-selection eventMatched=true flavor=replace intent={provenance=1 literal=1 explicit=3 default=-108 structuralLiteral=-108 structuralExplicit=1}
provenance paste-flavor evidence=selection=programmatic-probe expected=programmatic-probe eventMatched=true flavor=paste intent={provenance=4 literal=1 explicit=3 default=-108 structuralLiteral=-108 structuralExplicit=1}

Rust FFI additionally verifies literal canonical range `(2,3)` for `**a**` visual `0..1` (no hidden delimiter ownership), explicit structural count >1, default fail-closed `-108`, structural literal/default fail-closed, and structural explicit positive.
