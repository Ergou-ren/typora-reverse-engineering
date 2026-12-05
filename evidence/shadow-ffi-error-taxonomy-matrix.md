# Shadow FFI error taxonomy matrix

Machine evidence for additive shadow-only detailed status APIs. Legacy APIs intentionally remain compatible: invalid visual range `-2`, capacity `-4`, hidden ownership `-5`, generic structural fail-closed `-6`. Detailed v2 statuses use `-102/-104/-105/-106/-107/-108/-109`; stale snapshot `-110` is reserved but never emitted because parallel arrays are non-atomic.

```text
SCENARIO shadow-error-taxonomy-v2
ASSERT-PASS taxonomy-reset-quote
taxonomy selection invalid=-102 crossline=-106
ASSERT-PASS taxonomy-invalid-visual-range
ASSERT-PASS taxonomy-nonexact-structural-intersection
ASSERT-PASS taxonomy-reset-trailing
taxonomy trailing legacy=-6 detailed=-107
ASSERT-PASS taxonomy-nonspanning-planner
ASSERT-PASS taxonomy-reset-plain
taxonomy plain detailed=-108
ASSERT-PASS taxonomy-no-construct-unsupported
```

Rust FFI matrix additionally covers hidden ownership `-105`, capacity `-104` with unmodified sentinel output, non-exact structural intersection `-106`, non-spanning planner `-107`, no-construct/unsupported `-108`, legacy compatibility, and successful detailed==legacy positive counts.
