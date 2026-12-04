# Pasteboard/IME Replacement Transaction Integration Audit (phase89)

Machine evidence extracted from the custom UI probe (`input-integration-audit-matrix`). Production behavior was not changed; the audit only exercises existing paths and the explicit shadow prototype.

## Gap matrix

| input path | machine evidence | integration classification |
|---|---|---|
| Pasteboard paste | `pasteboard-paste path=ordinary-visual-edit clipboardBytes=yes canonicalFlavor=yes plainFlavor=yes flavorLogged=yes ordinaryPath=yes shadowTransaction=no prePostSnapshots=yes selectionIntent=no structuralIntent=no inputProvenance=no undoGrouping=ordinary-edit failClosed=mapping-only` | clipboard bytes/flavor available; ordinary visual edit only; no intent/provenance/shadow transaction |
| NSTextInputClient insertText without composition | `insert-text-noncomposition path=ordinary-visual-edit replacementRangeVisible=yes inputLogged=yes ordinaryPath=yes shadowTransaction=no prePostSnapshots=yes selectionIntent=no structuralIntent=no inputProvenance=no undoGrouping=ordinary-edit failClosed=mapping-only` | replacement range and input visible; ordinary visual edit only; no intent/provenance/shadow transaction |
| IME commit | `ime-commit path=direct-core-single-replacement commitLogged=yes ordinaryPath=no shadowTransaction=no prePostSnapshots=yes selectionIntent=no structuralIntent=no inputProvenance=no undoGrouping=ime-commit-single failClosed=unsupported-replacement-range` | direct single replacement with snapshots/undo; no selection or structural intent metadata |
| IME cancel | `ime-cancel path=no-document-mutation cancelLogged=yes documentMutation=no transactionRequired=no provenanceRequired=no failClosed=safe-cancel` | safe no-op; no transaction required |
| Explicit shadow replacement prototype | `shadow-probe-replacement path=explicit-shadow-prototype shadowTransaction=yes result=applied prePostSnapshots=yes provenance=yes-programmatic flavor=yes selectionIntent=planner-implicit structuralIntent=not-threaded-real-input undoGrouping=ordered-segmented failClosed=status-rejection` | ordered segmented transaction/provenance/flavor available in probe only; not threaded to real input |
| Minimum integration decision | `integration-decision minimumGate=thread pasteboard/input-method operation flavor plus selection provenance into one explicit replacement transaction; preserve literal-visible default, require explicit structural intent for hidden delimiter ownership, fail closed when provenance/intent/snapshot unavailable; do not infer structural intent from paste or IME` | minimum activation gate |

## Minimum integration gate

Before any activation, real pasteboard paste and input-method commit paths must thread operation flavor plus selection provenance into one explicit replacement transaction. Literal-visible semantics remains the default. Hidden delimiter ownership may be used only with explicit structural intent. If provenance, intent, or a coherent pre/post snapshot is unavailable, the input path must fail closed into ordinary byte replacement semantics rather than infer structural intent.

Programmatic probes are evidence only and must not be treated as real paste/IME provenance. Real GUI pasteboard probing is limited to automated pasteboard type/value mutation; no user gesture automation was added.
