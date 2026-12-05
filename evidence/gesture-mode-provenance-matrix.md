# Gesture/mode provenance decision matrix

Machine-observable shadow harness labels. These labels are probe metadata only; they are not yet part of production input paths or FFI records.

```text
SCENARIO gesture-mode-provenance-matrix
ASSERT-PASS provenance-reset-programmatic
provenance programmatic evidence=selection=programmatic-probe expected=programmatic-probe eventMatched=true flavor=replace
ASSERT-PASS provenance-label-programmatic
ASSERT-PASS provenance-reset-accessibility
provenance accessibility evidence=selection=accessibility-selection expected=accessibility-selection eventMatched=true flavor=replace
ASSERT-PASS provenance-label-accessibility
ASSERT-PASS provenance-reset-keyboard
provenance keyboard evidence=selection=keyboard-shift-selection expected=keyboard-shift-selection eventMatched=true flavor=replace
ASSERT-PASS provenance-label-keyboard
ASSERT-PASS provenance-reset-mouse
provenance mouse evidence=selection=mouse-drag-selection expected=mouse-drag-selection eventMatched=true flavor=replace
ASSERT-PASS provenance-label-mouse
ASSERT-PASS provenance-reset-paste-flavor
provenance paste-flavor evidence=selection=programmatic-probe expected=programmatic-probe eventMatched=true flavor=paste
ASSERT-PASS provenance-label-paste-flavor
```

Decision summary: source-dependent behavior is the preferred provisional route. Exact construct-content semantics may be applied only when provenance explicitly represents structural/exact intent or when a future explicit mode is active; literal visible semantics remains default for mouse, keyboard shift, and accessibility selections. Paste/replacement carries operation provenance separately from selection provenance.
