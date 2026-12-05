# Observer-path completeness / bypass closure matrix (phase148)

Purpose: exhaustive controlled-harness observer-path ownership audit. Production integration and activation remain no-go.

| observer path | classification | machine proof / residual |
|---|---|---|
| accessibility value | owned-by-gate | override returns complete-before snapshot while active |
| accessibility selection range | owned-by-gate | override returns complete-before snapshot while active |
| accessibility line range | owned-by-gate | override returns complete-before snapshot while active |
| accessibility custom reads/actions | bypass | custom action surface remains ungated |
| hit testing | bypass | direct `characterIndex` path remains unmediated even though a mediated probe facade exists |
| direct internal storage access | bypass | internal direct storage read observes begun mutation while gate is active |
| direct internal layout access | bypass | direct layout manager access is not owned by a single facade |
| storage callback firing | not suppressible / not a bypass by itself | AppKit firing can occur; suppression is not claimed |
| storage callback processing | owned only for gate delegate | other delegates are not exhaustively owned |
| layout callbacks | bypass | no exhaustive versioned owner/defer mechanism |
| notification posting | owned only in controlled transition wrapper | direct posts remain architecturally possible outside that wrapper |

Runtime guard probe count: active-transition direct storage/layout/hit/custom-access violations are machine detected (`runtimeGuardViolations > 0`). Therefore completeness is false by measurement, not by absence-of-observed-difference.

## Verdict

**Hard architectural blocker.** The current harness does not have exhaustive observer-path ownership or a single mediated facade. The phase146/147 gate is useful evidence for the paths it owns, but it cannot close all observer/callback/direct-access paths. Conditional GO remains suspended and must not be restored until the architecture is changed so all reads/processing are owned by one versioned facade or unowned access is impossible/fail-closed.
