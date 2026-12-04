# Real-input replacement metadata wiring audit (phase90)

Machine evidence extracted from the custom UI probe (`input-integration-audit-matrix`). Production editing behavior was not changed: the real paths still perform their pre-existing ordinary visual edit or IME direct commit while the shadow planner evaluation is parallel metadata only.

## Wiring matrix

| input path | machine evidence | classification |
|---|---|---|
| Pasteboard paste (unknown/menu-like source) | `pasteboard-paste path=ordinary-visual-edit clipboardBytes=yes canonicalFlavor=yes plainFlavor=yes flavorLogged=yes ordinaryPath=yes shadowParallel=yes eval={custom-real-input-shadow-eval flavor=paste-canonical-markdown inputProvenance=unknown-real-input provenance=0 visualUTF8=0..4 literal=1 structural=-107 default=-108 conservative=ordinary-literal} shadowTransaction=no prePostSnapshots=yes selectionIntent=no structuralIntent=no inputProvenance=unknown-real-input undoGrouping=ordinary-edit failClosed=mapping-only canonical=**bold**` | metadata now emitted; conservative literal ordinary path; no structural intent inference |
| NSTextInputClient insertText without composition | `insert-text-noncomposition path=ordinary-visual-edit replacementRangeVisible=yes inputLogged=yes ordinaryPath=yes shadowParallel=yes eval={custom-real-input-shadow-eval flavor=insert-text inputProvenance=nstextinputclient-untrusted provenance=0 visualUTF8=0..1 literal=1 structural=-108 default=-108 conservative=ordinary-literal} shadowTransaction=no prePostSnapshots=yes selectionIntent=no structuralIntent=no inputProvenance=nstextinputclient-untrusted undoGrouping=ordinary-edit failClosed=mapping-only canonical=xello` | metadata now emitted; untrusted input-client provenance; ordinary literal path |
| Pasteboard paste through command-V keyDown | `pasteboard-paste-keyboard-command path=ordinary-visual-edit flavorLogged=yes ordinaryPath=yes shadowParallel=yes eval={custom-real-input-shadow-eval flavor=paste-plain-text inputProvenance=keyboard-command-v provenance=2 visualUTF8=0..1 literal=1 structural=-108 default=-108 conservative=ordinary-literal} shadowTransaction=no prePostSnapshots=yes selectionIntent=no structuralIntent=no inputProvenance=keyboard-command-v undoGrouping=ordinary-edit failClosed=mapping-only canonical=Zello` | keyboard invocation provenance is observable and wired, but still does not imply structural intent |
| IME commit | `ime-commit path=direct-core-single-replacement commitLogged=yes ordinaryPath=no shadowParallel=yes eval={custom-real-input-shadow-eval flavor=ime-commit inputProvenance=nstextinputclient-untrusted provenance=0 visualUTF8=5..5 literal=-102 structural=-102 default=-108 conservative=fail-closed} shadowTransaction=no prePostSnapshots=yes selectionIntent=no structuralIntent=no inputProvenance=nstextinputclient-untrusted undoGrouping=ime-commit-single failClosed=unsupported-replacement-range canonical=hello啊` | metadata now emitted; shadow evaluation fail-closed for collapsed composition range while production direct commit remains unchanged |
| IME cancel | `ime-cancel path=no-document-mutation cancelLogged=yes operationMetadata=yes operation={custom-real-input-operation flavor=ime-cancel inputProvenance=nstextinputclient-untrusted mutation=no} documentMutation=no transactionRequired=no provenanceRequired=no failClosed=safe-cancel canonical=hello` | metadata emitted; no mutation or undo transaction |
| Explicit shadow replacement prototype | `shadow-probe-replacement path=explicit-shadow-prototype shadowTransaction=yes result=applied prePostSnapshots=yes provenance=yes-programmatic flavor=yes selectionIntent=planner-implicit structuralIntent=not-threaded-real-input undoGrouping=ordered-segmented failClosed=status-rejection` | ordered segmented transaction remains probe-only and not threaded to real input |
| Minimum integration decision | `integration-decision minimumGate=thread pasteboard/input-method operation flavor plus selection provenance into one explicit replacement transaction; preserve literal-visible default, require explicit structural intent for hidden delimiter ownership, fail closed when provenance/intent/snapshot unavailable; do not infer structural intent from paste or IME` | minimum activation gate |

## Production-no-change evidence

The probe rows include canonical outputs from the existing production paths: paste roundtrip remains `**bold**`, non-composition insertion produces `xello`, keyboard command-V paste produces `Zello`, IME commit produces `hello啊`, and IME cancel leaves `hello` unchanged with no transaction.

## Provenance/trust decision

`keyboard-command-v` provenance is observable when the surface receives the keyDown path; menu/pasteboard invocation remains `unknown-real-input`, and `NSTextInputClient` input remains `nstextinputclient-untrusted`. None of these labels is trustworthy structural intent. Structural hidden-delimiter ownership still requires an explicit future user/mode action, so real-input structural activation remains a hard blocker.

## Minimum integration gate

Before activation, paste/IME operation flavor and available provenance must feed one explicit replacement transaction, while preserving literal-visible default semantics. Missing provenance, intent, or coherent snapshots must fail closed into ordinary byte replacement semantics rather than infer structural intent.
