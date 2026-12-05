# Cache/invalidation sequencing fixture comparator matrix (phase195)

Fixture comparator only. No value inquiry execution, real AppKit cache proof, AT receipt, observer closure, production integration, or activation.

## Machine matrix

| row class | coverage | result |
|---|---|---|
| success commit | active complete-before, commit boundary, invalidation, then complete-after read | pass |
| abort | active complete-before, abort boundary, invalidation, then original committed read | pass |
| mid-failure | failure event hard-fails | pass |
| pre-commit leakage | complete-after during preparing hard-fails | pass |
| missing invalidation | read after boundary without invalidation hard-fails | pass |
| post-abort stale/wrong value | complete-after after abort hard-fails | pass |
| duplicate inconsistent values | inconsistent reads for same epoch/state hard-fail | pass |
| unknown ordering | unknown transition ordering hard-fails | pass |
| stale cache hit | stale value hard-fails | pass |

Comparator pass does not prove real AppKit caching behavior, AT receipt, observer closure, production readiness, or atomic behavior. Conditional GO remains suspended.
