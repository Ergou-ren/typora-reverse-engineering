# Controlled transition independent audit matrix (phase137)

| audit area | finding | severity | status |
|---|---|---|---|
| visual storage/projection parity | success target was generated from current projected text; because the harness surface was already rendered from the same projection, several success rows can be no-op rather than proving cross-model replacement parity | high | open |
| attribution parity | matrix checked broad coherence but did not compare exact span roles/ranges/fonts against explicit shadow projection | high | open |
| canonical/visual mapping | `mappingSelectionLease=exact-or-fail-closed` was self-certifying; no per-row machine assertions for canonical→visual, reverse ambiguity, UTF16/grapheme boundaries, or hidden interiors | high | open |
| selection remap | no forward/backward/expanded/caret matrix in the controlled transition probe; reject/failure selection invariance not machine-proven | high | open |
| lease invalidation | epoch advanced, but snapshot/intent/FFI resource invalidation was not exercised end-to-end | high | open |
| callbacks/observer mediation | callback version-defer claim came from earlier probes, not wired into controlled transition matrix; suppression correctly not claimed | medium | open |
| post-commit reads/notifications | value and focus notifications were posted, but selection/line/custom action/layout/caret/hit post-commit ordering was not comprehensively machine-verified | medium | open |
| failure injection | reject/failure rows primarily represented non-execution paths, not full-chain injected failure after preparation | high | open |
| false-positive risk | phase136 matrix fields partly asserted desired contracts rather than independently measuring them | high | confirmed |

## Decision impact

The phase136 controlled transition evidence is useful scaffolding but is **not sufficient atomic-transition evidence**. Conditional GO for further controlled-harness spike work should be treated as suspended until the high-severity gaps are fixed. This does not change production behavior and does not weaken the existing production/activation no-go.

## Minimum fix slice

1. force a real visual storage/attribution difference and compare exact explicit-shadow projection spans;
2. machine-assert canonical/visual mapping, reverse ambiguity, hidden interiors, UTF16/grapheme boundaries;
3. machine-assert selection remap and reject/failure selection invariance;
4. exercise lease invalidation after epoch advance;
5. inject failure after bundle preparation rather than treating non-execution as failure evidence.
